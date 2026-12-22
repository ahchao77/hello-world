// MCP tool definitions. Every tool is read-only.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { createTools } from './tools.js';

const DocType = z.enum(['SO', 'DO', 'IV', 'CS']);
const SourceType = z.enum(['SO', 'DO']);
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const Text = z.string().trim().min(1).max(100);
const Limit = z.number().int().min(1).max(1000).optional();

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function wrap(fn) {
  return async (args) => {
    try {
      const out = await fn(args);
      return { content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `Error: ${e.message}` }] };
    }
  };
}

export function buildServer({ db, schema, cfg, status }) {
  const t = createTools({ db, schema, cfg });
  const server = new McpServer({ name: 'autocount-readonly', version: '0.1.0' });

  server.registerTool(
    'autocount_status',
    {
      title: 'Connection and schema status',
      description:
        'Shows which AutoCount database this server reads, that the login is read-only, which document types were found, and any schema warnings. Call this first if a lookup fails.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    wrap(async () => status),
  );

  server.registerTool(
    'autocount_get_document',
    {
      title: 'Get one S/O, D/O, invoice or cash sale',
      description:
        'Looks up one document by its exact number and returns header and lines. For S/O and D/O each line also has transferredQty and outstandingQty (qty not yet carried to a later document). Use the exact document number; if not found, use autocount_search_documents to find near matches instead of guessing.',
      inputSchema: { docType: DocType, docNo: Text },
      annotations: READ_ONLY,
    },
    wrap(t.getDocument),
  );

  server.registerTool(
    'autocount_list_outstanding',
    {
      title: 'List outstanding S/O or D/O',
      description:
        'Lists S/O or D/O that still have quantity not transferred to a later document (D/O or invoice), oldest first. Filter by debtor code and date range (YYYY-MM-DD).',
      inputSchema: { docType: SourceType, debtorCode: Text.optional(), dateFrom: Day.optional(), dateTo: Day.optional(), limit: Limit },
      annotations: READ_ONLY,
    },
    wrap(t.listOutstanding),
  );

  server.registerTool(
    'autocount_find_transfers',
    {
      title: 'Find documents made from an S/O or D/O',
      description:
        'Lists the D/O, invoices and cash sales that were transferred from a given S/O or D/O, including cancelled ones. Use it to catch double billing before invoicing.',
      inputSchema: { docType: SourceType, docNo: Text },
      annotations: READ_ONLY,
    },
    wrap(t.findTransfers),
  );

  server.registerTool(
    'autocount_search_documents',
    {
      title: 'Search documents',
      description:
        'Finds documents by part of the number, debtor code, part of the debtor name, and/or date range. Use it to check a document number read from a photo against near matches.',
      inputSchema: {
        docType: DocType,
        docNoContains: Text.optional(),
        debtorCode: Text.optional(),
        debtorNameContains: Text.optional(),
        dateFrom: Day.optional(),
        dateTo: Day.optional(),
        limit: Limit,
      },
      annotations: READ_ONLY,
    },
    wrap(t.searchDocuments),
  );

  server.registerTool(
    'autocount_get_debtor',
    {
      title: 'Find a customer',
      description: 'Finds a customer (debtor) by exact account code or by part of the name.',
      inputSchema: { code: Text.optional(), nameContains: Text.optional(), limit: Limit },
      annotations: READ_ONLY,
    },
    wrap(t.getDebtor),
  );

  server.registerTool(
    'autocount_get_item',
    {
      title: 'Find a stock item',
      description: 'Finds a stock item by exact code or by part of the description, with its UOMs, UOM rates and prices.',
      inputSchema: { code: Text.optional(), descriptionContains: Text.optional(), limit: Limit },
      annotations: READ_ONLY,
    },
    wrap(t.getItem),
  );

  return server;
}
