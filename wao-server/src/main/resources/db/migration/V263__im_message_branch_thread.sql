-- WAO 聊天「分支回复」单列最小扩展（0 新建表、0 新建房间；兼容 MySQL 8/9 与 H2 MODE=MySQL）。
ALTER TABLE im_message ADD COLUMN thread_root_seq BIGINT NULL;
CREATE INDEX idx_im_message_room_thread ON im_message (room_id, thread_root_seq, seq);
