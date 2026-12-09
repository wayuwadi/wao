-- 通话端点和握手只在短租约内有效。音视频由 WebRTC 传输，服务端不录制。
CREATE TABLE im_call_peer (
    room_id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    member_id VARCHAR(32) NOT NULL,
    endpoint CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    video BOOLEAN NOT NULL,
    expires_at DATETIME(6) NOT NULL,
    PRIMARY KEY (room_id, member_id),
    UNIQUE KEY uk_im_endpoint (endpoint),
    KEY ix_im_expiry (expires_at),
    CONSTRAINT fk_im_call_member FOREIGN KEY (room_id,member_id)
        REFERENCES im_participant(room_id,member_id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE im_call_signal (
    sender CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    recipient CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    description TEXT NOT NULL,
    PRIMARY KEY (sender,recipient),
    CONSTRAINT fk_im_signal_from FOREIGN KEY (sender) REFERENCES im_call_peer(endpoint) ON DELETE CASCADE,
    CONSTRAINT fk_im_signal_to FOREIGN KEY (recipient) REFERENCES im_call_peer(endpoint) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
