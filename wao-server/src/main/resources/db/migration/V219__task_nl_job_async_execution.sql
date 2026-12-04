-- Async auto-apply execution tracking for natural language task jobs.
ALTER TABLE task_nl_job
    ADD COLUMN instruction_preview VARCHAR(240) NOT NULL DEFAULT '',
    ADD COLUMN base_edit_version VARCHAR(64) NULL,
    ADD COLUMN execution_status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
    ADD COLUMN summary VARCHAR(255) NULL,
    ADD COLUMN result_json LONGTEXT NULL,
    ADD COLUMN error_message VARCHAR(500) NULL,
    ADD COLUMN finished_at DATETIME(6) NULL,
    ADD KEY idx_task_nl_job_run (ai_run_id);
