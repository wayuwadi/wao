-- 升级 agenda_feed 支持多来源外部日程（多 ICS / 文件 + Mac EventKit 只读加密快照）
ALTER TABLE agenda_feed ADD COLUMN id VARCHAR(64) NULL;
ALTER TABLE agenda_feed ADD COLUMN name VARCHAR(120) NOT NULL DEFAULT '';
ALTER TABLE agenda_feed ADD COLUMN color VARCHAR(32) NOT NULL DEFAULT '';
ALTER TABLE agenda_feed ADD COLUMN source_type VARCHAR(24) NOT NULL DEFAULT 'ICS_URL';
ALTER TABLE agenda_feed ADD COLUMN external_key VARCHAR(255) NULL;
ALTER TABLE agenda_feed ADD COLUMN account_name VARCHAR(120) NOT NULL DEFAULT '';
ALTER TABLE agenda_feed ADD COLUMN enabled BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE agenda_feed ADD COLUMN sort_order INT NOT NULL DEFAULT 0;
ALTER TABLE agenda_feed ADD COLUMN hide_title BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE agenda_feed ADD COLUMN synced_at DATETIME NULL;
ALTER TABLE agenda_feed ADD COLUMN created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE agenda_feed ADD COLUMN updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP;

UPDATE agenda_feed
   SET id = LEFT(CONCAT('legacy-', LOWER(provider), '-', member_id), 64),
       name = CASE provider
         WHEN 'WECOM' THEN '企业微信'
         WHEN 'FEISHU' THEN '飞书'
         WHEN 'MICROSOFT' THEN '微软工作日历 · Teams'
         ELSE provider
       END,
       color = CASE provider
         WHEN 'WECOM' THEN '#2C8A5B'
         WHEN 'FEISHU' THEN '#3370FF'
         WHEN 'MICROSOFT' THEN '#6957E6'
         ELSE '#2C8A5B'
       END
 WHERE id IS NULL OR id = '';

ALTER TABLE agenda_feed MODIFY COLUMN id VARCHAR(64) NOT NULL;
ALTER TABLE agenda_feed DROP PRIMARY KEY;
ALTER TABLE agenda_feed ADD PRIMARY KEY (id);

CREATE INDEX idx_agenda_feed_member ON agenda_feed (member_id, sort_order, created_at);
CREATE UNIQUE INDEX uk_agenda_feed_member_ext ON agenda_feed (member_id, source_type, external_key);
