CREATE TABLE lookup_word (
    id CHAR(36) PRIMARY KEY,
    account_id VARCHAR(64) NOT NULL,
    term VARCHAR(160) NOT NULL,
    term_key VARBINARY(640) NOT NULL,
    meaning VARCHAR(1200) NOT NULL,
    hits BIGINT NOT NULL DEFAULT 1,
    mastered BOOLEAN NOT NULL DEFAULT FALSE,
    revision BIGINT NOT NULL DEFAULT 1,
    first_seen TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    last_seen TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE KEY uk_lookup_owner_term (account_id,term_key),
    KEY idx_lookup_recent (account_id,last_seen,id),
    KEY idx_lookup_hits (account_id,hits,id)
);
-- Independent of the word's lifetime. A delayed retry must not recreate a deleted entry.
CREATE TABLE lookup_receipt (
    account_id VARCHAR(64) NOT NULL,
    request_id CHAR(36) NOT NULL,
    word_id CHAR(36) NOT NULL,
    PRIMARY KEY (account_id,request_id)
);
