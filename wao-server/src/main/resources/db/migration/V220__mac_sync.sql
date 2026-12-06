CREATE TABLE mac_sync_receipt (
 account_id VARCHAR(64) NOT NULL,
 member_id VARCHAR(64) NOT NULL,
 device CHAR(32) NOT NULL,
 operation CHAR(32) NOT NULL,
 fingerprint CHAR(64) NOT NULL,
 receipt TEXT,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(account_id,member_id,device,operation)
);
CREATE TABLE mac_backup (
 account_id VARCHAR(64) NOT NULL,
 member_id VARCHAR(64) NOT NULL,
 device CHAR(32) NOT NULL,
 digest CHAR(64) NOT NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 ciphertext LONGBLOB NOT NULL,
 PRIMARY KEY(account_id,member_id,digest)
);
