CREATE TABLE im_urgent_recipient (
    room_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    seq BIGINT NOT NULL,
    member_id VARCHAR(32) NOT NULL,
    acknowledged_at DATETIME(6),
    PRIMARY KEY (room_id, seq, member_id),
    KEY ix_im_urgent_pending (member_id, acknowledged_at, room_id, seq),
    CONSTRAINT fk_im_urgent_message FOREIGN KEY (room_id, seq) REFERENCES im_message(room_id, seq),
    CONSTRAINT fk_im_urgent_member FOREIGN KEY (member_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
