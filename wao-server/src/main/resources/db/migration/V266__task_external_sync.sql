-- 飞书多维表格等外部系统到 WAO 任务的独立入站幂等映射表（不修改 task 表结构）。
CREATE TABLE task_external_sync (
    id                     VARCHAR(64)  PRIMARY KEY,
    task_id                VARCHAR(64)  NOT NULL,
    project_id             VARCHAR(64)  NOT NULL,
    source_type            VARCHAR(32)  NOT NULL DEFAULT 'feishu_bitable',
    source_table_id        VARCHAR(128) /*!50000 COLLATE utf8mb4_bin */ NOT NULL DEFAULT '',
    record_id              VARCHAR(128) /*!50000 COLLATE utf8mb4_bin */ NULL,
    ticket_no              VARCHAR(128) NULL,
    last_source_updated_at BIGINT       NULL,
    last_payload_hash      VARCHAR(64)  NULL,
    created_at             DATETIME(6)  NOT NULL,
    updated_at             DATETIME(6)  NOT NULL
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

CREATE UNIQUE INDEX ux_task_external_sync_record
    ON task_external_sync (project_id, source_type, source_table_id, record_id);
CREATE UNIQUE INDEX ux_task_external_sync_ticket
    ON task_external_sync (project_id, source_type, ticket_no);
CREATE INDEX ix_task_external_sync_task
    ON task_external_sync (task_id);

-- 安全条件式预绑定 5 条既有任务（仅当目标项目与 work_item_number 展示编号同时存在时写入；不改动 task 表任何字段）。
-- work_item_number.sequence_id 从 1 开始，API 展示编号为 sequence_id - 1（如 #572 对应 sequence_id = 573）。
INSERT INTO task_external_sync (
    id,
    task_id,
    project_id,
    source_type,
    source_table_id,
    record_id,
    ticket_no,
    last_source_updated_at,
    last_payload_hash,
    created_at,
    updated_at
)
SELECT
    seed.sync_id,
    t.id,
    t.project_id,
    'feishu_bitable',
    'tblHWw1UdP4oFKiE',
    NULL,
    seed.ticket_no,
    NULL,
    NULL,
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM task t
JOIN work_item_number w
  ON w.item_key = CONCAT(t.id, '/') /*!50000 COLLATE utf8mb4_bin */
JOIN (
    SELECT 572 AS display_no, 'Amer2026123031' AS ticket_no, 'sync-prebind-amer2026123031' AS sync_id
    UNION ALL
    SELECT 578 AS display_no, 'Amer2026123032' AS ticket_no, 'sync-prebind-amer2026123032' AS sync_id
    UNION ALL
    SELECT 433 AS display_no, 'Amer2026123033' AS ticket_no, 'sync-prebind-amer2026123033' AS sync_id
    UNION ALL
    SELECT 431 AS display_no, 'Amer2026123034' AS ticket_no, 'sync-prebind-amer2026123034' AS sync_id
    UNION ALL
    SELECT 463 AS display_no, 'Amer2026123035' AS ticket_no, 'sync-prebind-amer2026123035' AS sync_id
) seed
  ON w.sequence_id = seed.display_no + 1
WHERE t.project_id = 'p1797476396032'
  AND NOT EXISTS (
      SELECT 1
      FROM task_external_sync existing
      WHERE existing.project_id = t.project_id
        AND existing.source_type = 'feishu_bitable'
        AND existing.ticket_no = seed.ticket_no
  )
  AND NOT EXISTS (
      SELECT 1
      FROM task_external_sync existing_task
      WHERE existing_task.task_id = t.id
  );
