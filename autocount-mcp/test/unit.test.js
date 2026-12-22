import { test } from 'node:test';
import assert from 'node:assert/strict';
import { q, likeContains, searchSql } from '../src/sql.js';
import { assertReadOnly } from '../src/db.js';
import { loadConfig, DEFAULT_SCHEMA } from '../src/config.js';

test('identifiers from config are validated and quoted', () => {
  assert.equal(q('DODtl'), '[DODtl]');
  for (const bad of ['DO; DROP TABLE x', 'a]b', '', '1abc', 'a b', null]) {
    assert.throws(() => q(bad), /Unsafe SQL identifier/);
  }
});

test('LIKE wildcards in user text are escaped', () => {
  assert.equal(likeContains('50%_[x]'), '%50\\%\\_\\[x]%');
});

test('only plain reads pass the guard', () => {
  assertReadOnly('SELECT 1');
  assertReadOnly("WITH a AS (SELECT 'DELETE' AS w) SELECT * FROM a");
  for (const bad of [
    'DELETE FROM IV',
    'SELECT 1; DELETE FROM IV',
    'UPDATE IV SET x=1',
    'SELECT * INTO x FROM IV',
    'EXEC sp_who',
    ' drop table IV',
  ]) {
    assert.throws(() => assertReadOnly(bad), /not a plain read/);
  }
});

test('search needs at least one filter', () => {
  assert.throws(() => searchSql(DEFAULT_SCHEMA, 'DO', {}), /at least one search filter/);
});

test('config refuses a password in the file and needs the essentials', () => {
  assert.throws(() => loadConfig({ env: {} }), /Missing settings: database, user, password/);
  const cfg = loadConfig({
    env: { ACMCP_SERVER: 'srv', ACMCP_DATABASE: 'AED_X', ACMCP_USER: 'u', ACMCP_PASSWORD: 'p' },
  });
  assert.equal(cfg.instance, 'A2006');
  assert.equal(cfg.schema.docTypes.DO.detail, 'DODtl');
});
