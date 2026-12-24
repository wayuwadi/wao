-- WAO 群聊原生接入 Orca 数字分身（复用既有 im_bot、im_message 与 member_orca_dispatch；兼容 MySQL 9、PostgreSQL 与 H2 MODE=MySQL）。

-- 1. 扩展 im_bot：区分 webhook 与 orca_twin，强绑定属主成员、目标 Orca Bot、首选节点与唤醒白名单。
ALTER TABLE im_bot ADD COLUMN bot_kind VARCHAR(16) NOT NULL DEFAULT 'webhook';
ALTER TABLE im_bot ADD COLUMN owner_member_id VARCHAR(32) NULL;
ALTER TABLE im_bot ADD COLUMN orca_bot_id VARCHAR(128) NULL;
ALTER TABLE im_bot ADD COLUMN preferred_node_id VARCHAR(64) NULL;
ALTER TABLE im_bot ADD COLUMN invoke_policy VARCHAR(24) NOT NULL DEFAULT 'owner_only';
ALTER TABLE im_bot ADD COLUMN allowed_member_ids_json TEXT NULL;
ALTER TABLE im_bot ADD COLUMN paused BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX idx_im_bot_room_kind ON im_bot (room_id, bot_kind);
CREATE INDEX idx_im_bot_owner ON im_bot (owner_member_id);

-- 2. 扩展 member_orca_dispatch：承载 group_mention 群聊数字分身派发与单一原地演化状态气泡元数据。
ALTER TABLE member_orca_dispatch ADD COLUMN group_bot_id CHAR(32) NULL;
ALTER TABLE member_orca_dispatch ADD COLUMN requester_member_id VARCHAR(32) NULL;
ALTER TABLE member_orca_dispatch ADD COLUMN status_message_seq BIGINT NULL;
ALTER TABLE member_orca_dispatch ADD COLUMN reply_card_meta_json TEXT NULL;

CREATE INDEX idx_orca_dispatch_room_status_seq ON member_orca_dispatch (room_id, status_message_seq);
CREATE INDEX idx_orca_dispatch_kind_status_exp ON member_orca_dispatch (dispatch_kind, status, expires_at);

-- 3. 扩展 im_message：承载数字分身状态气泡、折叠成果卡及未授权轻提示等可选结构化元数据。
ALTER TABLE im_message ADD COLUMN meta_json TEXT NULL;
