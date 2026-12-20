-- 每次只更新本人在当前私聊的最近一次下线打卡记录，不在其他会话共享。
ALTER TABLE im_participant ADD COLUMN last_offline_at BIGINT NULL DEFAULT NULL;
