// Thin wrapper around mssql. Only SELECT / WITH statements are ever sent.

import sql from 'mssql';

const READ_ONLY_START = /^\s*(SELECT|WITH)\b/i;
const FORBIDDEN = /\b(INSERT|UPDATE|DELETE|MERGE|DROP|ALTER|CREATE|TRUNCATE|EXEC|EXECUTE|GRANT|REVOKE|DENY|BACKUP|RESTORE|INTO)\b/i;

export function assertReadOnly(text) {
  const code = text.replace(/'(?:[^']|'')*'/g, "''"); // ignore words inside string literals
  if (!READ_ONLY_START.test(code) || FORBIDDEN.test(code) || code.includes(';')) {
    throw new Error('Refusing to run a statement that is not a plain read.');
  }
}

function bind(req, name, value) {
  if (value === null || value === undefined) return req.input(name, sql.NVarChar, null);
  if (value instanceof Date) return req.input(name, sql.Date, value);
  if (typeof value === 'bigint') return req.input(name, sql.BigInt, value.toString());
  if (typeof value === 'number' && Number.isInteger(value)) return req.input(name, sql.BigInt, value);
  if (typeof value === 'number') return req.input(name, sql.Float, value);
  return req.input(name, sql.NVarChar(4000), String(value));
}

export async function connect(cfg) {
  const pool = new sql.ConnectionPool({
    server: cfg.server,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    requestTimeout: cfg.queryTimeoutMs,
    connectionTimeout: 15000,
    pool: { max: 3, min: 0, idleTimeoutMillis: 30000 },
    options: {
      instanceName: cfg.port ? undefined : cfg.instance,
      encrypt: cfg.encrypt,
      trustServerCertificate: cfg.trustServerCertificate,
      readOnlyIntent: true,
      appName: 'autocount-readonly-mcp',
    },
  });
  await pool.connect();
  return {
    async query(text, params = {}) {
      assertReadOnly(text);
      const req = pool.request();
      for (const [k, v] of Object.entries(params)) bind(req, k, v);
      const res = await req.query(text);
      return res.recordset ?? [];
    },
    close: () => pool.close(),
  };
}
