-- 聊天消息软删除（保留原消息正文、附件及关联记录，仅在双端聊天展示时隐藏）。
-- 兼容 MySQL 9、PostgreSQL 与 H2 MODE=MySQL。
ALTER TABLE im_message
    ADD COLUMN deleted BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN deleted_at DATETIME(6) NULL,
    ADD COLUMN deleted_by VARCHAR(32) NULL;

CREATE INDEX ix_im_message_room_deleted_seq
    ON im_message (room_id, deleted, seq);
