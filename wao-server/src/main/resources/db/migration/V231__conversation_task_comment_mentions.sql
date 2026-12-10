ALTER TABLE im_message
    ADD COLUMN task_comment_task_id VARCHAR(64) NULL,
    ADD COLUMN task_comment_sub_id VARCHAR(64) NULL,
    ADD COLUMN task_comment_id VARCHAR(64) NULL;
