-- 仅存定位。标题、发送人和附件在读取时按原会话权限解析。
CREATE TABLE material_chat_reference (
    member_id VARCHAR(32) NOT NULL,
    room_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    seq BIGINT NOT NULL,
    idx INT NOT NULL,
    saved_at DATETIME(6) NOT NULL,
    PRIMARY KEY (member_id, room_id, seq, idx),
    CONSTRAINT fk_material_participant FOREIGN KEY (room_id, member_id)
        REFERENCES im_participant(room_id, member_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
