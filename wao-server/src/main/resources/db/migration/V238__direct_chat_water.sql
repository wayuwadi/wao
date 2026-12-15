-- 每次只更新本人在当前私聊的最近一次记录，不在其他会话共享。
ALTER TABLE im_participant ADD COLUMN last_water_at BIGINT NOT NULL DEFAULT 0;
