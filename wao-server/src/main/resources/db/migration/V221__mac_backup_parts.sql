ALTER TABLE mac_backup ADD COLUMN total_bytes BIGINT NULL;
CREATE TABLE mac_backup_piece (
 account_id VARCHAR(64) NOT NULL,
 member_id VARCHAR(64) NOT NULL,
 device CHAR(32) NOT NULL,
 digest CHAR(64) NOT NULL,
 part_no INT NOT NULL,
 ciphertext MEDIUMBLOB NOT NULL,
 created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(account_id,member_id,device,digest,part_no),
 INDEX mac_backup_piece_age(created_at)
);
