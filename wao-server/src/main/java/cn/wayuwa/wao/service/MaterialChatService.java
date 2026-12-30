package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.NotFoundException;
import java.time.LocalDateTime;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class MaterialChatService {
    private final JdbcTemplate db;
    public MaterialChatService(JdbcTemplate db) { this.db = db; }

    public record Item(String room, long seq, int idx, String name, String contentType, String author,
                       String title, LocalDateTime createdAt) {}

    // Keep the same membership, joined sequence and recall boundary as ConversationMapper.attachment.
    private static final String VISIBLE = """
        JOIN im_participant p ON p.member_id=c.member_id AND p.room_id=c.room_id
        JOIN im_message m ON m.room_id=c.room_id AND m.seq=c.seq AND m.seq>p.joined_seq AND NOT m.recalled AND NOT m.deleted
        LEFT JOIN im_attachment first_file ON c.idx=0 AND first_file.room_id=m.room_id AND first_file.seq=m.seq
        LEFT JOIN im_message_attachment extra ON c.idx>0 AND extra.room_id=m.room_id AND extra.seq=m.seq AND extra.idx=c.idx
        """;
    private static final String PRESENT = " (first_file.seq IS NOT NULL OR extra.idx IS NOT NULL) ";

    public List<Item> list(String me) {
        return db.query("""
            SELECT c.room_id,c.seq,c.idx,COALESCE(extra.file_name,m.file_name),
              COALESCE(extra.media_type,m.media_type),COALESCE(m.bot_name,a.name,''),r.title,m.created_at
            FROM material_chat_reference c
            """ + VISIBLE + """
            JOIN im_room r ON r.id=c.room_id
            LEFT JOIN member a ON a.id=m.sender_id
            WHERE c.member_id=? AND
            """ + PRESENT + " ORDER BY c.saved_at DESC,c.seq DESC,c.idx",
            (rs,i) -> new Item(rs.getString(1),rs.getLong(2),rs.getInt(3),rs.getString(4),
                rs.getString(5),rs.getString(6),rs.getString(7),rs.getTimestamp(8).toLocalDateTime()), me);
    }

    @Transactional
    public void save(String me, String room, long seq, int idx) {
        var count = db.queryForObject("""
            SELECT COUNT(*) FROM im_participant p
            JOIN im_room r ON r.id=p.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
            JOIN im_message m ON m.room_id=p.room_id AND m.seq>p.joined_seq AND NOT m.recalled AND NOT m.deleted
            LEFT JOIN im_attachment first_file ON first_file.room_id=m.room_id AND first_file.seq=m.seq AND ?=0
            LEFT JOIN im_message_attachment extra ON extra.room_id=m.room_id AND extra.seq=m.seq AND extra.idx=? AND ?>0
            WHERE p.member_id=? AND p.room_id=? AND m.seq=? AND
            """ + PRESENT, Integer.class, idx,idx,idx,me,room,seq);
        if (count == null || count != 1) throw new NotFoundException("附件已撤回或无法访问");
        db.update("""
            INSERT INTO material_chat_reference(member_id,room_id,seq,idx,saved_at)
            VALUES(?,?,?,?,CURRENT_TIMESTAMP(6)) ON DUPLICATE KEY UPDATE saved_at=CURRENT_TIMESTAMP(6)
            """, me, room, seq, idx);
    }

    public void remove(String me, String room, long seq, int idx) {
        db.update("DELETE FROM material_chat_reference WHERE member_id=? AND room_id=? AND seq=? AND idx=?",
            me, room, seq, idx);
    }
}
