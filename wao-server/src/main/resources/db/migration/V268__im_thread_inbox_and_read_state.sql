-- WAO 分支回复 chat-branch-v2：分支收件箱快照与成员级独立已读/完成/归档状态（兼容 MySQL 9 与 H2 MODE=MySQL）。

CREATE TABLE im_thread_state (
    room_id         CHAR(32)     CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    root_seq        BIGINT       NOT NULL,
    title           VARCHAR(80)  NULL,
    last_seq        BIGINT       NOT NULL DEFAULT 0,
    reply_count     INT          NOT NULL DEFAULT 0,
    last_sender_id  VARCHAR(64)  NULL,
    last_preview    VARCHAR(160) NOT NULL DEFAULT '',
    updated_at      DATETIME(6)  NOT NULL,
    PRIMARY KEY (room_id, root_seq),
    KEY idx_im_thread_state_updated (room_id, updated_at),
    CONSTRAINT fk_im_thread_state_root FOREIGN KEY (room_id, root_seq) REFERENCES im_message(room_id, seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE im_thread_participant (
    room_id         CHAR(32)    CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    root_seq        BIGINT      NOT NULL,
    member_id       VARCHAR(32) NOT NULL,
    read_seq        BIGINT      NOT NULL DEFAULT 0,
    completed_seq   BIGINT      NULL,
    archived        BOOLEAN     NOT NULL DEFAULT FALSE,
    pinned          BOOLEAN     NOT NULL DEFAULT FALSE,
    muted           BOOLEAN     NOT NULL DEFAULT FALSE,
    flagged         BOOLEAN     NOT NULL DEFAULT FALSE,
    manual_unread   BOOLEAN     NOT NULL DEFAULT FALSE,
    updated_at      DATETIME(6) NOT NULL,
    PRIMARY KEY (room_id, root_seq, member_id),
    KEY idx_im_thread_part_member (member_id, archived, pinned, updated_at),
    CONSTRAINT fk_im_thread_part_member FOREIGN KEY (member_id) REFERENCES member(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 幂等回填存量活跃分支的快照（仅统计非删除且非撤回的分支回复）
INSERT INTO im_thread_state (
    room_id, root_seq, title, last_seq, reply_count, last_sender_id, last_preview, updated_at
)
SELECT agg.room_id,
       agg.root_seq,
       NULL,
       agg.last_seq,
       agg.reply_count,
       COALESCE(lm.sender_id, CASE WHEN lm.bot_id IS NOT NULL THEN CONCAT('bot:', lm.bot_id) ELSE NULL END),
       CASE
           WHEN lm.media_type LIKE 'image/%' THEN COALESCE(NULLIF(LEFT(lm.body, 160), ''), '[图片]')
           WHEN lm.file_name IS NOT NULL THEN COALESCE(NULLIF(LEFT(lm.body, 160), ''), LEFT(lm.file_name, 160))
           ELSE LEFT(COALESCE(lm.body, ''), 160)
       END,
       lm.created_at
FROM (
    SELECT m.room_id,
           m.thread_root_seq AS root_seq,
           MAX(m.seq) AS last_seq,
           COUNT(*) AS reply_count
    FROM im_message m
    JOIN im_message root ON root.room_id = m.room_id AND root.seq = m.thread_root_seq
    WHERE m.thread_root_seq IS NOT NULL
      AND NOT m.deleted
      AND NOT m.recalled
      AND NOT root.deleted
    GROUP BY m.room_id, m.thread_root_seq
) agg
JOIN im_message lm ON lm.room_id = agg.room_id AND lm.seq = agg.last_seq
WHERE NOT EXISTS (
    SELECT 1 FROM im_thread_state existing
    WHERE existing.room_id = agg.room_id AND existing.root_seq = agg.root_seq
);

-- 存量历史分支默认已读水位线回填：现有可见成员初始化 read_seq = thread.last_seq，
-- 确保上线瞬间不炸出历史未读红点，且上线后新发分支回复立即准确产生未读。
INSERT INTO im_thread_participant (
    room_id, root_seq, member_id, read_seq, completed_seq, archived, pinned, muted, flagged, manual_unread, updated_at
)
SELECT s.room_id,
       s.root_seq,
       p.member_id,
       s.last_seq,
       NULL,
       FALSE,
       FALSE,
       FALSE,
       FALSE,
       FALSE,
       s.updated_at
FROM im_thread_state s
JOIN im_participant p ON p.room_id = s.room_id AND p.joined_seq < s.root_seq
WHERE NOT EXISTS (
    SELECT 1 FROM im_thread_participant existing
    WHERE existing.room_id = s.room_id
      AND existing.root_seq = s.root_seq
      AND existing.member_id = p.member_id
);
