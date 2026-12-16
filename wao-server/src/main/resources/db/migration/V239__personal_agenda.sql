-- 上海本地时间。每个系列持有所有分段及例外，单版本覆盖一次拆分和撤销。
CREATE TABLE agenda_series (
  member_id VARCHAR(64) NOT NULL,
  id VARCHAR(64) NOT NULL,
  revision BIGINT NOT NULL,
  change_id VARCHAR(64) NOT NULL,
  state_json MEDIUMTEXT NOT NULL,
  previous_json MEDIUMTEXT,
  has_reminder BOOLEAN NOT NULL,
  PRIMARY KEY (member_id, id),
  INDEX idx_agenda_reminder (has_reminder)
);

CREATE TABLE agenda_delivery (
  member_id VARCHAR(64) NOT NULL,
  series_id VARCHAR(64) NOT NULL,
  starts_at DATETIME NOT NULL,
  PRIMARY KEY (member_id, series_id, starts_at)
);

CREATE TABLE agenda_feed (
  member_id VARCHAR(64) NOT NULL,
  provider VARCHAR(24) NOT NULL,
  revision VARCHAR(64) NOT NULL,
  ciphertext MEDIUMBLOB NOT NULL,
  nonce VARBINARY(16) NOT NULL,
  PRIMARY KEY (member_id, provider)
);
