// Startup checks. The server refuses to run unless the login is read-only, and
// it maps every configured table/column to what really exists in the database.

import { OPTIONAL } from './config.js';
import { q } from './sql.js';

const WRITE_PERMS = ['INSERT', 'UPDATE', 'DELETE', 'ALTER'];

// Returns { ok, problems[] }. Any write ability on the database or on any
// table the server reads makes ok=false.
export async function checkReadOnly(db, tables) {
  const problems = [];
  const [r] = await db.query(`SELECT
      IS_SRVROLEMEMBER('sysadmin') AS sysadmin,
      IS_ROLEMEMBER('db_owner') AS dbOwner,
      IS_ROLEMEMBER('db_datawriter') AS dataWriter,
      IS_ROLEMEMBER('db_ddladmin') AS ddlAdmin,
      HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'INSERT') AS dbInsert,
      HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'UPDATE') AS dbUpdate,
      HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'DELETE') AS dbDelete,
      HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'ALTER') AS dbAlter`);
  for (const [k, v] of Object.entries(r)) if (v === 1) problems.push(`login has ${k}`);

  for (const t of tables) {
    for (const p of WRITE_PERMS) {
      const [x] = await db.query(`SELECT HAS_PERMS_BY_NAME(@obj, 'OBJECT', @perm) AS has`, {
        obj: `dbo.${q(t)}`,
        perm: p,
      });
      if (x.has === 1) problems.push(`login can ${p} on ${t}`);
    }
  }
  return { ok: problems.length === 0, problems };
}

function lowerMap(rows) {
  const m = new Map();
  for (const { table, column } of rows) {
    const t = table.toLowerCase();
    if (!m.has(t)) m.set(t, new Map());
    m.get(t).set(column.toLowerCase(), column);
  }
  return m;
}

// Resolve a logical column group against the tables that must all carry it.
function resolveGroup(group, names, tables, cols, optional, report) {
  const out = {};
  for (const [logical, name] of Object.entries(names)) {
    if (logical === 'table') continue;
    const missingIn = tables.filter((t) => !cols.get(t.toLowerCase())?.has(String(name).toLowerCase()));
    if (missingIn.length === 0) {
      out[logical] = cols.get(tables[0].toLowerCase()).get(String(name).toLowerCase());
    } else if (optional.includes(logical)) {
      out[logical] = null;
      report.warnings.push(`${group}.${logical} (${name}) missing in ${missingIn.join(', ')}; left out`);
    } else {
      out[logical] = name;
      report.errors.push(`${group}.${logical} (${name}) missing in ${missingIn.join(', ')}`);
    }
  }
  return out;
}

// Returns { schema, report }. Doc types whose tables are absent are dropped
// with a warning; a missing required column is an error.
export async function resolveSchema(db, base) {
  const rows = await db.query(`SELECT TABLE_NAME AS [table], COLUMN_NAME AS [column]
    FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'dbo'`);
  const cols = lowerMap(rows);
  const has = (t) => cols.has(String(t).toLowerCase());
  const realName = (t) => rows.find((r) => r.table.toLowerCase() === String(t).toLowerCase()).table;
  const report = { errors: [], warnings: [], docTypes: [] };

  const docTypes = {};
  for (const [k, t] of Object.entries(base.docTypes)) {
    if (has(t.header) && has(t.detail)) {
      docTypes[k] = { ...t, header: realName(t.header), detail: realName(t.detail) };
      report.docTypes.push(k);
    } else {
      report.warnings.push(`${k} (${t.header}/${t.detail}) not found; ${t.label} lookups disabled`);
    }
  }
  for (const k of ['SO', 'DO', 'IV']) {
    if (!docTypes[k]) report.errors.push(`${k} tables are required but were not found`);
  }
  const headers = Object.values(docTypes).map((t) => t.header);
  const details = Object.values(docTypes).map((t) => t.detail);

  const schema = {
    ...base,
    docTypes,
    header: headers.length ? resolveGroup('header', base.header, headers, cols, OPTIONAL.header, report) : base.header,
    detail: details.length ? resolveGroup('detail', base.detail, details, cols, OPTIONAL.detail, report) : base.detail,
    transfers: Object.fromEntries(
      Object.entries(base.transfers).map(([p, cs]) => [p, cs.filter((c) => docTypes[c])]),
    ),
  };
  // Per source type: use AutoCount's own TransferedQty column where it exists.
  schema.transferedQty = {};
  for (const k of Object.keys(base.transfers)) {
    const t = docTypes[k];
    const want = String(base.transferedQtyColumn ?? '').toLowerCase();
    const real = t && want ? cols.get(t.detail.toLowerCase())?.get(want) : undefined;
    schema.transferedQty[k] = real ?? null;
    if (t && !real) {
      report.warnings.push(`${k}: no ${base.transferedQtyColumn} column; outstanding qty is worked out from linked documents instead`);
    }
  }
  for (const g of ['debtor', 'item', 'itemUom']) {
    const t = base[g];
    if (!has(t.table)) {
      report.errors.push(`${g} table ${t.table} not found`);
      schema[g] = t;
      continue;
    }
    schema[g] = { table: realName(t.table), ...resolveGroup(g, t, [t.table], cols, OPTIONAL[g] ?? [], report) };
  }
  return { schema, report };
}

export function tablesRead(schema) {
  const t = [];
  for (const d of Object.values(schema.docTypes)) t.push(d.header, d.detail);
  t.push(schema.debtor.table, schema.item.table, schema.itemUom.table);
  return [...new Set(t)];
}

// Distinct FromDocType values actually used, so the transfer codes in config
// can be checked against real data.
export async function transferCodes(db, schema) {
  const out = {};
  for (const [k, t] of Object.entries(schema.docTypes)) {
    const rows = await db.query(`SELECT TOP (20) ${q(schema.detail.fromDocType)} AS code, COUNT(*) AS lines
      FROM ${q(t.detail)} WHERE ${q(schema.detail.fromDocType)} IS NOT NULL
      GROUP BY ${q(schema.detail.fromDocType)} ORDER BY COUNT(*) DESC`);
    out[k] = rows;
  }
  return out;
}
