-- 聊天话题（Topic）与 Orca 双向连接器数据结构（兼容 MySQL 9 与 H2 MODE=MySQL）。
-- 1. 扩展 im_room 增加会话类型标识，保留既有 direct_key 语义且不影响双人私聊日归档。
ALTER TABLE im_room
    ADD COLUMN room_kind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'group';

UPDATE im_room SET room_kind = 'direct' WHERE direct_key IS NOT NULL;

CREATE INDEX idx_im_room_kind ON im_room (room_kind, dissolved, updated_at);

-- 2. 话题扩展元数据（与 room_kind='topic' 的 im_room 1:1 关联）。
CREATE TABLE im_topic_meta (
    room_id               CHAR(32)     CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    parent_room_id        CHAR(32)     CHARACTER SET ascii COLLATE ascii_bin NULL,
    parent_room_title     VARCHAR(80)  NOT NULL DEFAULT '',
    source_seqs_json      TEXT         NULL,
    status                VARCHAR(16)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'open',
    visibility            VARCHAR(16)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'private',
    created_by            VARCHAR(32)  NOT NULL,
    orca_owner_member_id  VARCHAR(32)  NULL,
    orca_bot_id           VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL,
    orca_bot_name         VARCHAR(80)  NULL,
    orca_node_id          VARCHAR(64)  CHARACTER SET ascii COLLATE ascii_bin NULL,
    orca_chat_id          VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL,
    orca_auto_dispatch    TINYINT(1)   NOT NULL DEFAULT 1,
    orca_trigger_policy   VARCHAR(24)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'owner_only',
    last_dispatched_seq   BIGINT       NOT NULL DEFAULT 0,
    created_at            DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at            DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    resolved_at           DATETIME(6)  NULL,
    KEY idx_im_topic_parent (parent_room_id),
    KEY idx_im_topic_orca_owner (orca_owner_member_id, status, updated_at),
    CONSTRAINT fk_im_topic_room FOREIGN KEY (room_id) REFERENCES im_room(id),
    CONSTRAINT fk_im_topic_parent FOREIGN KEY (parent_room_id) REFERENCES im_room(id) ON DELETE SET NULL,
    CONSTRAINT fk_im_topic_creator FOREIGN KEY (created_by) REFERENCES member(id),
    CONSTRAINT fk_im_topic_orca_owner FOREIGN KEY (orca_owner_member_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 3. 扩展 V248 属主远程派发接力队列，支持双向话题轮次与持久化 Orca Chat 续投。
ALTER TABLE member_orca_dispatch
    ADD COLUMN dispatch_kind VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'handoff',
    ADD COLUMN target_chat_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL,
    ADD COLUMN result_chat_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL;

-- 4. 独立 Orca 连接器 Bearer 令牌（与工作区 MCP 令牌严格隔离，仅限属主已绑定话题访问）。
CREATE TABLE orca_connector_token (
    id               CHAR(32)    CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    member_id        VARCHAR(32) NOT NULL,
    name             VARCHAR(80) NOT NULL,
    token_prefix     VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    token_hash       CHAR(64)    CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    scopes_json      TEXT        NOT NULL,
    created_at       DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    last_used_at     DATETIME(6) NULL,
    last_verified_at DATETIME(6) NULL,
    revoked_at       DATETIME(6) NULL,
    UNIQUE KEY uk_orca_conn_token_hash (token_hash),
    KEY idx_orca_conn_token_member (member_id, revoked_at, created_at),
    CONSTRAINT fk_orca_conn_token_member FOREIGN KEY (member_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 5. 可选 Orca Cloud Webhook 兜底通道配置（URL 使用 VaultCryptoService AES-GCM 加密存储）。
CREATE TABLE orca_connector_webhook (
    id                CHAR(32)       CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    member_id         VARCHAR(32)    NOT NULL,
    bot_id            VARCHAR(128)   CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    bot_name          VARCHAR(80)    NOT NULL,
    url_cipher        VARBINARY(2048) NOT NULL,
    url_nonce         BINARY(12)     NOT NULL,
    url_hint          VARCHAR(32)    NOT NULL DEFAULT '',
    enabled           TINYINT(1)     NOT NULL DEFAULT 1,
    last_delivered_at DATETIME(6)    NULL,
    last_error        VARCHAR(240)   NULL,
    created_at        DATETIME(6)    NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at        DATETIME(6)    NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    UNIQUE KEY uk_orca_conn_webhook_bot (member_id, bot_id),
    CONSTRAINT fk_orca_conn_webhook_member FOREIGN KEY (member_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
