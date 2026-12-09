ALTER TABLE im_room ADD COLUMN announcement TEXT NULL;
CREATE TABLE im_group_link (
    id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    room_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    title VARCHAR(60) NOT NULL,
    url VARCHAR(2000) NOT NULL,
    document BOOLEAN NOT NULL,
    created_at DATETIME(6) NOT NULL,
    FOREIGN KEY (room_id) REFERENCES im_room(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
CREATE TABLE im_message_pin (
    room_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    seq BIGINT NOT NULL,
    PRIMARY KEY(room_id,seq),
    FOREIGN KEY(room_id,seq) REFERENCES im_message(room_id,seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
