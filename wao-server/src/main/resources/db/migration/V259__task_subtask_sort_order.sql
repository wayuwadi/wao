-- 同父级子任务持久化排序序号；历史记录与顶层任务默认 NULL，重排后写入 0, 1, 2...。
ALTER TABLE task
    ADD COLUMN sort_order INT NULL;

CREATE INDEX idx_task_parent_sort ON task (parent_task_id, sort_order);
