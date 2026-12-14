-- 一份注册只属于一个登录会话。注销和过期清理随 Spring Session 级联删除。
CREATE TABLE im_iphone_push (
    session_pk CHAR(36) PRIMARY KEY,
    token_hash CHAR(64) NOT NULL UNIQUE,
    ciphertext VARBINARY(544) NOT NULL,
    nonce BINARY(12) NOT NULL,
    binding CHAR(32) NOT NULL,
    topic VARCHAR(255) NOT NULL,
    environment VARCHAR(16) NOT NULL,
    CONSTRAINT fk_iphone_push_session FOREIGN KEY (session_pk)
        REFERENCES SPRING_SESSION (PRIMARY_ID) ON DELETE CASCADE
) ENGINE=InnoDB;
