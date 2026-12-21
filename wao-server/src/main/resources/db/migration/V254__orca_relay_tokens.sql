-- 属主个人 Orca 远程接力节点专用 Bearer 令牌（与工作区令牌、话题连接器令牌严格隔离，显式授予 relay:node 权限，绝不向旧令牌扩权）。
CREATE TABLE orca_relay_token (
    id               CHAR(32)    CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    member_id        VARCHAR(32) NOT NULL,
    name             VARCHAR(80) NOT NULL,
    token_prefix     VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    token_hash       CHAR(64)    CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    scopes_json      TEXT        NOT NULL,
    created_at       DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    last_used_at     DATETIME(6) NULL,
    revoked_at       DATETIME(6) NULL,
    UNIQUE KEY uk_orca_relay_token_hash (token_hash),
    KEY idx_orca_relay_token_member (member_id, revoked_at, created_at),
    CONSTRAINT fk_orca_relay_token_member FOREIGN KEY (member_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
