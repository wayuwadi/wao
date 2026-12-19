-- 聊天消息共享转存记录：只存定位与脱敏最小元数据，目标详情在读取时按实时 ACL 裁剪。
CREATE TABLE im_message_conversion (
    id          CHAR(32)    CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    room_id     CHAR(32)    CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    seq         BIGINT      NOT NULL,
    kind        VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    creator_id  VARCHAR(32) NOT NULL,
    target_id   VARCHAR(64) NOT NULL,
    status      VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'active',
    meta_json   JSON        NULL,
    created_at  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at  DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    UNIQUE KEY uk_im_conv_target (room_id, seq, kind, target_id),
    KEY idx_im_conv_room_seq (room_id, seq, status, created_at),
    KEY idx_im_conv_target (kind, target_id),
    CONSTRAINT fk_im_conv_msg FOREIGN KEY (room_id, seq) REFERENCES im_message(room_id, seq) ON DELETE CASCADE,
    CONSTRAINT fk_im_conv_creator FOREIGN KEY (creator_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
