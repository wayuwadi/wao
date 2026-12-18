package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.text.Normalizer;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class WordbookService {
    public record Word(String id, String term, String meaning, long hits, boolean mastered,
            long revision, LocalDateTime firstSeen, LocalDateTime lastSeen) {}
    private static final RowMapper<Word> ROW = (r, i) -> new Word(r.getString("id"), r.getString("term"),
            r.getString("meaning"), r.getLong("hits"), r.getBoolean("mastered"), r.getLong("revision"),
            r.getTimestamp("first_seen").toLocalDateTime(), r.getTimestamp("last_seen").toLocalDateTime());
    private final JdbcTemplate db;

    public WordbookService(JdbcTemplate db) { this.db = db; }

    static byte[] key(String term) {
        String text = Normalizer.normalize(term, Normalizer.Form.NFKC).strip()
                .replaceAll("(?U)\\s+", " ").replace('’', '\'');
        if (!text.matches("[A-Z]{2,}")) text = text.toLowerCase(Locale.ROOT);
        byte[] raw = text.getBytes(StandardCharsets.UTF_8);
        if (raw.length <= 640) return raw;
        // 0xff cannot prefix an existing UTF-8 key. Short keys keep V232 semantics.
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(raw);
            byte[] compact = new byte[1 + digest.length];
            compact[0] = (byte) 0xff;
            System.arraycopy(digest, 0, compact, 1, digest.length);
            return compact;
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    public String savedMeaning(String owner, String term) {
        return db.queryForList("SELECT meaning FROM lookup_word WHERE account_id=? AND term_key=?",
                String.class, owner, key(term)).stream().findFirst().orElse(null);
    }

    public Word recorded(String owner, UUID requestId) {
        var ids = db.queryForList("SELECT word_id FROM lookup_receipt WHERE account_id=? AND request_id=?",
                String.class, owner, requestId.toString());
        if (ids.isEmpty()) return null;
        return db.query("SELECT * FROM lookup_word WHERE account_id=? AND id=?", ROW, owner, ids.get(0))
                .stream().findFirst().orElseThrow(() -> new BadRequestException("词条已移除，请重新查询"));
    }

    @Transactional
    public Word record(String owner, UUID requestId, String term, String meaning) {
        return record(owner, requestId, term, meaning, false);
    }

    @Transactional
    public Word record(String owner, UUID requestId, String term, String meaning, boolean overwriteMeaning) {
        String id = UUID.randomUUID().toString();
        try {
            db.update("INSERT INTO lookup_receipt(account_id,request_id,word_id) VALUES(?,?,?)",
                    owner, requestId.toString(), id);
        } catch (DuplicateKeyException alreadyRecorded) {
            return recorded(owner, requestId);
        }
        byte[] key = key(term);
        String sql = overwriteMeaning
                ? """
                  INSERT INTO lookup_word(id,account_id,term,term_key,meaning) VALUES(?,?,?,?,?)
                  ON DUPLICATE KEY UPDATE meaning=VALUES(meaning), last_seen=CURRENT_TIMESTAMP(3), revision=revision+1
                  """
                : """
                  INSERT INTO lookup_word(id,account_id,term,term_key,meaning) VALUES(?,?,?,?,?)
                  ON DUPLICATE KEY UPDATE hits=hits+1, last_seen=CURRENT_TIMESTAMP(3), revision=revision+1
                  """;
        db.update(sql, id, owner, term, key, meaning);
        Word word = db.queryForObject("SELECT * FROM lookup_word WHERE account_id=? AND term_key=?",
                ROW, owner, key);
        if (!id.equals(word.id())) {
            db.update("UPDATE lookup_receipt SET word_id=? WHERE account_id=? AND request_id=?",
                    word.id(), owner, requestId.toString());
        }
        return word;
    }

    public List<Word> list(String owner, String search, boolean frequent, Boolean mastered, int page) {
        if (page < 0 || page > 100000 || search.length() > 160) throw new BadRequestException("请检查搜索条件");
        String filter = mastered == null ? "" : mastered ? " AND mastered=TRUE" : " AND mastered=FALSE";
        String order = frequent ? "hits DESC, last_seen DESC" : "last_seen DESC";
        return db.query("SELECT * FROM lookup_word WHERE account_id=? AND "
                + "(LOCATE(LOWER(?),LOWER(term))>0 OR LOCATE(?,meaning)>0)" + filter
                + " ORDER BY " + order + ", id LIMIT 50 OFFSET ?", ROW, owner, search, search, page * 50);
    }

    public void change(String owner, UUID id, long revision, Boolean mastered) {
        int changed = mastered == null
                ? db.update("DELETE FROM lookup_word WHERE account_id=? AND id=? AND revision=?",
                        owner, id.toString(), revision)
                : db.update("UPDATE lookup_word SET mastered=?,revision=revision+1 WHERE account_id=? AND id=? AND revision=?",
                        mastered, owner, id.toString(), revision);
        if (changed == 0) throw new ConflictException("词条已变化，请刷新后重试");
    }
}
