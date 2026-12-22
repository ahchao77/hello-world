// Builds the fixed SELECT statements the tools use. Table and column names come
// from config (never from the caller) and are validated + bracket-quoted.
// Every value from the caller is passed as a typed parameter.

const IDENT = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export function q(name) {
  if (typeof name !== 'string' || !IDENT.test(name)) {
    throw new Error(`Unsafe SQL identifier in config: ${JSON.stringify(name)}`);
  }
  return `[${name}]`;
}

// Optional column as "alias.[col] AS [out]", or "NULL AS [out]" when absent.
function col(alias, name, out) {
  return name ? `${alias}.${q(name)} AS ${q(out)}` : `NULL AS ${q(out)}`;
}

function notCancelled(alias, s) {
  return `(${alias}.${q(s.header.cancelled)} IS NULL OR ${alias}.${q(s.header.cancelled)} <> @cancelledValue)`;
}

// SUM of qty already transferred out of parent line p (of parentType) into
// every child document type, ignoring cancelled child documents.
export function transferredExpr(s, parentType, pAlias = 'd') {
  const own = s.transferedQty?.[parentType];
  if (own) return `COALESCE(${pAlias}.${q(own)}, 0)`;
  const children = (s.transfers[parentType] ?? []).filter((t) => s.docTypes[t]);
  if (!children.length) return '0';
  const parts = children.map((ct, i) => {
    const t = s.docTypes[ct];
    const c = `c${i}`;
    const ch = `ch${i}`;
    return `COALESCE((SELECT SUM(${c}.${q(s.detail.qty)}) FROM ${q(t.detail)} ${c}
        JOIN ${q(t.header)} ${ch} ON ${ch}.${q(s.header.docKey)} = ${c}.${q(s.detail.docKey)}
        WHERE ${c}.${q(s.detail.fromDocType)} = @fromType
          AND ${c}.${q(s.detail.fromDocDtlKey)} = ${pAlias}.${q(s.detail.dtlKey)}
          AND ${notCancelled(ch, s)}), 0)`;
  });
  return parts.join(' + ');
}

export function headerSelect(s, alias = 'h') {
  const h = s.header;
  return [
    col(alias, h.docKey, 'docKey'),
    col(alias, h.docNo, 'docNo'),
    col(alias, h.docDate, 'docDate'),
    col(alias, h.debtorCode, 'debtorCode'),
    col(alias, h.debtorName, 'debtorName'),
    col(alias, h.cancelled, 'cancelled'),
    col(alias, h.total, 'total'),
    col(alias, h.ref, 'ref'),
  ].join(', ');
}

export function lineSelect(s, alias = 'd') {
  const d = s.detail;
  return [
    col(alias, d.dtlKey, 'dtlKey'),
    col(alias, d.seq, 'seq'),
    col(alias, d.itemCode, 'itemCode'),
    col(alias, d.description, 'description'),
    col(alias, d.uom, 'uom'),
    col(alias, d.qty, 'qty'),
    col(alias, d.focQty, 'focQty'),
    col(alias, d.unitPrice, 'unitPrice'),
    col(alias, d.subTotal, 'subTotal'),
    col(alias, d.fromDocType, 'fromDocType'),
    col(alias, d.fromDocNo, 'fromDocNo'),
  ].join(', ');
}

export function getHeaderSql(s, type) {
  const t = s.docTypes[type];
  return `SELECT TOP (2) ${headerSelect(s)} FROM ${q(t.header)} h WHERE h.${q(s.header.docNo)} = @docNo`;
}

export function getLinesSql(s, type, maxRows) {
  const t = s.docTypes[type];
  const tracks = Boolean(s.transfers[type]?.length);
  const transferred = tracks ? transferredExpr(s, type) : 'NULL';
  const order = s.detail.seq ? `d.${q(s.detail.seq)}` : `d.${q(s.detail.dtlKey)}`;
  return `SELECT TOP (${Number(maxRows)}) ${lineSelect(s)}, ${transferred} AS [transferredQty]
    FROM ${q(t.detail)} d WHERE d.${q(s.detail.docKey)} = @docKey ORDER BY ${order}`;
}

export function outstandingSql(s, type, { debtorCode, dateFrom, dateTo }) {
  const t = s.docTypes[type];
  const h = s.header;
  const d = s.detail;
  const where = [notCancelled('h', s)];
  if (debtorCode) where.push(`h.${q(h.debtorCode)} = @debtorCode`);
  if (dateFrom) where.push(`h.${q(h.docDate)} >= @dateFrom`);
  if (dateTo) where.push(`h.${q(h.docDate)} < DATEADD(day, 1, @dateTo)`);
  return `WITH lines AS (
      SELECT h.${q(h.docKey)} AS docKey, h.${q(h.docNo)} AS docNo, h.${q(h.docDate)} AS docDate,
             h.${q(h.debtorCode)} AS debtorCode, h.${q(h.debtorName)} AS debtorName,
             d.${q(d.qty)} AS qty, ${transferredExpr(s, type)} AS transferredQty
      FROM ${q(t.detail)} d JOIN ${q(t.header)} h ON h.${q(h.docKey)} = d.${q(d.docKey)}
      WHERE ${where.join(' AND ')}
    )
    SELECT TOP (@limit) docKey, docNo, docDate, debtorCode, debtorName,
           COUNT(*) AS outstandingLines, SUM(qty - transferredQty) AS outstandingQty
    FROM lines WHERE qty - transferredQty > 0
    GROUP BY docKey, docNo, docDate, debtorCode, debtorName
    ORDER BY docDate, docNo`;
}

// Child documents (DO/IV/CS) whose lines were transferred from a given document.
export function childrenSql(s, parentType) {
  const children = (s.transfers[parentType] ?? []).filter((t) => s.docTypes[t]);
  const h = s.header;
  const d = s.detail;
  return children
    .map((ct) => {
      const t = s.docTypes[ct];
      return `SELECT '${ct}' AS docType, h.${q(h.docNo)} AS docNo, h.${q(h.docDate)} AS docDate,
          h.${q(h.cancelled)} AS cancelled, COUNT(*) AS lines, SUM(d.${q(d.qty)}) AS qty
        FROM ${q(t.detail)} d JOIN ${q(t.header)} h ON h.${q(h.docKey)} = d.${q(d.docKey)}
        WHERE d.${q(d.fromDocType)} = @fromType AND d.${q(d.fromDocNo)} = @docNo
        GROUP BY h.${q(h.docNo)}, h.${q(h.docDate)}, h.${q(h.cancelled)}`;
    })
    .join('\nUNION ALL\n');
}

export function searchSql(s, type, f) {
  const t = s.docTypes[type];
  const h = s.header;
  const where = [];
  if (f.docNoContains) where.push(`h.${q(h.docNo)} LIKE @docNoLike ESCAPE '\\'`);
  if (f.debtorCode) where.push(`h.${q(h.debtorCode)} = @debtorCode`);
  if (f.debtorNameContains) where.push(`h.${q(h.debtorName)} LIKE @debtorNameLike ESCAPE '\\'`);
  if (f.dateFrom) where.push(`h.${q(h.docDate)} >= @dateFrom`);
  if (f.dateTo) where.push(`h.${q(h.docDate)} < DATEADD(day, 1, @dateTo)`);
  if (!where.length) throw new Error('Give at least one search filter.');
  return `SELECT TOP (@limit) ${headerSelect(s)} FROM ${q(t.header)} h
    WHERE ${where.join(' AND ')} ORDER BY h.${q(h.docDate)} DESC, h.${q(h.docNo)} DESC`;
}

export function debtorSql(s, byCode) {
  const t = s.debtor;
  const w = byCode ? `${q(t.code)} = @code` : `${q(t.name)} LIKE @nameLike ESCAPE '\\'`;
  return `SELECT TOP (@limit) ${q(t.code)} AS code, ${q(t.name)} AS name FROM ${q(t.table)} WHERE ${w} ORDER BY ${q(t.code)}`;
}

export function itemSql(s, byCode) {
  const t = s.item;
  const w = byCode ? `${q(t.code)} = @code` : `${q(t.description)} LIKE @descLike ESCAPE '\\'`;
  return `SELECT TOP (@limit) ${q(t.code)} AS code, ${q(t.description)} AS description FROM ${q(t.table)} WHERE ${w} ORDER BY ${q(t.code)}`;
}

// n item codes, passed as @c0..@c{n-1} (no STRING_SPLIT: older AutoCount
// databases can run at a compatibility level that lacks it).
export function itemUomSql(s, n) {
  const u = s.itemUom;
  const price = u.price ? q(u.price) : 'NULL';
  const params = Array.from({ length: n }, (_, i) => `@c${i}`).join(', ');
  return `SELECT ${q(u.itemCode)} AS itemCode, ${q(u.uom)} AS uom, ${q(u.rate)} AS rate, ${price} AS price
    FROM ${q(u.table)} WHERE ${q(u.itemCode)} IN (${params}) ORDER BY ${q(u.itemCode)}, ${q(u.rate)}`;
}

// Escape LIKE wildcards in user text, then wrap in %...%.
export function likeContains(text) {
  return `%${String(text).replace(/[\\%_[]/g, (m) => `\\${m}`)}%`;
}
