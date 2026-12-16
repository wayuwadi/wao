-- 旧页面保持原有公开状态。下线保留后缀、内容、图标与归属。
ALTER TABLE hosted_page ADD COLUMN published BOOLEAN NOT NULL DEFAULT TRUE;
