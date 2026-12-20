-- 每次只更新本人在当前私聊的最近一次就位打卡记录，不在其他会话共享。
ALTER TABLE im_participant ADD COLUMN last_ready_at BIGINT NULL DEFAULT NULL;
