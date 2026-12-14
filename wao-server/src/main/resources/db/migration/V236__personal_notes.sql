-- 历史共享字典没有创建人。只迁移本人使用过的标签，旧表保留，不再对成员开放。
CREATE TABLE member_note_tag (
    member_id VARCHAR(32) NOT NULL,
    name VARCHAR(32) COLLATE utf8mb4_bin NOT NULL,
    PRIMARY KEY (member_id, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO member_note_tag (member_id, name)
SELECT d.author_id, tag.name
FROM doc d
JOIN JSON_TABLE(d.tags_json, '$[*]' COLUMNS (name VARCHAR(32) PATH '$')) AS tag ON TRUE
WHERE d.kb_id = 'kb-notes' AND d.author_id <> '' AND tag.name <> '';

CREATE INDEX idx_doc_personal_notes ON doc (kb_id, author_id, deleted_at, archived_at);

-- 草稿、移除正文引用后的原稿和生成图也要保留归属。空成员只标记无从认领的旧草稿。
CREATE TABLE member_note_asset (
    asset_type VARCHAR(8) NOT NULL,
    asset_id VARCHAR(64) NOT NULL,
    member_id VARCHAR(64) NOT NULL,
    PRIMARY KEY (asset_type, asset_id, member_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO member_note_asset
SELECT r.asset_type, r.asset_id, s.member_id FROM note_source_asset_ref r
JOIN note_source_snapshot s ON s.id = r.snapshot_id
LEFT JOIN doc d ON d.id = s.doc_id
WHERE s.doc_id IS NULL OR (d.kb_id = 'kb-notes' AND d.author_id = s.member_id);

INSERT IGNORE INTO member_note_asset
SELECT 'images', i.id, COALESCE(a.member_id, r.member_id, '')
FROM image_blob i
LEFT JOIN note_ai_stage_attempt a ON a.id = SUBSTRING_INDEX(i.source, ' · ', -1) AND a.stage = 'thinking'
LEFT JOIN ai_assistant_run r ON r.id = SUBSTRING_INDEX(i.source, ' · ', -1)
WHERE i.source LIKE '小记%' OR i.source LIKE '文章总览图 · %';

INSERT IGNORE INTO member_note_asset
SELECT 'files', f.id, COALESCE(f.created_by, '') FROM file_blob f
JOIN private_note_asset p ON p.asset_type = 'files' AND p.asset_id = f.id;

-- 复用 V195 的一次拆分方式，避免按每个资源扫描所有小记。
INSERT IGNORE INTO member_note_asset
SELECT SUBSTRING_INDEX(refs.part, '/', 1), SUBSTRING_INDEX(SUBSTRING_INDEX(refs.part, '/', 2), '/', -1), d.author_id
FROM doc d
JOIN JSON_TABLE(
  CONCAT('[', REPLACE(JSON_QUOTE(CONCAT_WS('', d.content_markdown, d.content_json, d.blocks_json)), '/api/', '","'), ']'),
  '$[*]' COLUMNS(seq FOR ORDINALITY, part LONGTEXT PATH '$')
) AS refs ON refs.seq > 1
WHERE d.kb_id = 'kb-notes' AND refs.part REGEXP '^(images|files)/[A-Za-z0-9_-]{1,64}/';

INSERT IGNORE INTO private_note_asset SELECT asset_type, asset_id FROM member_note_asset;
