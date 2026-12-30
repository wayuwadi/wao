package cn.wayuwa.wao.mapper;

import java.util.List;
import org.apache.ibatis.annotations.*;

@Mapper
public interface IPhonePushMapper {
    @Select("""
        SELECT PRIMARY_ID FROM SPRING_SESSION
        WHERE SESSION_ID=#{session} AND PRINCIPAL_NAME=#{account} AND EXPIRY_TIME>#{now}
        FOR UPDATE
        """)
    String sessionKey(String session, String account, long now);

    @Delete("DELETE FROM im_iphone_push WHERE session_pk=#{key} OR token_hash=#{hash}")
    void replacePrevious(String key, String hash);

    @Insert("""
        INSERT INTO im_iphone_push(session_pk,token_hash,ciphertext,nonce,binding,topic,environment)
        VALUES(#{key},#{hash},#{ciphertext},#{nonce},#{binding},#{topic},#{environment})
        """)
    void insert(String key, String hash, byte[] ciphertext, byte[] nonce,
                String binding, String topic, String environment);

    @Delete("DELETE FROM im_iphone_push WHERE session_pk=#{key}")
    void unregister(String key);

    @Delete("DELETE FROM im_iphone_push WHERE session_pk=#{key} AND nonce=#{nonce}")
    void invalidate(String key, byte[] nonce);

    record Device(String sessionPk, byte[] ciphertext, byte[] nonce, String binding, long badge) {}

    @Select("""
        SELECT d.session_pk,d.ciphertext,d.nonce,d.binding,
          (SELECT COUNT(*) FROM im_participant t
           JOIN im_room tr ON tr.id=t.room_id AND NOT tr.dissolved AND tr.room_kind<>'topic'
           JOIN im_message u ON u.room_id=t.room_id
           WHERE t.member_id=p.member_id AND NOT t.muted AND u.seq>t.read_seq AND u.seq>t.joined_seq
             AND u.thread_root_seq IS NULL
             AND NOT u.recalled AND NOT u.deleted AND (u.sender_id IS NULL OR u.sender_id<>t.member_id)) AS badge
        FROM im_message m
        JOIN im_room r ON r.id=m.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_participant p ON p.room_id=m.room_id
        JOIN account a ON a.member_id=p.member_id AND a.status='ACTIVE'
        JOIN SPRING_SESSION s ON s.PRINCIPAL_NAME=a.id AND s.EXPIRY_TIME>#{now}
        JOIN im_iphone_push d ON d.session_pk=s.PRIMARY_ID
        WHERE m.room_id=#{room} AND m.seq=#{seq} AND NOT m.recalled AND NOT m.deleted
          AND (m.sender_id IS NULL OR m.sender_id<>p.member_id)
          AND NOT p.muted AND p.joined_seq<m.seq AND p.read_seq<m.seq
          AND d.topic=#{topic} AND d.environment=#{environment}
        """)
    List<Device> recipients(String room, long seq, long now, String topic, String environment);
}
