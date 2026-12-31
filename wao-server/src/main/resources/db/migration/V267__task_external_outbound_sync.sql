-- WAO 任务变更与评论摘要出站回写外部工作流（飞书多维表格等）配置与投递状态迁移。
-- 不修改 task 表结构，不改动既有历史映射行。

CREATE TABLE task_external_outbound_config (
    id                      VARCHAR(64)     PRIMARY KEY,
    project_id              VARCHAR(64)     NOT NULL,
    source_type             VARCHAR(32)     NOT NULL DEFAULT 'feishu_bitable',
    source_table_id         VARCHAR(128) /*!50000 COLLATE utf8mb4_bin */ NOT NULL DEFAULT '',
    enabled                 TINYINT(1)      NOT NULL DEFAULT 0,
    webhook_url_ciphertext  VARBINARY(4096) NOT NULL,
    webhook_url_nonce       VARBINARY(32)   NOT NULL,
    bearer_token_ciphertext VARBINARY(2048) NULL,
    bearer_token_nonce      VARBINARY(32)   NULL,
    timeout_ms              INT             NOT NULL DEFAULT 8000,
    max_retries             INT             NOT NULL DEFAULT 3,
    created_at              DATETIME(6)     NOT NULL,
    updated_at              DATETIME(6)     NOT NULL
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

CREATE UNIQUE INDEX ux_task_external_outbound_cfg_project
    ON task_external_outbound_config (project_id, source_type);

ALTER TABLE task_external_sync
    ADD COLUMN last_outbound_hash VARCHAR(64) NULL;
ALTER TABLE task_external_sync
    ADD COLUMN last_outbound_plain_desc_hash VARCHAR(64) NULL;
ALTER TABLE task_external_sync
    ADD COLUMN last_outbound_at DATETIME(6) NULL;
ALTER TABLE task_external_sync
    ADD COLUMN last_outbound_status VARCHAR(16) NULL;
ALTER TABLE task_external_sync
    ADD COLUMN last_outbound_http_status INT NULL;
ALTER TABLE task_external_sync
    ADD COLUMN last_outbound_error VARCHAR(512) NULL;
ALTER TABLE task_external_sync
    ADD COLUMN last_source_status VARCHAR(64) NULL;
