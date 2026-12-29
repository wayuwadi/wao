-- 成员微信读书官方 API Key 加密绑定与阅读概览缓存（兼容 MySQL 8/9 与 H2 MODE=MySQL）。
CREATE TABLE member_weread_binding (
    member_id VARCHAR(32) PRIMARY KEY,
    api_key_cipher VARBINARY(1024) NOT NULL,
    api_key_nonce VARBINARY(12) NOT NULL,
    key_hint VARCHAR(16) NOT NULL,
    share_reading_enabled TINYINT(1) NOT NULL DEFAULT 1,
    summary_cache_json MEDIUMTEXT NULL,
    summary_synced_at DATETIME(6) NULL,
    updated_at DATETIME(6) NOT NULL,
    CONSTRAINT fk_member_weread_binding_member FOREIGN KEY (member_id) REFERENCES member(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
