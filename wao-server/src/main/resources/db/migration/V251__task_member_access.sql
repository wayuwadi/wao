-- 聊天会话创建的待办共享成员权限：仅对来源会话的参与成员开放查看与协作，保持普通个人待办与非会话第三人的严格隔离。
CREATE TABLE task_member_access (
    task_id    VARCHAR(32) NOT NULL,
    member_id  VARCHAR(32) NOT NULL,
    granted_by VARCHAR(32) NOT NULL,
    created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (task_id, member_id),
    KEY idx_task_member_access_member (member_id, task_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
