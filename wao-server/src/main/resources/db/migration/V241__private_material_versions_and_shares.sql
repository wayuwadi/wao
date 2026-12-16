-- 个人原件不复用历史公开文件地址。版本只追加，移入回收站时单独停用关联分享。
CREATE TABLE material_file (
  id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  member_id VARCHAR(32) NOT NULL,
  revision BIGINT NOT NULL,
  trashed BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at DATETIME(6) NOT NULL,
  KEY ix_material_owner (member_id, trashed, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE material_version (
  file_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision BIGINT NOT NULL,
  name VARCHAR(255) NOT NULL,
  byte_size BIGINT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  object_key VARCHAR(255),
  content LONGBLOB,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY(file_id,revision),
  CONSTRAINT fk_material_version_file FOREIGN KEY(file_id) REFERENCES material_file(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE material_share (
  token CHAR(64) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  member_id VARCHAR(32) NOT NULL,
  title VARCHAR(120) NOT NULL,
  follow_latest BOOLEAN NOT NULL,
  created_at DATETIME(6) NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  revoked BOOLEAN NOT NULL DEFAULT FALSE,
  downloads BIGINT NOT NULL DEFAULT 0,
  KEY ix_material_shares(member_id,created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE material_share_entry (
  token CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  position_no INT NOT NULL,
  file_id VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision BIGINT NOT NULL,
  PRIMARY KEY(token,position_no),
  UNIQUE KEY uk_material_share_file(token,file_id),
  CONSTRAINT fk_material_bundle FOREIGN KEY(token) REFERENCES material_share(token),
  CONSTRAINT fk_material_snapshot FOREIGN KEY(file_id,revision) REFERENCES material_version(file_id,revision)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
