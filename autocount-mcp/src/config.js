// Configuration: connection settings + the AutoCount table/column names the
// server reads. Defaults follow AutoCount Accounting 2.x naming; every name is
// verified against the live database at startup (see safety.js) before use.

import { readFileSync, existsSync } from 'node:fs';

export const DEFAULT_SCHEMA = {
  // Document types the server can read. header/detail are table names.
  docTypes: {
    SO: { label: 'Sales Order', header: 'SO', detail: 'SODtl' },
    DO: { label: 'Delivery Order', header: 'DO', detail: 'DODtl' },
    IV: { label: 'Invoice', header: 'IV', detail: 'IVDtl' },
    CS: { label: 'Cash Sale', header: 'CS', detail: 'CSDtl' },
  },
  // Header columns shared by all document header tables.
  header: {
    docKey: 'DocKey',
    docNo: 'DocNo',
    docDate: 'DocDate',
    debtorCode: 'DebtorCode',
    debtorName: 'DebtorName',
    cancelled: 'Cancelled',
    total: 'NetTotal', // optional
    ref: 'Ref', // optional
  },
  // Detail (line) columns shared by all document detail tables.
  detail: {
    dtlKey: 'DtlKey',
    docKey: 'DocKey',
    seq: 'Seq', // optional
    itemCode: 'ItemCode',
    description: 'Description',
    uom: 'UOM',
    qty: 'Qty',
    focQty: 'FOCQty', // optional
    unitPrice: 'UnitPrice',
    subTotal: 'SubTotal', // optional
    fromDocType: 'FromDocType',
    fromDocNo: 'FromDocNo',
    fromDocDtlKey: 'FromDocDtlKey',
  },
  // AutoCount's own running total of qty already transferred out of an S/O or
  // D/O line (spelled this way in AutoCount). When present it is the source of
  // truth for outstanding qty; it also reflects Cancel S/O and cancelled
  // invoices. Without it the server falls back to summing linked child lines.
  transferedQtyColumn: 'TransferedQty',
  // Value of the header "cancelled" column that means the document is void.
  cancelledValue: 'T',
  // Value written in a child line's FromDocType when it was transferred from
  // this document type.
  fromDocTypeCodes: { SO: 'SO', DO: 'DO' },
  // Which document types consume (transfer from) which.
  transfers: { SO: ['DO', 'IV', 'CS'], DO: ['IV', 'CS'] },
  debtor: { table: 'Debtor', code: 'AccNo', name: 'CompanyName' },
  item: { table: 'Item', code: 'ItemCode', description: 'Description' },
  itemUom: { table: 'ItemUOM', itemCode: 'ItemCode', uom: 'UOM', rate: 'Rate', price: 'Price' },
};

// Logical columns that may be absent without breaking the server.
export const OPTIONAL = {
  header: ['total', 'ref'],
  detail: ['seq', 'focQty', 'subTotal'],
  itemUom: ['price'],
};

export const DEFAULTS = {
  server: 'localhost',
  instance: 'A2006', // AutoCount's usual SQL Server instance name
  port: undefined,
  database: undefined, // AutoCount account books are usually named AED_xxx
  user: undefined,
  encrypt: false,
  trustServerCertificate: true,
  maxRows: 200,
  queryTimeoutMs: 15000,
  schema: DEFAULT_SCHEMA,
};

function deepMerge(base, over) {
  if (over === undefined) return base;
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = deepMerge(base[k], v);
  return out;
}

export function loadConfig({ path, env = process.env } = {}) {
  const file = path ?? env.ACMCP_CONFIG;
  let fromFile = {};
  if (file) {
    if (!existsSync(file)) throw new Error(`Config file not found: ${file}`);
    fromFile = JSON.parse(readFileSync(file, 'utf8'));
  }
  if ('password' in fromFile) {
    throw new Error('Do not put the password in the config file. Set ACMCP_PASSWORD instead.');
  }
  const cfg = deepMerge(DEFAULTS, fromFile);
  // Environment overrides for the connection.
  if (env.ACMCP_SERVER) cfg.server = env.ACMCP_SERVER;
  if (env.ACMCP_INSTANCE !== undefined) cfg.instance = env.ACMCP_INSTANCE || undefined;
  if (env.ACMCP_PORT) cfg.port = Number(env.ACMCP_PORT);
  if (env.ACMCP_DATABASE) cfg.database = env.ACMCP_DATABASE;
  if (env.ACMCP_USER) cfg.user = env.ACMCP_USER;
  cfg.password = env.ACMCP_PASSWORD;

  const missing = ['server', 'database', 'user', 'password'].filter((k) => !cfg[k]);
  if (missing.length) throw new Error(`Missing settings: ${missing.join(', ')}`);
  if (!(cfg.maxRows > 0 && cfg.maxRows <= 1000)) throw new Error('maxRows must be 1..1000');
  return cfg;
}
