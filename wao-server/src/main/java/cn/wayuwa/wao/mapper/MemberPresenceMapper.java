package cn.wayuwa.wao.mapper;

import java.util.List;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;

/** 成员在线双时间与最后设备持久化（兼容 MySQL 8/9 与 H2 MODE=MySQL）。 */
@Mapper
public interface MemberPresenceMapper {

    record MemberPresenceRow(
            String memberId,
            Long onlineSince,
            Long previousOnlineAt,
            Long lastOnlineAt,
            String lastPlatform,
            Long lastSeenAt) {}

    @Select("""
        SELECT member_id AS memberId,
               online_since AS onlineSince,
               previous_online_at AS previousOnlineAt,
               last_online_at AS lastOnlineAt,
               last_platform AS lastPlatform,
               last_seen_at AS lastSeenAt
        FROM im_member_presence
        WHERE member_id = #{memberId}
        """)
    MemberPresenceRow findByMemberId(@Param("memberId") String memberId);

    @Select("""
        <script>
        SELECT member_id AS memberId,
               online_since AS onlineSince,
               previous_online_at AS previousOnlineAt,
               last_online_at AS lastOnlineAt,
               last_platform AS lastPlatform,
               last_seen_at AS lastSeenAt
        FROM im_member_presence
        WHERE member_id IN
        <foreach collection="members" item="member" open="(" separator="," close=")">#{member}</foreach>
        </script>
        """)
    List<MemberPresenceRow> findForMembers(@Param("members") List<String> members);

    @Insert("""
        INSERT INTO im_member_presence(
            member_id, online_since, previous_online_at, last_online_at, last_platform, last_seen_at, updated_at
        ) VALUES (
            #{memberId}, #{onlineSince}, #{previousOnlineAt}, #{lastOnlineAt}, #{lastPlatform}, #{lastSeenAt}, NOW(6)
        )
        ON DUPLICATE KEY UPDATE
            online_since = #{onlineSince},
            previous_online_at = #{previousOnlineAt},
            last_online_at = #{lastOnlineAt},
            last_platform = #{lastPlatform},
            last_seen_at = #{lastSeenAt},
            updated_at = NOW(6)
        """)
    void upsert(
            @Param("memberId") String memberId,
            @Param("onlineSince") Long onlineSince,
            @Param("previousOnlineAt") Long previousOnlineAt,
            @Param("lastOnlineAt") Long lastOnlineAt,
            @Param("lastPlatform") String lastPlatform,
            @Param("lastSeenAt") Long lastSeenAt);
}
