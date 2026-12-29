-- 个人私密 AI 录音纪要与轻量文件夹分类（按 owner_member_id 强隔离，兼容 MySQL 8/9 与 H2 MODE=MySQL）。
CREATE TABLE voice_recording_folder (
    id VARCHAR(64) PRIMARY KEY,
    owner_member_id VARCHAR(32) NOT NULL,
    name VARCHAR(80) NOT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    KEY idx_voice_rec_folder_owner_sort (owner_member_id, sort_order),
    CONSTRAINT fk_voice_rec_folder_owner FOREIGN KEY (owner_member_id) REFERENCES member(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE voice_recording (
    id VARCHAR(64) PRIMARY KEY,
    owner_member_id VARCHAR(32) NOT NULL,
    folder_id VARCHAR(64) NULL DEFAULT NULL,
    source VARCHAR(32) NOT NULL DEFAULT 'wetype_mac',
    external_voice_id VARCHAR(128) NOT NULL,
    external_version INT NOT NULL DEFAULT 1,
    title VARCHAR(255) NOT NULL,
    recorded_at BIGINT NOT NULL,
    duration_ms BIGINT NOT NULL DEFAULT 0,
    transcript_text MEDIUMTEXT NOT NULL,
    raw_html MEDIUMTEXT NULL,
    share_token VARCHAR(255) NULL DEFAULT NULL,
    editable_markdown MEDIUMTEXT NULL,
    user_edited BOOLEAN NOT NULL DEFAULT FALSE,
    wao_analysis_json MEDIUMTEXT NULL,
    wao_template_id VARCHAR(64) NULL DEFAULT NULL,
    archived_doc_id VARCHAR(32) NULL DEFAULT NULL,
    created_at DATETIME(6) NOT NULL,
    updated_at DATETIME(6) NOT NULL,
    UNIQUE KEY uk_voice_recording_owner_source_ext (owner_member_id, source, external_voice_id),
    KEY idx_voice_recording_owner_recorded (owner_member_id, recorded_at),
    KEY idx_voice_recording_owner_folder (owner_member_id, folder_id),
    CONSTRAINT fk_voice_recording_owner FOREIGN KEY (owner_member_id) REFERENCES member(id) ON DELETE CASCADE,
    CONSTRAINT fk_voice_recording_folder FOREIGN KEY (folder_id) REFERENCES voice_recording_folder(id) ON DELETE SET NULL,
    CONSTRAINT fk_voice_recording_archived_doc FOREIGN KEY (archived_doc_id) REFERENCES doc(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
