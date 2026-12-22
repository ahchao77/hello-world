// Runs against a real SQL Server (Docker) holding a fake AutoCount database.
// Skipped unless TEST_SQL=1.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildFixture, cfgFor, SA, RO_PASSWORD } from './fixture.js';
import { connect } from '../src/db.js';
import { prepare } from '../src/index.js';
import { buildServer } from '../src/server.js';
import { DEFAULTS } from '../src/config.js';

const enabled = process.env.TEST_SQL === '1';
let db;
let client;

async function call(name, args = {}) {
  const r = await client.callTool({ name, arguments: args });
  if (r.isError) return { error: r.content[0].text };
  return r.structuredContent;
}

before(async () => {
  if (!enabled) return;
  await buildFixture();
  const cfg = { ...DEFAULTS, ...cfgFor('claude_readonly', RO_PASSWORD) };
  db = await connect(cfg);
  const { schema, status } = await prepare(cfg, db);
  const server = buildServer({ db, schema, cfg, status });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: 'test', version: '1' });
  await client.connect(b);
});

after(async () => {
  await client?.close();
  await db?.close();
});

test('refuses to start with an admin login', { skip: !enabled }, async () => {
  const cfg = { ...DEFAULTS, ...cfgFor('sa', SA.password) };
  const adminDb = await connect(cfg);
  try {
    await assert.rejects(prepare(cfg, adminDb), /login can change data/);
  } finally {
    await adminDb.close();
  }
});

test('the read-only login really cannot write', { skip: !enabled }, async () => {
  const sql = (await import('mssql')).default;
  const pool = await new sql.ConnectionPool({
    ...SA,
    user: 'claude_readonly',
    password: RO_PASSWORD,
    database: 'AED_TEST',
  }).connect();
  await assert.rejects(pool.request().query("UPDATE IV SET Cancelled='T'"), /permission was denied/);
  await pool.close();
});

test('status reports read-only and the missing cash sale tables', { skip: !enabled }, async () => {
  const s = await call('autocount_status');
  assert.equal(s.readOnlyLogin, true);
  assert.deepEqual(s.documentTypes, ['SO', 'DO', 'IV']);
  assert.ok(s.warnings.some((w) => w.startsWith('CS')));
  assert.deepEqual(s.transferCodesSeenInData.IV.map((r) => r.code).sort(), ['DO', 'SO']);
});

test('tools are all marked read-only', { skip: !enabled }, async () => {
  const { tools } = await client.listTools();
  assert.equal(tools.length, 7);
  for (const t of tools) assert.equal(t.annotations.readOnlyHint, true, t.name);
});

test('D/O partly invoiced: cancelled invoice does not count', { skip: !enabled }, async () => {
  const d = await call('autocount_get_document', { docType: 'DO', docNo: 'DO-0001' });
  assert.equal(d.found, true);
  assert.equal(d.debtorCode, '300-A001');
  assert.equal(d.fullyTransferred, false);
  assert.deepEqual(
    d.lines.map((l) => [l.itemCode, l.qty, l.transferredQty, l.outstandingQty, l.fromDocNo]),
    [
      ['ITEM1', 10, 10, 0, 'SO-0001'],
      ['ITEM2', 3, 0, 3, 'SO-0001'],
    ],
  );
});

test('S/O lines count both D/O and direct invoice transfers', { skip: !enabled }, async () => {
  const so1 = await call('autocount_get_document', { docType: 'SO', docNo: 'SO-0001' });
  assert.deepEqual(so1.lines.map((l) => l.outstandingQty), [0, 2]);
  const so2 = await call('autocount_get_document', { docType: 'SO', docNo: 'SO-0002' });
  assert.equal(so2.fullyTransferred, true); // outstation: S/O straight to invoice
});

test('invoice shows its shipping line and has no outstanding fields', { skip: !enabled }, async () => {
  const iv = await call('autocount_get_document', { docType: 'IV', docNo: 'IV-0004' });
  assert.equal(iv.lines[1].itemCode, 'SHIP');
  assert.equal('outstandingQty' in iv.lines[0], false);
});

test('outstanding lists skip fully transferred and cancelled documents', { skip: !enabled }, async () => {
  const dos = await call('autocount_list_outstanding', { docType: 'DO' });
  assert.deepEqual(dos.documents.map((d) => [d.docNo, d.outstandingQty]), [['DO-0001', 3]]);
  const sos = await call('autocount_list_outstanding', { docType: 'SO', debtorCode: '300-A001' });
  assert.deepEqual(sos.documents.map((d) => d.docNo), ['SO-0001']); // SO-0003 is cancelled
  const none = await call('autocount_list_outstanding', { docType: 'DO', dateFrom: '2026-12-06', dateTo: '2026-12-31' });
  assert.equal(none.count, 0);
});

test('find_transfers catches double billing attempts, including cancelled invoices', { skip: !enabled }, async () => {
  const r = await call('autocount_find_transfers', { docType: 'DO', docNo: 'DO-0001' });
  assert.deepEqual(
    r.documents.map((d) => [d.docNo, d.cancelled, d.qty]).sort(),
    [
      ['IV-0001', false, 10],
      ['IV-0002', true, 3],
    ],
  );
});

test('a misread number is not found, and search shows near matches', { skip: !enabled }, async () => {
  const miss = await call('autocount_get_document', { docType: 'DO', docNo: 'DO-0008' });
  assert.equal(miss.found, false);
  const near = await call('autocount_search_documents', { docType: 'DO', docNoContains: 'DO-000' });
  assert.equal(near.count, 2);
});

test('injection attempts are treated as plain text', { skip: !enabled }, async () => {
  const r = await call('autocount_get_document', { docType: 'DO', docNo: "x' OR 1=1 --" });
  assert.equal(r.found, false);
  const s = await call('autocount_search_documents', { docType: 'IV', debtorNameContains: "%' ; DELETE FROM IV --" });
  assert.equal(s.count, 0);
  const still = await call('autocount_get_document', { docType: 'IV', docNo: 'IV-0001' });
  assert.equal(still.found, true);
});

test('customer and item lookups', { skip: !enabled }, async () => {
  const d = await call('autocount_get_debtor', { nameContains: 'outstation' });
  assert.deepEqual(d.debtors, [{ code: '300-B001', name: 'Beta Motor (Outstation)' }]);
  const i = await call('autocount_get_item', { code: 'ITEM1' });
  assert.deepEqual(i.items[0].uoms, [
    { uom: 'PCS', rate: 1, price: 10 },
    { uom: 'CTN', rate: 20, price: 190 },
  ]);
});

test('bad input is rejected cleanly', { skip: !enabled }, async () => {
  const r = await call('autocount_list_outstanding', { docType: 'DO', dateFrom: '2026-02-30' });
  assert.match(r.error, /real date|YYYY-MM-DD/);
  const c = await call('autocount_get_document', { docType: 'CS', docNo: 'CS-1' });
  assert.match(c.error, /not available/);
});

test('outstanding uses AutoCount TransferedQty, even when line links are unreliable', { skip: !enabled }, async () => {
  const s = await call('autocount_status');
  assert.deepEqual(s.outstandingMethod, { SO: 'AutoCount TransferedQty column', DO: 'AutoCount TransferedQty column' });
  // IV-0003's FromDocDtlKey does not point at DO-0002's line, as seen in real data.
  const d = await call('autocount_get_document', { docType: 'DO', docNo: 'DO-0002' });
  assert.equal(d.fullyTransferred, true);
  const dos = await call('autocount_list_outstanding', { docType: 'DO' });
  assert.deepEqual(dos.documents.map((x) => x.docNo), ['DO-0001']);
});

test('falls back to linked documents when TransferedQty is absent', { skip: !enabled }, async () => {
  const cfg = { ...DEFAULTS, ...cfgFor('claude_readonly', RO_PASSWORD) };
  cfg.schema = { ...DEFAULTS.schema, transferedQtyColumn: 'NoSuchColumn' };
  const db2 = await connect(cfg);
  try {
    const { schema, status } = await prepare(cfg, db2);
    assert.equal(status.outstandingMethod.DO, 'linked documents');
    const { createTools } = await import('../src/tools.js');
    const t = createTools({ db: db2, schema, cfg });
    const d = await t.getDocument({ docType: 'DO', docNo: 'DO-0001' });
    assert.deepEqual(d.lines.map((l) => l.outstandingQty), [0, 3]);
  } finally {
    await db2.close();
  }
});
