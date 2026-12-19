-- 性能优化 Batch 1：
-- 1) doc_asset_ref：文档/小记与图片/文件引用的反向索引，消除私有素材鉴权对 doc 正文 LONGTEXT 的全表扫描；
-- 2) doc_link：文档出链反向索引，替代 selectBacklinkSources 的全表 JSON_CONTAINS 扫描；
-- 3) 高频查询组合索引：internal_notification、ai_task_run、task。

CREATE TABLE doc_asset_ref (
    asset_type VARCHAR(8)  NOT NULL,
    asset_id   VARCHAR(64) NOT NULL,
    doc_id     VARCHAR(32) NOT NULL,
    PRIMARY KEY (asset_type, asset_id, doc_id),
    KEY idx_doc_asset_ref_doc (doc_id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 幂等回填历史文档/小记中的图片与文件引用（包含回收站内文档，以保持删除态鉴权与恢复语义一致）。
-- 复用 V195/V236 的单次 JSON_QUOTE + JSON_TABLE 拆分方式，避免按资源逐条扫描 doc。
INSERT IGNORE INTO doc_asset_ref (asset_type, asset_id, doc_id)
SELECT SUBSTRING_INDEX(refs.part, '/', 1),
       SUBSTRING_INDEX(SUBSTRING_INDEX(refs.part, '/', 2), '/', -1),
       d.id
FROM doc d
JOIN JSON_TABLE(
    CONCAT('[', REPLACE(JSON_QUOTE(CONCAT_WS('\n', d.content_markdown, d.content_json, d.blocks_json)), '/api/', '","'), ']'),
    '$[*]' COLUMNS(seq FOR ORDINALITY, part LONGTEXT PATH '$')
) AS refs ON refs.seq > 1
WHERE CONCAT_WS('\n', d.content_markdown, d.content_json, d.blocks_json) LIKE '%/api/%'
  AND refs.part REGEXP '^(images|files)/[A-Za-z0-9_-]{1,64}/';

-- 同步确保所有已引用素材均落入持久私有标记表，后续首次访问可直接命中主键。
INSERT IGNORE INTO private_note_asset (asset_type, asset_id)
SELECT DISTINCT asset_type, asset_id FROM doc_asset_ref;

CREATE TABLE doc_link (
    source_doc_id VARCHAR(32) NOT NULL,
    target_doc_id VARCHAR(32) NOT NULL,
    PRIMARY KEY (source_doc_id, target_doc_id),
    KEY idx_doc_link_target (target_doc_id)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 幂等回填历史文档间的出链关系（过滤非数组、非 doc 类型、空值、超长及自引用）。
INSERT IGNORE INTO doc_link (source_doc_id, target_doc_id)
SELECT d.id, links.target_id
FROM doc d
JOIN JSON_TABLE(
    CASE WHEN d.links_json IS NOT NULL AND JSON_TYPE(d.links_json) = 'ARRAY'
         THEN d.links_json ELSE JSON_ARRAY() END,
    '$[*]' COLUMNS(
        link_type VARCHAR(32) PATH '$.type' NULL ON ERROR NULL ON EMPTY,
        target_id VARCHAR(64) PATH '$.id' NULL ON ERROR NULL ON EMPTY
    )
) AS links ON TRUE
WHERE d.links_json IS NOT NULL
  AND JSON_TYPE(d.links_json) = 'ARRAY'
  AND JSON_LENGTH(d.links_json) > 0
  AND links.link_type = 'doc'
  AND links.target_id IS NOT NULL
  AND links.target_id <> ''
  AND CHAR_LENGTH(links.target_id) <= 32
  AND links.target_id <> d.id;

-- 高频查询组合索引与排序索引。
CREATE INDEX idx_internal_notification_member_created ON internal_notification (member_id, created_at);
CREATE INDEX idx_ai_run_requested_finished ON ai_task_run (requested_by, finished_at);
CREATE INDEX idx_task_project_owner ON task (project_id, owner_id);
CREATE INDEX idx_task_updated_at ON task (updated_at);
