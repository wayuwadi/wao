-- 放宽密钥库条目网址列宽：V9 定义的 VARCHAR(256) 在粘贴带长查询参数 / SSO 重定向的完整 URL 时会触发 MysqlDataTruncation。
-- site 不在任何索引上，无损扩宽至 VARCHAR(2048) 同时兼容 MySQL 8/9 与 H2，并保留原有可空约束。
ALTER TABLE vault_item MODIFY COLUMN site VARCHAR(2048) NULL;
