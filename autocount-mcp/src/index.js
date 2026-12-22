#!/usr/bin/env node
// Entry point: load config, connect, refuse to run unless read-only, serve MCP over stdio.
// Logs go to stderr only: stdout carries the MCP protocol.

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { loadConfig } from './config.js';
import { connect } from './db.js';
import { checkReadOnly, resolveSchema, tablesRead, transferCodes } from './safety.js';
import { buildServer } from './server.js';

export async function prepare(cfg, db) {
  const { schema, report } = await resolveSchema(db, cfg.schema);
  const perms = await checkReadOnly(db, tablesRead(schema));
  if (!perms.ok) {
    throw new Error(
      `This login can change data, so the server will not start. Use a read-only login.\n- ${perms.problems.join('\n- ')}`,
    );
  }
  if (report.errors.length) {
    throw new Error(`The database does not match the expected AutoCount layout:\n- ${report.errors.join('\n- ')}`);
  }
  const status = {
    server: cfg.server,
    instance: cfg.instance ?? null,
    database: cfg.database,
    readOnlyLogin: true,
    documentTypes: report.docTypes,
    transfers: schema.transfers,
    outstandingMethod: Object.fromEntries(
      Object.entries(schema.transferedQty).map(([k, c]) => [k, c ? `AutoCount ${c} column` : 'linked documents']),
    ),
    transferCodesInConfig: schema.fromDocTypeCodes,
    transferCodesSeenInData: await transferCodes(db, schema),
    warnings: report.warnings,
    maxRows: cfg.maxRows,
  };
  return { schema, status };
}

async function main() {
  const cfg = loadConfig();
  const db = await connect(cfg);
  try {
    const { schema, status } = await prepare(cfg, db);
    for (const w of status.warnings) console.error(`warning: ${w}`);
    const server = buildServer({ db, schema, cfg, status });
    await server.connect(new StdioServerTransport());
    console.error(`autocount-readonly MCP ready on ${cfg.database}`);
  } catch (e) {
    await db.close();
    throw e;
  }
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('index.js')) {
  main().catch((e) => {
    console.error(`autocount-readonly MCP failed to start: ${e.message}`);
    process.exit(1);
  });
}
