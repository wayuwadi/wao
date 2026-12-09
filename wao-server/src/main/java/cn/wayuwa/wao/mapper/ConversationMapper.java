package cn.wayuwa.wao.mapper;

import java.time.LocalDateTime;
import java.util.List;
import org.apache.ibatis.annotations.*;

/** 会话写入统一持有房间行锁，序号同时作为入群可见边界、分页和已读游标。 */
@Mapper
public interface ConversationMapper {
    @Select("""
        SELECT m.id,m.name,m.initial,m.color,m.role FROM member m
        JOIN account a ON a.member_id=m.id AND a.status='ACTIVE'
        WHERE m.directory_visible=1 AND EXISTS (SELECT 1 FROM account_identity i WHERE i.account_id=a.id)
        ORDER BY m.id
        """)
    List<cn.wayuwa.wao.dto.MemberDto> contacts();

    record Room(String id, boolean direct, String title, String ownerId, long lastSeq,
                LocalDateTime updatedAt, long joinedSeq, long readSeq, boolean pinned, boolean muted,
                String preview, long unread, Long firstUnreadSeq, Long latestUnreadSeq) {}
    record Person(String roomId, String memberId, String name, long joinedSeq, long readSeq) {}
    record Message(long seq, String senderId, String author, String body, Long replySeq, String quote,
                   String fileName, String mediaType, LocalDateTime createdAt, int revision, boolean recalled, String nonce) {}
    record Reaction(long seq, String memberId, String emoji) {}
    record Binary(String fileName, String mediaType, byte[] payload) {}

    @Select("""
        SELECT r.id, r.direct_key IS NOT NULL, r.title, r.owner_id, r.last_seq, r.updated_at,
               p.joined_seq, p.read_seq, p.pinned, p.muted,
               CASE WHEN m.recalled THEN '消息已撤回'
                    WHEN m.media_type LIKE 'image/%' THEN COALESCE(NULLIF(LEFT(m.body,120),''),'[图片]')
                    WHEN m.file_name IS NOT NULL THEN m.file_name
                    ELSE LEFT(m.body,120) END AS preview,
               (SELECT COUNT(*) FROM im_message u WHERE u.room_id=r.id AND u.seq>p.read_seq
                AND u.sender_id<>p.member_id AND NOT u.recalled) AS unread,
               (SELECT MIN(u.seq) FROM im_message u WHERE u.room_id=r.id AND u.seq>p.read_seq
                AND u.sender_id<>p.member_id AND NOT u.recalled) AS first_unread_seq,
               (SELECT MAX(u.seq) FROM im_message u WHERE u.room_id=r.id AND u.seq>p.read_seq
                AND u.sender_id<>p.member_id AND NOT u.recalled) AS latest_unread_seq
        FROM im_participant p JOIN im_room r ON r.id=p.room_id
        LEFT JOIN im_message m ON m.room_id=r.id AND m.seq=r.last_seq AND m.seq>p.joined_seq
        WHERE p.member_id=#{me} ORDER BY p.pinned DESC, r.updated_at DESC, r.id
        """)
    List<Room> rooms(String me);

    @Select("""
        SELECT p.room_id,p.member_id,m.name,p.joined_seq,p.read_seq FROM im_participant a
        JOIN im_participant p ON a.room_id=p.room_id JOIN member m ON m.id=p.member_id
        WHERE a.member_id=#{me} ORDER BY p.room_id,m.id
        """)
    List<Person> people(String me);

    @Select("SELECT id FROM im_room WHERE id=#{room} FOR UPDATE")
    String lock(String room);

    record Access(long joinedSeq, long lastSeq, String ownerId, boolean direct) {}
    @Select("""
        SELECT p.joined_seq,r.last_seq,r.owner_id,r.direct_key IS NOT NULL AS direct
        FROM im_room r JOIN im_participant p ON r.id=p.room_id
        WHERE r.id=#{room} AND p.member_id=#{me}
        """)
    Access access(String room, String me);

    @Insert("""
        INSERT INTO im_room(id,direct_key,title,owner_id,updated_at)
        VALUES(#{id},#{key},#{title},#{me},NOW(6))
        ON DUPLICATE KEY UPDATE id=im_room.id
        """)
    void create(String id, String key, String title, String me);


    @Insert("""
        INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq)
        VALUES(#{room},#{member},#{seq},#{seq}) ON DUPLICATE KEY UPDATE member_id=im_participant.member_id
        """)
    void join(String room, String member, long seq);

    @Delete("DELETE FROM im_participant WHERE room_id=#{room} AND member_id=#{member} AND member_id <> (SELECT owner_id FROM im_room WHERE id=#{room})")
    void leave(String room, String member);

    @Update("UPDATE im_room SET title=#{title} WHERE id=#{room}")
    void rename(String room, String title);

    @Update("UPDATE im_participant SET read_seq=GREATEST(read_seq,#{seq}) WHERE room_id=#{room} AND member_id=#{me}")
    void read(String room, String me, long seq);

    @Update("""
        UPDATE im_participant SET pinned=COALESCE(#{pin},pinned), muted=COALESCE(#{mute},muted)
        WHERE room_id=#{room} AND member_id=#{me}
        """)
    void preferences(String room, String me, Boolean pin, Boolean mute);

    @Select("""
        SELECT m.seq,m.sender_id,a.name,m.body,q.seq AS reply_seq,
          CASE WHEN q.recalled THEN '消息已撤回' ELSE LEFT(COALESCE(q.file_name,q.body),120) END AS quote,
          m.file_name,m.media_type,m.created_at,m.revision,m.recalled,CASE WHEN m.sender_id=#{me} THEN m.nonce END AS nonce
        FROM im_message m JOIN member a ON a.id=m.sender_id
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        LEFT JOIN im_message q ON q.room_id=m.room_id AND q.seq=m.reply_seq AND q.seq>p.joined_seq
        WHERE m.room_id=#{room} AND m.seq>p.joined_seq AND m.seq<#{before}
          AND (#{query}='' OR LOCATE(#{query},m.body)>0 OR LOCATE(#{query},m.file_name)>0)
        ORDER BY m.seq DESC LIMIT 60
        """)
    List<Message> messages(String room, String me, long before, String query);

    @Select("""
        <script>
        SELECT seq,member_id,emoji FROM im_reaction WHERE room_id=#{room} AND seq IN
        <foreach collection="sequences" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
        ORDER BY seq,member_id
        </script>
        """)
    List<Reaction> reactions(String room, List<Long> sequences);

    @Select("SELECT seq FROM im_message WHERE room_id=#{room} AND sender_id=#{me} AND nonce=#{nonce}")
    Long sent(String room, String me, String nonce);

    @Insert("""
        INSERT INTO im_message(room_id,seq,sender_id,nonce,body,reply_seq,file_name,media_type,created_at)
        VALUES(#{room},#{seq},#{me},#{nonce},#{body},#{reply},#{file},#{type},NOW(6))
        """)
    void insert(String room, long seq, String me, String nonce, String body, Long reply, String file, String type);

    @Update("UPDATE im_room SET last_seq=#{seq},updated_at=NOW(6) WHERE id=#{room}")
    void advance(String room, long seq);

    @Insert("INSERT INTO im_attachment(room_id,seq,payload) VALUES(#{room},#{seq},#{bytes})")
    void attach(String room, long seq, byte[] bytes);

    @Select("""
        SELECT m.file_name,m.media_type,f.payload FROM im_attachment f
        JOIN im_message m ON m.room_id=f.room_id AND m.seq=f.seq
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        WHERE f.room_id=#{room} AND f.seq=#{seq} AND f.seq>p.joined_seq AND NOT m.recalled
        """)
    Binary attachment(String room, String me, long seq);

    @Update("""
        UPDATE im_message SET body=#{body},revision=revision+1,recalled=#{recall},
          file_name=IF(#{recall},NULL,file_name),media_type=IF(#{recall},NULL,media_type),
          reply_seq=IF(#{recall},NULL,reply_seq)
        WHERE room_id=#{room} AND seq=#{seq} AND sender_id=#{me} AND NOT recalled AND revision=#{revision}
        """)
    int change(String room, long seq, String me, int revision, String body, boolean recall);

    @Delete("DELETE FROM im_attachment WHERE room_id=#{room} AND seq=#{seq}")
    void dropAttachment(String room, long seq);

    @Delete("DELETE FROM im_reaction WHERE room_id=#{room} AND seq=#{seq} AND (#{me} IS NULL OR member_id=#{me})")
    void clearReactions(String room, long seq, String me);

    @Insert("""
        INSERT INTO im_reaction(room_id,seq,member_id,emoji)
        SELECT room_id,seq,#{me},#{emoji} FROM im_message
        WHERE room_id=#{room} AND seq=#{seq} AND NOT recalled
        """)
    int react(String room, long seq, String me, String emoji);
}
