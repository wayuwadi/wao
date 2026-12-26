-- 记录成员最近在线状态与精确双时间语义（本次上线时间 / 上一次在线时间 / 最后在线时间与设备），支持服务端重启恢复。
CREATE TABLE im_member_presence (
    member_id VARCHAR(32) PRIMARY KEY,
    online_since BIGINT NULL DEFAULT NULL,
    previous_online_at BIGINT NULL DEFAULT NULL,
    last_online_at BIGINT NULL DEFAULT NULL,
    last_platform VARCHAR(16) NULL DEFAULT NULL,
    last_seen_at BIGINT NULL DEFAULT NULL,
    updated_at DATETIME(6) NOT NULL,
    CONSTRAINT fk_im_member_presence_member FOREIGN KEY (member_id) REFERENCES member(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
