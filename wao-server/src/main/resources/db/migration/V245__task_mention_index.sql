-- 性能优化 Batch 4 (H2)：
-- 1) task_mention：任务及子任务评论 @提及物化索引表，消除通知中心轮询时对全库 task.detail_json 的 JSON_TABLE + REGEXP 扫描；
-- 2) 幂等回填历史任务评论与子任务评论中的 @提及记录；
-- 3) 为共享聊天室提及过滤补充组合索引，避免通知中心扫描已删除或非 WAO 消息。

CREATE TABLE task_mention (
    mentioned_member_id VARCHAR(32)  NOT NULL,
    event_id            VARCHAR(160) NOT NULL,
    task_id             VARCHAR(32)  NOT NULL,
    sub_id              VARCHAR(64)  NOT NULL DEFAULT '',
    comment_ordinal     INT          NOT NULL,
    author_member_id    VARCHAR(32)  NULL,
    comment_text        TEXT         NOT NULL,
    occurred_at         DATETIME     NULL,
    PRIMARY KEY (mentioned_member_id, event_id),
    KEY idx_task_mention_member_time (mentioned_member_id, occurred_at, event_id),
    KEY idx_task_mention_task (task_id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 幂等回填历史任务评论中的 @提及（跳过评论者自身与非法 JSON）。
INSERT IGNORE INTO task_mention (
    mentioned_member_id, event_id, task_id, sub_id, comment_ordinal,
    author_member_id, comment_text, occurred_at
)
SELECT recipient.id,
       CONCAT('mention-comment:', t.id, ':', comment.ordinality),
       t.id,
       '',
       comment.ordinality,
       comment.who,
       comment.text,
       CASE WHEN comment.time REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}'
            THEN STR_TO_DATE(LEFT(REPLACE(comment.time, 'T', ' '), 19), '%Y-%m-%d %H:%i:%s')
            ELSE NULL END
  FROM task t
  JOIN member recipient ON recipient.name IS NOT NULL AND recipient.name <> ''
  JOIN JSON_TABLE(
       CASE WHEN t.detail_json IS NOT NULL
                 AND JSON_TYPE(JSON_EXTRACT(t.detail_json, '$.comments')) = 'ARRAY'
            THEN t.detail_json ELSE JSON_OBJECT('comments', JSON_ARRAY()) END,
       '$.comments[*]' COLUMNS (
           ordinality FOR ORDINALITY,
           who VARCHAR(64) PATH '$.who' NULL ON ERROR NULL ON EMPTY,
           text TEXT PATH '$.text' NULL ON ERROR NULL ON EMPTY,
           time VARCHAR(64) PATH '$.time' NULL ON ERROR NULL ON EMPTY
       )
  ) AS comment
 WHERE t.detail_json IS NOT NULL
   AND comment.text IS NOT NULL
   AND comment.who IS NOT NULL
   AND comment.who <> recipient.id
   AND LOCATE(CONCAT('@', recipient.name), comment.text) > 0
   AND SUBSTRING(
       comment.text,
       LOCATE(CONCAT('@', recipient.name), comment.text) + CHAR_LENGTH(recipient.name) + 1
   ) REGEXP '^([[:space:][:punct:]]|$)';

-- 幂等回填历史子任务评论中的 @提及。
INSERT IGNORE INTO task_mention (
    mentioned_member_id, event_id, task_id, sub_id, comment_ordinal,
    author_member_id, comment_text, occurred_at
)
SELECT recipient.id,
       CONCAT('mention-sub-comment:', t.id, ':', comment.sub_id, ':', comment.ordinality),
       t.id,
       comment.sub_id,
       comment.ordinality,
       comment.who,
       comment.text,
       CASE WHEN comment.time REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}'
            THEN STR_TO_DATE(LEFT(REPLACE(comment.time, 'T', ' '), 19), '%Y-%m-%d %H:%i:%s')
            ELSE NULL END
  FROM task t
  JOIN member recipient ON recipient.name IS NOT NULL AND recipient.name <> ''
  JOIN JSON_TABLE(
       CASE WHEN t.detail_json IS NOT NULL
                 AND JSON_TYPE(JSON_EXTRACT(t.detail_json, '$.subs')) = 'ARRAY'
            THEN t.detail_json ELSE JSON_OBJECT('subs', JSON_ARRAY()) END,
       '$.subs[*]' COLUMNS (
           sub_id VARCHAR(64) PATH '$.id' NULL ON ERROR NULL ON EMPTY,
           NESTED PATH '$.comments[*]' COLUMNS (
               ordinality FOR ORDINALITY,
               who VARCHAR(64) PATH '$.who' NULL ON ERROR NULL ON EMPTY,
               text TEXT PATH '$.text' NULL ON ERROR NULL ON EMPTY,
               time VARCHAR(64) PATH '$.time' NULL ON ERROR NULL ON EMPTY
           )
       )
  ) AS comment
 WHERE t.detail_json IS NOT NULL
   AND comment.sub_id IS NOT NULL AND comment.sub_id <> ''
   AND comment.text IS NOT NULL
   AND comment.who IS NOT NULL
   AND comment.who <> recipient.id
   AND LOCATE(CONCAT('@', recipient.name), comment.text) > 0
   AND SUBSTRING(
       comment.text,
       LOCATE(CONCAT('@', recipient.name), comment.text) + CHAR_LENGTH(recipient.name) + 1
   ) REGEXP '^([[:space:][:punct:]]|$)';

-- 通知中心共享聊天提及查询组合索引。
CREATE INDEX idx_shared_chat_source_deleted_created ON shared_chat_message (source, deleted, created_at);
