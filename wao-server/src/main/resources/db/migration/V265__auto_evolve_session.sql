-- WAO「自进化（Auto-Evolve）」会话持久化表（严格按 owner_member_id 私密隔离，单活防重入；兼容 MySQL 8/9 与 H2 MODE=MySQL）。
CREATE TABLE auto_evolve_session (
    id                 VARCHAR(36)  PRIMARY KEY,
    owner_member_id    VARCHAR(64)  NOT NULL,
    status             VARCHAR(24)  NOT NULL,
    scope              VARCHAR(64)  NOT NULL,
    focus_prompt       VARCHAR(500) NULL,
    auto_decide        BOOLEAN      NOT NULL DEFAULT TRUE,
    stop_at            TIMESTAMP    NOT NULL,
    max_rounds         INT          NOT NULL,
    current_round      INT          NOT NULL DEFAULT 0,
    min_quota_pct      INT          NOT NULL DEFAULT 15,
    dispatch_id        VARCHAR(64)  NULL,
    stop_reason        VARCHAR(64)  NULL,
    delivered_prs_json TEXT         NOT NULL,
    events_json        MEDIUMTEXT   NOT NULL,
    summary_markdown   MEDIUMTEXT   NULL,
    started_at         TIMESTAMP    NOT NULL,
    ended_at           TIMESTAMP    NULL,
    updated_at         TIMESTAMP    NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE INDEX idx_auto_evolve_owner_updated ON auto_evolve_session (owner_member_id, updated_at DESC);
