-- 允许同一成员对同一条会话消息同时添加多个不同表情，并按添加顺序稳定展示。
ALTER TABLE im_reaction
    ADD COLUMN created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    DROP PRIMARY KEY,
    ADD PRIMARY KEY (room_id, seq, member_id, emoji);
