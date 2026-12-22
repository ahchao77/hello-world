-- Run ONCE on the AutoCount SQL Server, as an administrator (e.g. in SQL Server
-- Management Studio connected to SERVERNAME\A2006).
-- 1. Replace AED_YOURBOOK with your account book's database name.
-- 2. Replace the password with a long random one. Keep it out of chat and email.
-- The login can only READ. It cannot insert, update or delete anything.

USE [master];
CREATE LOGIN [claude_readonly] WITH PASSWORD = N'CHANGE-ME-to-a-long-random-password',
    CHECK_POLICY = ON, DEFAULT_DATABASE = [AED_YOURBOOK];
GO

USE [AED_YOURBOOK];
CREATE USER [claude_readonly] FOR LOGIN [claude_readonly];
ALTER ROLE [db_datareader] ADD MEMBER [claude_readonly];
-- Belt and braces: explicitly deny every kind of write.
DENY INSERT, UPDATE, DELETE, ALTER, EXECUTE TO [claude_readonly];
GO

-- To remove it later:
--   USE [AED_YOURBOOK]; DROP USER [claude_readonly];
--   USE [master];       DROP LOGIN [claude_readonly];
