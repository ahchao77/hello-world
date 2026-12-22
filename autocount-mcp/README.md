# AutoCount read-only MCP server

Lets Claude Desktop **read** your AutoCount Accounting 2.x data: Sales Orders,
Delivery Orders, Invoices, outstanding quantities, customers and items. It is the
lookup half of the scan-to-invoice check: Claude reads a signed D/O photo, then
uses these tools to compare it with what AutoCount holds.

**It cannot change anything.** Four separate locks:

1. It logs in with a SQL login that only has `db_datareader`, plus an explicit `DENY` on every write.
2. At startup it checks that login's permissions and **refuses to start** if the login can insert, update, delete or alter anything (so an admin or `sa` login is rejected).
3. Every statement it sends is a fixed `SELECT` written in this code. Claude can't send its own SQL; anything that isn't a plain read is blocked before it reaches the database.
4. Everything Claude types (document numbers, names) is passed as a parameter, never pasted into SQL.

## Tools

| Tool | What it answers |
| --- | --- |
| `autocount_status` | Which database, that the login is read-only, what was found, any warnings |
| `autocount_get_document` | One S/O, D/O, invoice or cash sale with its lines; for S/O and D/O, transferred and outstanding qty per line |
| `autocount_list_outstanding` | S/O or D/O not yet fully transferred, by customer and date |
| `autocount_find_transfers` | Which D/O or invoices were made from an S/O or D/O (double-billing check) |
| `autocount_search_documents` | Near matches by part of a number, customer or date (for misread numbers) |
| `autocount_get_debtor` | Customer by code or name |
| `autocount_get_item` | Item by code or description, with UOMs, rates and prices |

## Setup

### 1. On the main server (once, by whoever has SQL admin rights)

1. Open SQL Server Management Studio and connect to the AutoCount instance (usually `SERVERNAME\A2006`).
2. Find your account book's database name (usually starts with `AED_`).
3. Open [`sql/create-readonly-login.sql`](sql/create-readonly-login.sql), replace `AED_YOURBOOK` and the password, and run it.
4. Make sure this laptop can reach SQL Server: AutoCount on the laptop already does, so usually nothing to change. If not, allow SQL Server and SQL Server Browser (UDP 1434) through the server's Windows Firewall.

### 2. On the laptop with Claude Desktop

1. Install Node.js 20 or newer (already installed on the office laptop).
2. Copy this folder to e.g. `C:\autocount-mcp` and run `npm install` inside it.
3. Open Claude Desktop, Settings > Developer > Edit Config, and add:

```json
{
  "mcpServers": {
    "autocount": {
      "command": "node",
      "args": ["C:\\autocount-mcp\\src\\index.js"],
      "env": {
        "ACMCP_SERVER": "MAIN-SERVER-PC",
        "ACMCP_INSTANCE": "A2006",
        "ACMCP_DATABASE": "AED_YOURBOOK",
        "ACMCP_USER": "claude_readonly",
        "ACMCP_PASSWORD": "the password from step 1"
      }
    }
  }
}
```

4. Restart Claude Desktop and ask: "Run autocount_status". It should say `readOnlyLogin: true`.

If SQL Server uses a fixed port instead of a named instance, set `"ACMCP_PORT": "1433"` and `"ACMCP_INSTANCE": ""`.

The password sits in that config file on the laptop. Because the login can only read, a leak exposes data but cannot change it. Still, keep the laptop locked and don't reuse the password.

## Check on first connection (do not skip)

The table and column names are AutoCount 2.x defaults. The server compares them
with the real database at startup and refuses to start, naming what's missing,
if a required one is absent. Then check these by hand against AutoCount itself:

1. Run `autocount_status`. `transferCodesSeenInData` must show `DO` and `SO` in the invoice lines. If AutoCount uses other codes, set `schema.fromDocTypeCodes` in a config file.
2. Pick 3 D/O you know: one fully invoiced, one partly, one not invoiced. Compare `autocount_get_document` with AutoCount's own D/O outstanding report. They must agree.
3. Do the same for an outstation S/O that went straight to invoice.

## Known limits

- Outstanding qty comes from AutoCount's own `TransferedQty` on each S/O and D/O line (`autocount_status` shows `outstandingMethod`). On the first real database, matching invoice lines back by `FromDocDtlKey` gave wrong answers, so that is only a fallback when the column is missing. In fallback mode, Cancel S/O is not subtracted and the later document is assumed to use the same UOM.
- FOC qty is shown but not included in outstanding qty.
- Results are capped at `maxRows` (default 200) lines or documents per call.
- What Claude looks up (customer names, prices, quantities) is sent to Claude to answer you.

## Optional config file

Copy `config.example.json` to `config.json`, edit it, and set `ACMCP_CONFIG` to its path.
It can override table or column names under `schema` (see `src/config.js` for the full list).
Never put the password in it; the server refuses to start if you do.

## Tests

```
npm test                 # unit tests
npm run test:sql         # also runs against a real SQL Server with a fake AutoCount database
```

`test:sql` expects SQL Server on `localhost:1433` with sa password `Test_Pass_123!`, e.g.:
`docker run -d -e ACCEPT_EULA=Y -e MSSQL_SA_PASSWORD='Test_Pass_123!' -p 1433:1433 mcr.microsoft.com/mssql/server:2022-latest`
