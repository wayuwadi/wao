-- Natural language task create/update job index; prompt inputs are not permanently stored here.
CREATE TABLE task_nl_job (
    id VARCHAR(36) NOT NULL,
    member_id VARCHAR(64) NOT NULL,
    mode VARCHAR(16) NOT NULL,
    task_id VARCHAR(64) NULL,
    sub_id VARCHAR(64) NULL,
    default_project_id VARCHAR(64) NOT NULL DEFAULT '',
    ai_capability_id VARCHAR(64) NOT NULL,
    ai_run_id VARCHAR(32) NOT NULL,
    request_hash VARCHAR(64) NOT NULL,
    reference_date VARCHAR(10) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (id),
    KEY idx_task_nl_job_member (member_id, created_at)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;
