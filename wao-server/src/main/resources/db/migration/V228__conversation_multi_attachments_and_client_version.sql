-- 支持单条会话消息多附件图文混排与成员桌面端版本记录
CREATE TABLE im_message_attachment (
    room_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    seq BIGINT NOT NULL,
    idx INT NOT NULL,
    file_name VARCHAR(255) NOT NULL,
    media_type VARCHAR(64) NOT NULL,
    payload LONGBLOB NOT NULL,
    PRIMARY KEY (room_id, seq, idx),
    CONSTRAINT fk_im_msg_att FOREIGN KEY (room_id, seq) REFERENCES im_message(room_id, seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE im_member_client (
    member_id VARCHAR(32) PRIMARY KEY,
    client_version VARCHAR(64) NOT NULL,
    client_platform VARCHAR(16) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    CONSTRAINT fk_im_member_client FOREIGN KEY (member_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
