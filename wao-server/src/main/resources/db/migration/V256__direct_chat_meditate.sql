-- 每次只更新本人在当前私聊的最近一次冥想打卡及当日次数（按 Asia/Shanghai 自然日归零），不在其他会话共享。
ALTER TABLE im_participant ADD COLUMN last_meditate_at BIGINT NULL DEFAULT NULL;
ALTER TABLE im_participant ADD COLUMN meditate_day VARCHAR(10) NULL DEFAULT NULL;
ALTER TABLE im_participant ADD COLUMN meditate_count INT NOT NULL DEFAULT 0;
