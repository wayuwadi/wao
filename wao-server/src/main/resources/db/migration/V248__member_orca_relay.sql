-- 属主个人 Orca 执行节点与远程派发接力队列（严格按 member_id 隔离，绝不跨成员投递或读取）。
-- 1. 节点表统一承载设备在线心跳、脱敏 Bot 列表与预留的 V2 Needs you 脱敏快照，避免重复建表与双倍轮询。
CREATE TABLE member_orca_agent_node (
    member_id               VARCHAR(32)  NOT NULL,
    device_id               VARCHAR(64)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    device_label            VARCHAR(80)  NOT NULL,
    platform                VARCHAR(24)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'macos',
    app_version             VARCHAR(40)  NOT NULL DEFAULT '',
    orca_installed          TINYINT(1)   NOT NULL DEFAULT 0,
    orca_running            TINYINT(1)   NOT NULL DEFAULT 0,
    bots_json               JSON         NOT NULL,
    needs_you_snapshot_json MEDIUMTEXT   NULL,
    snapshot_hash           CHAR(64)     CHARACTER SET ascii COLLATE ascii_bin NULL,
    last_seen_at            DATETIME(6)  NOT NULL,
    updated_at              DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    PRIMARY KEY (member_id, device_id),
    KEY idx_orca_node_member_seen (member_id, last_seen_at),
    CONSTRAINT fk_orca_node_member FOREIGN KEY (member_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 2. 远程派发接力队列：client_request_id 防弱网重复提交；lease_token 与 max_attempts=1 防崩溃后盲目重放扣费。
CREATE TABLE member_orca_dispatch (
    id                        CHAR(32)     CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
    member_id                 VARCHAR(32)  NOT NULL,
    client_request_id         VARCHAR(64)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    target_node_id            VARCHAR(64)  CHARACTER SET ascii COLLATE ascii_bin NULL,
    claimed_node_id           VARCHAR(64)  CHARACTER SET ascii COLLATE ascii_bin NULL,
    bot_id                    VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    bot_name                  VARCHAR(120) NOT NULL,
    mode                      VARCHAR(16)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'home',
    room_id                   CHAR(32)     CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    seqs_json                 TEXT         NOT NULL,
    include_quotes            TINYINT(1)   NOT NULL DEFAULT 1,
    selected_attachments_json TEXT         NULL,
    instruction               TEXT         NULL,
    status                    VARCHAR(16)  CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'queued',
    lease_token               CHAR(32)     CHARACTER SET ascii COLLATE ascii_bin NULL,
    lease_until               DATETIME(6)  NULL,
    attempts                  INT          NOT NULL DEFAULT 0,
    max_attempts              INT          NOT NULL DEFAULT 1,
    error_code                VARCHAR(32)  CHARACTER SET ascii COLLATE ascii_bin NULL,
    error_message             VARCHAR(240) NULL,
    expires_at                DATETIME(6)  NOT NULL,
    created_at                DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    updated_at                DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
    finished_at               DATETIME(6)  NULL,
    UNIQUE KEY uk_orca_dispatch_req (member_id, client_request_id),
    KEY idx_orca_dispatch_claim (member_id, status, expires_at, created_at),
    KEY idx_orca_dispatch_room (member_id, room_id, created_at),
    CONSTRAINT fk_orca_dispatch_member FOREIGN KEY (member_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
