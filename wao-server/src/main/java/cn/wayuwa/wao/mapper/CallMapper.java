package cn.wayuwa.wao.mapper;

import java.util.List;
import org.apache.ibatis.annotations.*;

/** 每位成员在同一房间至多使用一台设备。信令只对指定接收端可见。 */
@Mapper
public interface CallMapper {
    record Peer(String endpoint, String memberId, boolean video, String description) {}
    record Ring(String roomId, boolean video, int count) {}

    @Select("""
        SELECT p.room_id,MAX(p.video) AS video,COUNT(*) AS total FROM im_call_peer p
        JOIN im_room r ON r.id=p.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_participant m ON m.room_id=p.room_id AND m.member_id=#{me}
        WHERE p.expires_at>NOW(6) AND p.member_id<>#{me} GROUP BY p.room_id
        """)
    List<Ring> rings(String me);

    @Delete("DELETE FROM im_call_peer WHERE expires_at <= NOW(6) LIMIT 100")
    void expire();

    @Select("""
        SELECT p.endpoint,p.member_id,p.video,s.description FROM im_call_peer p
        LEFT JOIN im_call_signal s ON s.sender=p.endpoint AND s.recipient=#{endpoint}
        WHERE p.room_id=#{room} AND p.expires_at>NOW(6) ORDER BY p.endpoint
        """)
    List<Peer> peers(String room, String endpoint);

    @Insert("""
        INSERT INTO im_call_peer(room_id,member_id,endpoint,video,expires_at)
        VALUES(#{room},#{me},#{endpoint},#{video},DATE_ADD(NOW(6),INTERVAL 35 SECOND))
        """)
    void join(String room, String me, String endpoint, boolean video);

    @Update("""
        UPDATE im_call_peer SET expires_at=DATE_ADD(NOW(6),INTERVAL 35 SECOND)
        WHERE room_id=#{room} AND member_id=#{me} AND endpoint=#{endpoint} AND expires_at>NOW(6)
        """)
    int heartbeat(String room, String me, String endpoint);

    @Delete("DELETE FROM im_call_peer WHERE room_id=#{room} AND member_id=#{me} AND endpoint=#{endpoint}")
    void leave(String room, String me, String endpoint);

    @Insert("""
        INSERT INTO im_call_signal(sender,recipient,description) VALUES(#{sender},#{recipient},#{sdp})
        ON DUPLICATE KEY UPDATE description=#{sdp}
        """)
    void signal(String sender, String recipient, String sdp);
}
