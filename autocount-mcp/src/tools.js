// Tool logic, independent of MCP so it can be tested on its own.

import * as S from './sql.js';

function num(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function day(v) {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? String(v) : d.toISOString().slice(0, 10);
}

function parseDate(s, label) {
  if (!s) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new Error(`${label} must be YYYY-MM-DD`);
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw new Error(`${label} is not a real date`);
  return d;
}

function requireType(schema, type) {
  if (!schema.docTypes[type]) {
    throw new Error(`${type} is not available in this database (tables not found at startup).`);
  }
}

function header(r, s) {
  return {
    docNo: r.docNo,
    docDate: day(r.docDate),
    debtorCode: r.debtorCode,
    debtorName: r.debtorName,
    cancelled: r.cancelled === s.cancelledValue,
    total: num(r.total),
    ref: r.ref ?? null,
  };
}

export function createTools({ db, schema, cfg }) {
  const s = schema;
  const cancelledValue = s.cancelledValue;
  const cap = (n) => Math.min(Math.max(1, n ?? 50), cfg.maxRows);

  async function getDocument({ docType, docNo }) {
    requireType(s, docType);
    const heads = await db.query(S.getHeaderSql(s, docType), { docNo });
    if (heads.length === 0) return { found: false, docType, docNo };
    if (heads.length > 1) return { found: false, docType, docNo, error: 'More than one document has this number.' };
    const h = heads[0];
    const tracks = Boolean(s.transfers[docType]?.length);
    const rows = await db.query(S.getLinesSql(s, docType, cfg.maxRows), {
      docKey: BigInt(h.docKey),
      cancelledValue,
      fromType: s.fromDocTypeCodes[docType] ?? docType,
    });
    const lines = rows.map((r) => {
      const qty = num(r.qty);
      const transferred = tracks ? num(r.transferredQty) ?? 0 : null;
      return {
        seq: num(r.seq),
        itemCode: r.itemCode,
        description: r.description,
        uom: r.uom,
        qty,
        focQty: num(r.focQty),
        unitPrice: num(r.unitPrice),
        subTotal: num(r.subTotal),
        fromDocType: r.fromDocType || null,
        fromDocNo: r.fromDocNo || null,
        ...(tracks ? { transferredQty: transferred, outstandingQty: qty - transferred } : {}),
      };
    });
    const doc = { found: true, docType, ...header(h, s), lineCount: lines.length, lines };
    if (rows.length >= cfg.maxRows) doc.warning = `Only the first ${cfg.maxRows} lines are shown.`;
    if (tracks) {
      doc.fullyTransferred = lines.every((l) => l.outstandingQty <= 0);
      doc.outstandingQty = lines.reduce((a, l) => a + Math.max(0, l.outstandingQty), 0);
    }
    return doc;
  }

  async function listOutstanding({ docType, debtorCode, dateFrom, dateTo, limit }) {
    if (!['SO', 'DO'].includes(docType)) throw new Error('docType must be SO or DO');
    requireType(s, docType);
    const f = { debtorCode, dateFrom: parseDate(dateFrom, 'dateFrom'), dateTo: parseDate(dateTo, 'dateTo') };
    const rows = await db.query(S.outstandingSql(s, docType, f), {
      ...(debtorCode ? { debtorCode } : {}),
      ...(f.dateFrom ? { dateFrom: f.dateFrom } : {}),
      ...(f.dateTo ? { dateTo: f.dateTo } : {}),
      cancelledValue,
      fromType: s.fromDocTypeCodes[docType] ?? docType,
      limit: cap(limit),
    });
    return {
      docType,
      count: rows.length,
      truncated: rows.length >= cap(limit),
      documents: rows.map((r) => ({
        docNo: r.docNo,
        docDate: day(r.docDate),
        debtorCode: r.debtorCode,
        debtorName: r.debtorName,
        outstandingLines: num(r.outstandingLines),
        outstandingQty: num(r.outstandingQty),
      })),
    };
  }

  async function findTransfers({ docType, docNo }) {
    if (!['SO', 'DO'].includes(docType)) throw new Error('docType must be SO or DO');
    requireType(s, docType);
    if (!s.transfers[docType]?.length) return { docType, docNo, documents: [] };
    const rows = await db.query(S.childrenSql(s, docType), {
      docNo,
      fromType: s.fromDocTypeCodes[docType] ?? docType,
    });
    return {
      docType,
      docNo,
      documents: rows.map((r) => ({
        docType: r.docType,
        docNo: r.docNo,
        docDate: day(r.docDate),
        cancelled: r.cancelled === cancelledValue,
        lines: num(r.lines),
        qty: num(r.qty),
      })),
    };
  }

  async function searchDocuments({ docType, docNoContains, debtorCode, debtorNameContains, dateFrom, dateTo, limit }) {
    requireType(s, docType);
    const f = {
      docNoContains,
      debtorCode,
      debtorNameContains,
      dateFrom: parseDate(dateFrom, 'dateFrom'),
      dateTo: parseDate(dateTo, 'dateTo'),
    };
    const params = { limit: cap(limit) };
    if (docNoContains) params.docNoLike = S.likeContains(docNoContains);
    if (debtorCode) params.debtorCode = debtorCode;
    if (debtorNameContains) params.debtorNameLike = S.likeContains(debtorNameContains);
    if (f.dateFrom) params.dateFrom = f.dateFrom;
    if (f.dateTo) params.dateTo = f.dateTo;
    const rows = await db.query(S.searchSql(s, docType, f), params);
    return { docType, count: rows.length, documents: rows.map((r) => header(r, s)) };
  }

  async function getDebtor({ code, nameContains, limit }) {
    if (!code && !nameContains) throw new Error('Give code or nameContains.');
    const rows = await db.query(
      S.debtorSql(s, Boolean(code)),
      code ? { code, limit: 1 } : { nameLike: S.likeContains(nameContains), limit: cap(limit) },
    );
    return { count: rows.length, debtors: rows };
  }

  async function getItem({ code, descriptionContains, limit }) {
    if (!code && !descriptionContains) throw new Error('Give code or descriptionContains.');
    const items = await db.query(
      S.itemSql(s, Boolean(code)),
      code ? { code, limit: 1 } : { descLike: S.likeContains(descriptionContains), limit: cap(limit) },
    );
    if (items.length === 0) return { count: 0, items: [] };
    const params = Object.fromEntries(items.map((it, i) => [`c${i}`, it.code]));
    const uoms = await db.query(S.itemUomSql(s, items.length), params);
    return {
      count: items.length,
      items: items.map((it) => ({
        ...it,
        uoms: uoms
          .filter((u) => u.itemCode === it.code)
          .map((u) => ({ uom: u.uom, rate: num(u.rate), price: num(u.price) })),
      })),
    };
  }

  return { getDocument, listOutstanding, findTransfers, searchDocuments, getDebtor, getItem };
}
