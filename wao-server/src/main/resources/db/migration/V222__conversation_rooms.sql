-- 新会话独立存储。旧共享聊天室、飞书归档和组织文件库均不能读到私信。
CREATE TABLE im_room (
    id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    direct_key CHAR(64) CHARACTER SET ascii COLLATE ascii_bin UNIQUE,
    title VARCHAR(80) NOT NULL,
    owner_id VARCHAR(32) NOT NULL,
    last_seq BIGINT NOT NULL DEFAULT 0,
    updated_at DATETIME(6) NOT NULL,
    CONSTRAINT fk_im_owner FOREIGN KEY (owner_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE im_participant (
    room_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    member_id VARCHAR(32) NOT NULL,
    joined_seq BIGINT NOT NULL,
    read_seq BIGINT NOT NULL,
    pinned BOOLEAN NOT NULL DEFAULT FALSE,
    muted BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (room_id, member_id),
    KEY ix_im_member (member_id, room_id),
    CONSTRAINT fk_im_part_room FOREIGN KEY (room_id) REFERENCES im_room(id),
    CONSTRAINT fk_im_part_member FOREIGN KEY (member_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE im_message (
    room_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    seq BIGINT NOT NULL,
    sender_id VARCHAR(32) NOT NULL,
    nonce VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    body TEXT NOT NULL,
    reply_seq BIGINT,
    file_name VARCHAR(255),
    media_type VARCHAR(64),
    created_at DATETIME(6) NOT NULL,
    revision INT NOT NULL DEFAULT 0,
    recalled BOOLEAN NOT NULL DEFAULT FALSE,
    PRIMARY KEY (room_id, seq),
    UNIQUE KEY uk_im_send (room_id, sender_id, nonce),
    CONSTRAINT fk_im_msg_room FOREIGN KEY (room_id) REFERENCES im_room(id),
    CONSTRAINT fk_im_msg_sender FOREIGN KEY (sender_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE im_attachment (
    room_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    seq BIGINT NOT NULL,
    payload LONGBLOB NOT NULL,
    PRIMARY KEY (room_id, seq),
    CONSTRAINT fk_im_attachment FOREIGN KEY (room_id, seq) REFERENCES im_message(room_id, seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE im_reaction (
    room_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    seq BIGINT NOT NULL,
    member_id VARCHAR(32) NOT NULL,
    emoji VARCHAR(16) NOT NULL,
    PRIMARY KEY (room_id, seq, member_id),
    CONSTRAINT fk_im_react_member FOREIGN KEY (member_id) REFERENCES member(id),
    CONSTRAINT fk_im_react_msg FOREIGN KEY (room_id, seq) REFERENCES im_message(room_id, seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
