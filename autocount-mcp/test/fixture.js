// Builds a small fake AutoCount database in a test SQL Server (Docker), with a
// read-only login made by the same script customers run.

import sql from 'mssql';
import { readFileSync } from 'node:fs';

export const SA = {
  server: process.env.TEST_SQL_SERVER ?? 'localhost',
  port: Number(process.env.TEST_SQL_PORT ?? 1433),
  user: 'sa',
  password: process.env.TEST_SQL_SA_PASSWORD ?? 'Test_Pass_123!',
  options: { encrypt: false, trustServerCertificate: true },
};
export const DB = 'AED_TEST';
export const RO_PASSWORD = 'Ro_Test_Pass_456!';

const TABLES = `
CREATE TABLE Debtor (AccNo NVARCHAR(12) PRIMARY KEY, CompanyName NVARCHAR(100));
CREATE TABLE Item (ItemCode NVARCHAR(30) PRIMARY KEY, Description NVARCHAR(100));
CREATE TABLE ItemUOM (ItemCode NVARCHAR(30), UOM NVARCHAR(8), Rate DECIMAL(18,6), Price DECIMAL(18,2));
${['SO', 'DO', 'IV']
  .map(
    (t) => `CREATE TABLE [${t}] (DocKey BIGINT PRIMARY KEY, DocNo NVARCHAR(30), DocDate DATETIME, DebtorCode NVARCHAR(12),
      DebtorName NVARCHAR(100), Cancelled CHAR(1), NetTotal DECIMAL(18,2), Ref NVARCHAR(30));
    CREATE TABLE [${t}Dtl] (DtlKey BIGINT PRIMARY KEY, DocKey BIGINT, Seq INT, ItemCode NVARCHAR(30), Description NVARCHAR(100),
      UOM NVARCHAR(8), Qty DECIMAL(18,4), FOCQty DECIMAL(18,4), UnitPrice DECIMAL(18,4), SubTotal DECIMAL(18,2),
      FromDocType NVARCHAR(2), FromDocNo NVARCHAR(30), FromDocDtlKey BIGINT
      ${t === 'IV' ? '' : ', TransferedQty DECIMAL(18,4)'});`,
  )
  .join('\n')}
`;

const DATA = `
INSERT Debtor VALUES ('300-A001','Alpha Trading'),('300-B001','Beta Motor (Outstation)');
INSERT Item VALUES ('ITEM1','Brake pad'),('ITEM2','Oil filter');
INSERT ItemUOM VALUES ('ITEM1','PCS',1,10),('ITEM1','CTN',20,190),('ITEM2','PCS',1,5);
INSERT SO VALUES (1,'SO-0001','2026-12-01','300-A001','Alpha Trading','F',125,NULL),
                 (2,'SO-0002','2026-12-02','300-B001','Beta Motor (Outstation)','F',50,NULL),
                 (3,'SO-0003','2026-12-03','300-A001','Alpha Trading','T',10,NULL);
INSERT SODtl VALUES (11,1,1,'ITEM1','Brake pad','PCS',10,0,10,100,NULL,NULL,NULL,10),
                    (12,1,2,'ITEM2','Oil filter','PCS',5,0,5,25,NULL,NULL,NULL,3),
                    (21,2,1,'ITEM1','Brake pad','PCS',5,0,10,50,NULL,NULL,NULL,5),
                    (31,3,1,'ITEM1','Brake pad','PCS',1,0,10,10,NULL,NULL,NULL,0);
INSERT DO VALUES (101,'DO-0001','2026-12-05','300-A001','Alpha Trading','F',115,NULL),
                 (102,'DO-0002','2026-12-06','300-A001','Alpha Trading','F',40,NULL);
INSERT DODtl VALUES (1011,101,1,'ITEM1','Brake pad','PCS',10,0,10,100,'SO','SO-0001',11,10),
                    (1012,101,2,'ITEM2','Oil filter','PCS',3,0,5,15,'SO','SO-0001',12,0),
                    (1021,102,1,'ITEM1','Brake pad','PCS',4,0,10,40,NULL,NULL,NULL,4);
INSERT IV VALUES (201,'IV-0001','2026-12-07','300-A001','Alpha Trading','F',100,NULL),
                 (202,'IV-0002','2026-12-07','300-A001','Alpha Trading','T',15,NULL),
                 (203,'IV-0003','2026-12-08','300-A001','Alpha Trading','F',40,NULL),
                 (204,'IV-0004','2026-12-08','300-B001','Beta Motor (Outstation)','F',70,NULL);
INSERT IVDtl VALUES (2011,201,1,'ITEM1','Brake pad','PCS',10,0,10,100,'DO','DO-0001',1011),
                    (2021,202,1,'ITEM2','Oil filter','PCS',3,0,5,15,'DO','DO-0001',1012),
                    (2031,203,1,'ITEM1','Brake pad','PCS',4,0,10,40,'DO','DO-0002',999999),
                    (2041,204,1,'ITEM1','Brake pad','PCS',5,0,10,50,'SO','SO-0002',21),
                    (2042,204,2,'SHIP','Shipping charge','UNIT',1,0,20,20,NULL,NULL,NULL);
`;

export async function buildFixture() {
  const pool = await new sql.ConnectionPool({ ...SA, database: 'master' }).connect();
  await pool.request().batch(`IF DB_ID('${DB}') IS NOT NULL BEGIN ALTER DATABASE [${DB}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${DB}]; END
    IF SUSER_ID('claude_readonly') IS NOT NULL DROP LOGIN [claude_readonly];
    CREATE DATABASE [${DB}];`);
  await pool.close();
  const db = await new sql.ConnectionPool({ ...SA, database: DB }).connect();
  await db.request().batch(TABLES);
  await db.request().batch(DATA);
  await db.close();

  // Run the customer-facing script, with the placeholders filled in.
  const script = readFileSync(new URL('../sql/create-readonly-login.sql', import.meta.url), 'utf8')
    .replaceAll('AED_YOURBOOK', DB)
    .replace('CHANGE-ME-to-a-long-random-password', RO_PASSWORD);
  const admin = await new sql.ConnectionPool({ ...SA, database: 'master' }).connect();
  for (const part of script.split(/^GO$/m)) {
    const body = part.replace(/^--.*$/gm, '').trim();
    if (body) await admin.request().batch(body);
  }
  await admin.close();
}

export function cfgFor(user, password) {
  return {
    server: SA.server,
    port: SA.port,
    instance: undefined,
    database: DB,
    user,
    password,
    encrypt: false,
    trustServerCertificate: true,
    maxRows: 200,
    queryTimeoutMs: 15000,
  };
}
