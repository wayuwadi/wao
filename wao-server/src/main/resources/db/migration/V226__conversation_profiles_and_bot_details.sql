ALTER TABLE im_room
  ADD description VARCHAR(256) NOT NULL DEFAULT '',
  ADD avatar_text VARCHAR(12) NOT NULL DEFAULT '',
  ADD avatar_color CHAR(7) NOT NULL DEFAULT '#4989ff',
  ADD avatar_outline BOOLEAN NOT NULL DEFAULT FALSE,
  ADD avatar_png MEDIUMBLOB NULL,
  ADD avatar_version BIGINT NOT NULL DEFAULT 0;

ALTER TABLE im_bot
  ADD description VARCHAR(256) NOT NULL DEFAULT '',
  ADD avatar_color CHAR(7) NOT NULL DEFAULT '#7957ed',
  ADD avatar_png MEDIUMBLOB NULL,
  ADD avatar_version BIGINT NOT NULL DEFAULT 0,
  ADD token_cipher VARBINARY(128) NULL,
  ADD token_nonce BINARY(12) NULL;
