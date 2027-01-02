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
                String preview, long unread, Long firstUnreadSeq, Long latestUnreadSeq, boolean flagged, String label, boolean manualUnread, boolean completed,
                String description, String avatarText, String avatarColor, boolean avatarOutline, long avatarVersion,
                String roomKind,
                @com.fasterxml.jackson.annotation.JsonProperty("isSelfChat") boolean isSelfChat) {
        @AutomapConstructor
        public Room(String id, boolean direct, String title, String ownerId, long lastSeq,
                    LocalDateTime updatedAt, long joinedSeq, long readSeq, boolean pinned, boolean muted,
                    String preview, long unread, Long firstUnreadSeq, Long latestUnreadSeq, boolean flagged, String label, boolean manualUnread, boolean completed,
                    String description, String avatarText, String avatarColor, boolean avatarOutline, long avatarVersion,
                    String roomKind, boolean isSelfChat) {
            this.id = id;
            this.direct = direct;
            this.title = title;
            this.ownerId = ownerId;
            this.lastSeq = lastSeq;
            this.updatedAt = updatedAt;
            this.joinedSeq = joinedSeq;
            this.readSeq = readSeq;
            this.pinned = pinned;
            this.muted = muted;
            this.preview = preview;
            this.unread = unread;
            this.firstUnreadSeq = firstUnreadSeq;
            this.latestUnreadSeq = latestUnreadSeq;
            this.flagged = flagged;
            this.label = label;
            this.manualUnread = manualUnread;
            this.completed = completed;
            this.description = description;
            this.avatarText = avatarText;
            this.avatarColor = avatarColor;
            this.avatarOutline = avatarOutline;
            this.avatarVersion = avatarVersion;
            this.roomKind = roomKind == null || roomKind.isBlank() ? (direct ? "direct" : "group") : roomKind;
            this.isSelfChat = isSelfChat;
        }

        public Room(String id, boolean direct, String title, String ownerId, long lastSeq,
                    LocalDateTime updatedAt, long joinedSeq, long readSeq, boolean pinned, boolean muted,
                    String preview, long unread, Long firstUnreadSeq, Long latestUnreadSeq, boolean flagged, String label, boolean manualUnread, boolean completed,
                    String description, String avatarText, String avatarColor, boolean avatarOutline, long avatarVersion,
                    String roomKind) {
            this(id, direct, title, ownerId, lastSeq, updatedAt, joinedSeq, readSeq, pinned, muted,
                    preview, unread, firstUnreadSeq, latestUnreadSeq, flagged, label, manualUnread, completed,
                    description, avatarText, avatarColor, avatarOutline, avatarVersion, roomKind, false);
        }

        public Room(String id, boolean direct, String title, String ownerId, long lastSeq,
                    LocalDateTime updatedAt, long joinedSeq, long readSeq, boolean pinned, boolean muted,
                    String preview, long unread, Long firstUnreadSeq, Long latestUnreadSeq, boolean flagged, String label, boolean manualUnread, boolean completed,
                    String description, String avatarText, String avatarColor, boolean avatarOutline, long avatarVersion) {
            this(id, direct, title, ownerId, lastSeq, updatedAt, joinedSeq, readSeq, pinned, muted,
                    preview, unread, firstUnreadSeq, latestUnreadSeq, flagged, label, manualUnread, completed,
                    description, avatarText, avatarColor, avatarOutline, avatarVersion,
                    direct ? "direct" : "group", false);
        }
    }
    @Select("""
        SELECT p.room_id FROM im_participant p
        JOIN im_room r ON r.id=p.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN member u ON u.id=p.member_id
        WHERE p.member_id=#{me} AND EXISTS (SELECT 1 FROM im_message m WHERE m.room_id=p.room_id
          AND m.seq>p.joined_seq AND m.thread_root_seq IS NULL AND NOT m.recalled AND NOT m.deleted
          AND LOCATE(CONCAT('@',u.name,' '),CONCAT(m.body,' '))>0)
        """)
    List<String> mentionedRooms(String me);

    @Select("""
        SELECT p.room_id FROM im_participant p
        JOIN im_room r ON r.id=p.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        WHERE p.member_id=#{me} AND EXISTS (
          SELECT 1 FROM im_group_link l WHERE l.room_id=p.room_id AND l.document)
        """)
    List<String> documentRooms(String me);

    record Person(String roomId, String memberId, String name, long joinedSeq, long readSeq, Long avatarVersion,
                  boolean groupAdmin, String clientVersion, String clientPlatform, boolean clientOutdated,
                  long lastWaterAt, Long lastReadyAt, Long lastOfflineAt,
                  Long lastMeditateAt, @com.fasterxml.jackson.annotation.JsonIgnore String meditateDay,
                  Integer meditateTodayCount) {
        @AutomapConstructor
        public Person(String roomId, String memberId, String name, long joinedSeq, long readSeq, Long avatarVersion,
                      boolean groupAdmin, String clientVersion, String clientPlatform, boolean clientOutdated,
                      long lastWaterAt, Long lastReadyAt, Long lastOfflineAt,
                      Long lastMeditateAt, String meditateDay, Integer meditateTodayCount) {
            this.roomId = roomId;
            this.memberId = memberId;
            this.name = name;
            this.joinedSeq = joinedSeq;
            this.readSeq = readSeq;
            this.avatarVersion = avatarVersion;
            this.groupAdmin = groupAdmin;
            this.clientVersion = clientVersion;
            this.clientPlatform = clientPlatform;
            this.clientOutdated = clientOutdated;
            this.lastWaterAt = lastWaterAt;
            this.lastReadyAt = lastReadyAt;
            this.lastOfflineAt = lastOfflineAt;
            this.lastMeditateAt = lastMeditateAt;
            this.meditateDay = meditateDay;
            this.meditateTodayCount = meditateTodayCount;
        }

        public Person(String roomId, String memberId, String name, long joinedSeq, long readSeq, Long avatarVersion,
                      boolean groupAdmin, String clientVersion, String clientPlatform, boolean clientOutdated,
                      long lastWaterAt) {
            this(roomId, memberId, name, joinedSeq, readSeq, avatarVersion, groupAdmin, clientVersion, clientPlatform,
                    clientOutdated, lastWaterAt, null, null, null, null, 0);
        }

        public Person(String roomId, String memberId, String name, long joinedSeq, long readSeq, Long avatarVersion,
                      boolean groupAdmin, String clientVersion, String clientPlatform, boolean clientOutdated,
                      long lastWaterAt, Long lastReadyAt) {
            this(roomId, memberId, name, joinedSeq, readSeq, avatarVersion, groupAdmin, clientVersion, clientPlatform,
                    clientOutdated, lastWaterAt, lastReadyAt, null, null, null, 0);
        }

        public Person(String roomId, String memberId, String name, long joinedSeq, long readSeq, Long avatarVersion,
                      boolean groupAdmin, String clientVersion, String clientPlatform, boolean clientOutdated,
                      long lastWaterAt, Long lastReadyAt, Long lastOfflineAt) {
            this(roomId, memberId, name, joinedSeq, readSeq, avatarVersion, groupAdmin, clientVersion, clientPlatform,
                    clientOutdated, lastWaterAt, lastReadyAt, lastOfflineAt, null, null, 0);
        }
    }
    record Message(long seq, String senderId, String author, String body, Long replySeq, String quote,
                   String fileName, String mediaType, LocalDateTime createdAt, int revision, boolean recalled,
                   String nonce, String richBody, String quoteAuthor, String quoteFileName, String quoteMediaType,
                   boolean urgent, boolean taskCommentMention, int nextAttachmentIdx, Integer quoteFileIdx,
                   @com.fasterxml.jackson.annotation.JsonIgnore String metaJson,
                   boolean quoteDeleted,
                   Long threadRootSeq,
                   cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary threadSummary) {
        @AutomapConstructor
        public Message(long seq, String senderId, String author, String body, Long replySeq, String quote,
                       String fileName, String mediaType, LocalDateTime createdAt, int revision, boolean recalled,
                       String nonce, String richBody, String quoteAuthor, String quoteFileName, String quoteMediaType,
                       boolean urgent, boolean taskCommentMention, int nextAttachmentIdx, Integer quoteFileIdx,
                       String metaJson, boolean quoteDeleted, Long threadRootSeq) {
            this(seq, senderId, author, body, replySeq, quote, fileName, mediaType, createdAt, revision, recalled,
                    nonce, richBody, quoteAuthor, quoteFileName, quoteMediaType, urgent, taskCommentMention,
                    nextAttachmentIdx, quoteFileIdx, metaJson, quoteDeleted, threadRootSeq, null);
        }

        public Message(long seq, String senderId, String author, String body, Long replySeq, String quote,
                       String fileName, String mediaType, LocalDateTime createdAt, int revision, boolean recalled,
                       String nonce, String richBody, String quoteAuthor, String quoteFileName, String quoteMediaType,
                       boolean urgent, boolean taskCommentMention, int nextAttachmentIdx, Integer quoteFileIdx,
                       String metaJson, boolean quoteDeleted) {
            this(seq, senderId, author, body, replySeq, quote, fileName, mediaType, createdAt, revision, recalled,
                    nonce, richBody, quoteAuthor, quoteFileName, quoteMediaType, urgent, taskCommentMention,
                    nextAttachmentIdx, quoteFileIdx, metaJson, quoteDeleted, null, null);
        }

        public Message(long seq, String senderId, String author, String body, Long replySeq, String quote,
                       String fileName, String mediaType, LocalDateTime createdAt, int revision, boolean recalled,
                       String nonce, String richBody, String quoteAuthor, String quoteFileName, String quoteMediaType,
                       boolean urgent, boolean taskCommentMention, int nextAttachmentIdx, Integer quoteFileIdx,
                       String metaJson) {
            this(seq, senderId, author, body, replySeq, quote, fileName, mediaType, createdAt, revision, recalled,
                    nonce, richBody, quoteAuthor, quoteFileName, quoteMediaType, urgent, taskCommentMention,
                    nextAttachmentIdx, quoteFileIdx, metaJson, false, null, null);
        }

        public Message(long seq, String senderId, String author, String body, Long replySeq, String quote,
                       String fileName, String mediaType, LocalDateTime createdAt, int revision, boolean recalled,
                       String nonce, String richBody, String quoteAuthor, String quoteFileName, String quoteMediaType,
                       boolean urgent, boolean taskCommentMention, int nextAttachmentIdx, Integer quoteFileIdx) {
            this(seq, senderId, author, body, replySeq, quote, fileName, mediaType, createdAt, revision, recalled,
                    nonce, richBody, quoteAuthor, quoteFileName, quoteMediaType, urgent, taskCommentMention,
                    nextAttachmentIdx, quoteFileIdx, null, false, null, null);
        }

        public Message withThreadSummary(cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary summary) {
            return new Message(seq, senderId, author, body, replySeq, quote, fileName, mediaType, createdAt, revision,
                    recalled, nonce, richBody, quoteAuthor, quoteFileName, quoteMediaType, urgent, taskCommentMention,
                    nextAttachmentIdx, quoteFileIdx, metaJson, quoteDeleted, threadRootSeq, summary);
        }

        @com.fasterxml.jackson.annotation.JsonProperty("meta")
        @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL)
        @com.fasterxml.jackson.annotation.JsonRawValue
        public String meta() {
            return (metaJson == null || metaJson.isBlank()) ? null : metaJson;
        }
    }
    record TaskCommentSource(String taskId, String subId, String commentId, String senderId) {}
    record UrgentNotice(String roomId, long seq, String sender, String roomTitle, String preview) {}

    @Select("""
        SELECT u.room_id,u.seq,a.name AS sender,r.title AS room_title,
               COALESCE(NULLIF(LEFT(m.body,240),''),m.file_name,
                        (SELECT f.file_name FROM im_message_attachment f
                         WHERE f.room_id=m.room_id AND f.seq=m.seq ORDER BY f.idx LIMIT 1),'附件') AS preview
        FROM im_urgent_recipient u
        JOIN im_participant p ON p.room_id=u.room_id AND p.member_id=u.member_id AND u.seq>p.joined_seq
        JOIN im_room r ON r.id=u.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_message m ON m.room_id=u.room_id AND m.seq=u.seq AND NOT m.recalled AND NOT m.deleted
        JOIN member a ON a.id=m.sender_id
        WHERE u.member_id=#{me} AND u.acknowledged_at IS NULL
        ORDER BY m.created_at,u.room_id,u.seq LIMIT 50
        """)
    List<UrgentNotice> pendingUrgent(String me);

    @Select("""
        SELECT p.member_id FROM im_participant p
        WHERE p.room_id=#{room} AND p.member_id<>#{me}
          AND EXISTS (SELECT 1 FROM account a WHERE a.member_id=p.member_id AND a.status='ACTIVE')
        """)
    List<String> urgentCandidates(String room, String me);

    @Insert("""
        INSERT INTO im_urgent_recipient(room_id,seq,member_id) VALUES(#{room},#{seq},#{member})
        ON DUPLICATE KEY UPDATE acknowledged_at=im_urgent_recipient.acknowledged_at
        """)
    void addUrgentRecipient(String room, long seq, String member);

    @Select("""
        SELECT EXISTS(SELECT 1 FROM im_message
          WHERE room_id=#{room} AND seq=#{seq} AND sender_id=#{me} AND NOT recalled AND NOT deleted)
        """)
    boolean canUrgentMessage(String room, long seq, String me);

    @Update("""
        UPDATE im_urgent_recipient SET acknowledged_at=NOW(6)
        WHERE room_id=#{room} AND seq=#{seq} AND member_id=#{me} AND acknowledged_at IS NULL
        """)
    void acknowledgeUrgent(String room, long seq, String me);

    record AttachmentMeta(long seq, int idx, String fileName, String mediaType) {}
    record AttachmentInfo(String fileName, String mediaType, long byteSize) {}
    record Slice(byte[] bytes) {}
    record Reaction(long seq, String memberId, String emoji) {}
    record Binary(String fileName, String mediaType, byte[] payload) {}

    record InboxRoomStamp(long roomCount, long sumLastSeq, long sumReadSeq, long sumJoinedSeq,
                          LocalDateTime maxUpdatedAt, long sumAvatarVersion, long flagsSum,
                          long sumCompletedSeq, long sumLastMsgRev, long lastMsgRecalledCount,
                          long metaLen, long unreadCount, long unreadSeqSum, long sumVisibleLastSeq) {}
    record InboxPeerStamp(long peerCount, long sumJoinedSeq, long sumReadSeq, long sumAvatarVersion,
                          long groupAdminCount, long sumWaterAt, long sumReadyAt, long sumOfflineAt,
                          long sumMeditateAt, long sumMeditateCount,
                          LocalDateTime maxClientUpdatedAt, long clientMetaLen) {}
    record UrgentStamp(long pendingCount, long seqSum) {}
    record PageStamp(long msgCount, long maxSeq, long minSeq, long sumRevision, long recalledCount,
                     long sumQuoteRevision, long quoteDeletedCount, long reactionCount, LocalDateTime maxReactionAt,
                     long attachmentCount, long urgentCount, long conversionCount, LocalDateTime maxConversionAt,
                     long aiAskCount, LocalDateTime maxAiAskAt,
                     long threadReplyCount, long maxThreadSeq, long sumThreadRevision,
                     long threadAiAskCount, LocalDateTime maxThreadAiAskAt) {
        public PageStamp(long msgCount, long maxSeq, long minSeq, long sumRevision, long recalledCount,
                         long sumQuoteRevision, long quoteDeletedCount, long reactionCount, LocalDateTime maxReactionAt,
                         long attachmentCount, long urgentCount, long conversionCount, LocalDateTime maxConversionAt,
                         long aiAskCount, LocalDateTime maxAiAskAt) {
            this(msgCount, maxSeq, minSeq, sumRevision, recalledCount, sumQuoteRevision, quoteDeletedCount,
                    reactionCount, maxReactionAt, attachmentCount, urgentCount,
                    conversionCount, maxConversionAt, aiAskCount, maxAiAskAt,
                    0L, 0L, 0L, 0L, null);
        }
        public PageStamp(long msgCount, long maxSeq, long minSeq, long sumRevision, long recalledCount,
                         long sumQuoteRevision, long reactionCount, LocalDateTime maxReactionAt,
                         long attachmentCount, long urgentCount, long conversionCount, LocalDateTime maxConversionAt,
                         long aiAskCount, LocalDateTime maxAiAskAt) {
            this(msgCount, maxSeq, minSeq, sumRevision, recalledCount, sumQuoteRevision, 0L,
                    reactionCount, maxReactionAt, attachmentCount, urgentCount,
                    conversionCount, maxConversionAt, aiAskCount, maxAiAskAt,
                    0L, 0L, 0L, 0L, null);
        }
    }

    @Select("""
        SELECT COUNT(*) AS room_count,
               COALESCE(SUM(r.last_seq), 0) AS sum_last_seq,
               COALESCE(SUM(p.read_seq), 0) AS sum_read_seq,
               COALESCE(SUM(p.joined_seq), 0) AS sum_joined_seq,
               MAX(r.updated_at) AS max_updated_at,
               COALESCE(SUM(r.avatar_version), 0) AS sum_avatar_version,
               COALESCE(SUM(
                   (CASE WHEN p.pinned THEN 1 ELSE 0 END)
                 + (CASE WHEN p.muted THEN 2 ELSE 0 END)
                 + (CASE WHEN p.flagged THEN 4 ELSE 0 END)
                 + (CASE WHEN p.manual_unread THEN 8 ELSE 0 END)
                 + (CASE WHEN r.avatar_outline THEN 16 ELSE 0 END)
               ), 0) AS flags_sum,
               COALESCE(SUM(COALESCE(p.completed_seq, 0)), 0) AS sum_completed_seq,
               COALESCE(SUM(COALESCE(m.revision, 0)), 0) AS sum_last_msg_rev,
               COALESCE(SUM(CASE WHEN m.recalled THEN 1 ELSE 0 END), 0) AS last_msg_recalled_count,
               COALESCE(SUM(CHAR_LENGTH(r.title) + CHAR_LENGTH(COALESCE(r.description, ''))
                 + CHAR_LENGTH(COALESCE(p.label, '')) + CHAR_LENGTH(COALESCE(r.avatar_text, ''))
                 + CHAR_LENGTH(COALESCE(r.avatar_color, ''))), 0) AS meta_len,
               COALESCE(SUM(COALESCE(u.unread, 0)), 0) AS unread_count,
               COALESCE(SUM(COALESCE(u.seq_sum, 0)), 0) AS unread_seq_sum,
               COALESCE(SUM(COALESCE(m.seq, 0)), 0) AS sum_visible_last_seq
        FROM im_participant p
        JOIN im_room r ON r.id=p.room_id
        LEFT JOIN im_message m ON m.room_id=r.id AND m.seq=(
            SELECT MAX(lm.seq) FROM im_message lm
            WHERE lm.room_id=r.id AND lm.seq>p.joined_seq AND lm.seq<=r.last_seq AND lm.thread_root_seq IS NULL AND NOT lm.deleted
        )
        LEFT JOIN (
            SELECT up.room_id, COUNT(*) AS unread, COALESCE(SUM(um.seq), 0) AS seq_sum
            FROM im_participant up
            JOIN im_room ur ON ur.id=up.room_id AND NOT ur.dissolved AND ur.room_kind<>'topic'
            JOIN im_message um ON um.room_id=up.room_id AND um.seq>up.read_seq AND um.seq<=ur.last_seq AND um.thread_root_seq IS NULL
            WHERE up.member_id=#{me} AND up.read_seq < ur.last_seq
              AND (um.sender_id IS NULL OR um.sender_id<>up.member_id) AND NOT um.recalled AND NOT um.deleted
            GROUP BY up.room_id
        ) u ON u.room_id=r.id
        WHERE p.member_id=#{me} AND NOT r.dissolved AND r.room_kind<>'topic'
        """)
    InboxRoomStamp inboxRoomStamp(String me);

    @Select("""
        SELECT COUNT(*) AS peer_count,
               COALESCE(SUM(p.joined_seq), 0) AS sum_joined_seq,
               COALESCE(SUM(p.read_seq), 0) AS sum_read_seq,
               COALESCE(SUM(COALESCE(v.version, 0)), 0) AS sum_avatar_version,
               COALESCE(SUM(CASE WHEN p.group_admin THEN 1 ELSE 0 END), 0) AS group_admin_count,
               COALESCE(SUM(p.last_water_at), 0) AS sum_water_at,
               COALESCE(SUM(COALESCE(p.last_ready_at, 0)), 0) AS sum_ready_at,
               COALESCE(SUM(COALESCE(p.last_offline_at, 0)), 0) AS sum_offline_at,
               COALESCE(SUM(COALESCE(p.last_meditate_at, 0)), 0) AS sum_meditate_at,
               COALESCE(SUM(COALESCE(p.meditate_count, 0)), 0) AS sum_meditate_count,
               MAX(c.updated_at) AS max_client_updated_at,
               COALESCE(SUM(CHAR_LENGTH(m.name) + CHAR_LENGTH(COALESCE(c.client_version, ''))
                 + CHAR_LENGTH(COALESCE(c.client_platform, ''))), 0) AS client_meta_len
        FROM im_participant a
        JOIN im_room r ON r.id=a.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_participant p ON a.room_id=p.room_id
        JOIN member m ON m.id=p.member_id
        LEFT JOIN im_avatar v ON v.member_id=p.member_id
        LEFT JOIN im_member_client c ON c.member_id=p.member_id
        WHERE a.member_id=#{me}
        """)
    InboxPeerStamp inboxPeerStamp(String me);

    @Select("""
        SELECT DISTINCT p.member_id
        FROM im_participant a
        JOIN im_room r ON r.id=a.room_id AND r.direct_key IS NOT NULL AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_participant p ON p.room_id=a.room_id AND p.member_id<>#{me}
        WHERE a.member_id=#{me}
        ORDER BY p.member_id
        """)
    List<String> directPeers(String me);

    @Select("""
        SELECT COUNT(*) AS pending_count, COALESCE(SUM(u.seq), 0) AS seq_sum
        FROM im_urgent_recipient u
        JOIN im_participant p ON p.room_id=u.room_id AND p.member_id=u.member_id AND u.seq>p.joined_seq
        JOIN im_room r ON r.id=u.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_message m ON m.room_id=u.room_id AND m.seq=u.seq AND NOT m.recalled AND NOT m.deleted
        WHERE u.member_id=#{me} AND u.acknowledged_at IS NULL
        """)
    UrgentStamp pendingUrgentStamp(String me);

    @Select("""
        SELECT w.msg_count, w.max_seq, w.min_seq, w.sum_revision, w.recalled_count, w.sum_quote_revision, w.quote_deleted_count,
               CASE WHEN w.msg_count = 0 THEN 0 ELSE COALESCE((
                   SELECT COUNT(*) FROM im_reaction r
                   WHERE r.room_id=#{room} AND r.seq>=w.min_seq AND r.seq<=w.max_seq
               ), 0) END AS reaction_count,
               CASE WHEN w.msg_count = 0 THEN NULL ELSE (
                   SELECT MAX(r.created_at) FROM im_reaction r
                   WHERE r.room_id=#{room} AND r.seq>=w.min_seq AND r.seq<=w.max_seq
               ) END AS max_reaction_at,
               CASE WHEN w.msg_count = 0 THEN 0 ELSE COALESCE((
                   SELECT COUNT(*) FROM im_message_attachment f
                   WHERE f.room_id=#{room} AND f.seq>=w.min_seq AND f.seq<=w.max_seq
               ), 0) END AS attachment_count,
               CASE WHEN w.msg_count = 0 THEN 0 ELSE COALESCE((
                   SELECT COUNT(*) FROM im_urgent_recipient u
                   WHERE u.room_id=#{room} AND u.seq>=w.min_seq AND u.seq<=w.max_seq
               ), 0) END AS urgent_count,
               CASE WHEN w.msg_count = 0 THEN 0 ELSE COALESCE((
                   SELECT COUNT(*) FROM im_message_conversion c
                   WHERE c.room_id=#{room} AND c.seq>=w.min_seq AND c.seq<=w.max_seq AND c.status<>'revoked'
               ), 0) END AS conversion_count,
               CASE WHEN w.msg_count = 0 THEN NULL ELSE (
                   SELECT MAX(c.updated_at) FROM im_message_conversion c
                   WHERE c.room_id=#{room} AND c.seq>=w.min_seq AND c.seq<=w.max_seq
               ) END AS max_conversion_at,
               CASE WHEN w.msg_count = 0 THEN 0 ELSE COALESCE((
                   SELECT COUNT(*) FROM im_ai_ask a
                   WHERE a.room_id=#{room} AND a.answer_seq>=w.min_seq AND a.answer_seq<=w.max_seq
               ), 0) END AS ai_ask_count,
               CASE WHEN w.msg_count = 0 THEN NULL ELSE (
                   SELECT MAX(a.updated_at) FROM im_ai_ask a
                   WHERE a.room_id=#{room} AND a.answer_seq>=w.min_seq AND a.answer_seq<=w.max_seq
               ) END AS max_ai_ask_at,
               CASE WHEN w.msg_count = 0 THEN 0 ELSE COALESCE((
                   SELECT COUNT(*) FROM im_message tm
                   WHERE tm.room_id=#{room} AND tm.thread_root_seq>=w.min_seq AND tm.thread_root_seq<=w.max_seq
                     AND NOT tm.recalled AND NOT tm.deleted
               ), 0) END AS thread_reply_count,
               CASE WHEN w.msg_count = 0 THEN 0 ELSE COALESCE((
                   SELECT MAX(tm.seq) FROM im_message tm
                   WHERE tm.room_id=#{room} AND tm.thread_root_seq>=w.min_seq AND tm.thread_root_seq<=w.max_seq
               ), 0) END AS max_thread_seq,
               CASE WHEN w.msg_count = 0 THEN 0 ELSE COALESCE((
                   SELECT SUM(tm.revision) FROM im_message tm
                   WHERE tm.room_id=#{room} AND tm.thread_root_seq>=w.min_seq AND tm.thread_root_seq<=w.max_seq
               ), 0) END AS sum_thread_revision,
               CASE WHEN w.msg_count = 0 THEN 0 ELSE COALESCE((
                   SELECT COUNT(*) FROM im_ai_ask ta
                   JOIN im_message tm ON tm.room_id=ta.room_id AND tm.seq=ta.answer_seq
                   WHERE ta.room_id=#{room} AND tm.thread_root_seq>=w.min_seq AND tm.thread_root_seq<=w.max_seq
               ), 0) END AS thread_ai_ask_count,
               CASE WHEN w.msg_count = 0 THEN NULL ELSE (
                   SELECT MAX(ta.updated_at) FROM im_ai_ask ta
                   JOIN im_message tm ON tm.room_id=ta.room_id AND tm.seq=ta.answer_seq
                   WHERE ta.room_id=#{room} AND tm.thread_root_seq>=w.min_seq AND tm.thread_root_seq<=w.max_seq
               ) END AS max_thread_ai_ask_at
        FROM (
            SELECT COUNT(*) AS msg_count,
                   COALESCE(MAX(t.seq), 0) AS max_seq,
                   COALESCE(MIN(t.seq), 0) AS min_seq,
                   COALESCE(SUM(t.revision), 0) AS sum_revision,
                   COALESCE(SUM(CASE WHEN t.recalled THEN 1 ELSE 0 END), 0) AS recalled_count,
                   COALESCE(SUM(t.quote_revision), 0) AS sum_quote_revision,
                   COALESCE(SUM(CASE WHEN t.quote_deleted THEN 1 ELSE 0 END), 0) AS quote_deleted_count
            FROM (
                SELECT m.seq, m.revision, m.recalled,
                       COALESCE(q.revision, 0) AS quote_revision,
                       COALESCE(q.deleted, FALSE) AS quote_deleted
                FROM im_message m
                LEFT JOIN im_message q ON q.room_id=m.room_id AND q.seq=m.reply_seq AND q.seq>#{joinedSeq}
                WHERE m.room_id=#{room} AND m.seq>#{joinedSeq} AND m.seq<#{before} AND m.thread_root_seq IS NULL AND NOT m.deleted
                ORDER BY m.seq DESC LIMIT 60
            ) t
        ) w
        """)
    PageStamp pageStamp(String room, long joinedSeq, long before);

    static String selfDirectKey(String me) {
        if (me == null || me.isBlank()) return "";
        try {
            return java.util.HexFormat.of().formatHex(
                    java.security.MessageDigest.getInstance("SHA-256")
                            .digest(me.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
        } catch (java.security.NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    default List<Room> rooms(String me) {
        return roomsWithSelfKey(me, selfDirectKey(me));
    }

    @Select("""
        SELECT r.id, r.direct_key IS NOT NULL, r.title, r.owner_id, COALESCE(m.seq, p.joined_seq) AS last_seq, r.updated_at,
               p.joined_seq, p.read_seq, p.pinned, p.muted,
               CASE WHEN m.seq IS NULL THEN NULL
                    WHEN m.recalled THEN '消息已撤回'
                    WHEN COALESCE(m.media_type,
                         (SELECT f.media_type FROM im_message_attachment f
                          WHERE f.room_id=m.room_id AND f.seq=m.seq ORDER BY f.idx LIMIT 1)) LIKE 'image/%'
                         THEN COALESCE(NULLIF(LEFT(m.body,120),''),'[图片]')
                    WHEN COALESCE(m.file_name,
                         (SELECT f.file_name FROM im_message_attachment f
                          WHERE f.room_id=m.room_id AND f.seq=m.seq ORDER BY f.idx LIMIT 1)) IS NOT NULL
                         THEN COALESCE(m.file_name,
                              (SELECT f.file_name FROM im_message_attachment f
                               WHERE f.room_id=m.room_id AND f.seq=m.seq ORDER BY f.idx LIMIT 1))
                    ELSE LEFT(m.body,120) END AS preview,
               COALESCE(u.unread, 0) AS unread,
               u.first_unread_seq,
               u.latest_unread_seq,
               p.flagged,p.label,p.manual_unread,COALESCE(p.completed_seq>=COALESCE(m.seq,p.joined_seq),FALSE) AS completed,
               r.description,r.avatar_text,r.avatar_color,r.avatar_outline,r.avatar_version,
               COALESCE(NULLIF(r.room_kind,''), CASE WHEN r.direct_key IS NOT NULL THEN 'direct' ELSE 'group' END) AS room_kind,
               (r.direct_key IS NOT NULL AND r.direct_key=#{selfDirectKey} AND NOT EXISTS (
                   SELECT 1 FROM im_participant op WHERE op.room_id=r.id AND op.member_id<>#{me}
               )) AS is_self_chat
        FROM im_participant p
        JOIN im_room r ON r.id=p.room_id
        LEFT JOIN im_message m ON m.room_id=r.id AND m.seq=(
            SELECT MAX(lm.seq) FROM im_message lm
            WHERE lm.room_id=r.id AND lm.seq>p.joined_seq AND lm.seq<=r.last_seq AND lm.thread_root_seq IS NULL AND NOT lm.deleted
        )
        LEFT JOIN (
            SELECT up.room_id,
                   COUNT(*) AS unread,
                   MIN(um.seq) AS first_unread_seq,
                   MAX(um.seq) AS latest_unread_seq
            FROM im_participant up
            JOIN im_room ur ON ur.id=up.room_id AND NOT ur.dissolved AND ur.room_kind<>'topic'
            JOIN im_message um ON um.room_id=up.room_id AND um.seq>up.read_seq AND um.seq<=ur.last_seq AND um.thread_root_seq IS NULL
            WHERE up.member_id=#{me}
              AND up.read_seq < ur.last_seq
              AND (um.sender_id IS NULL OR um.sender_id<>up.member_id)
              AND NOT um.recalled
              AND NOT um.deleted
            GROUP BY up.room_id
        ) u ON u.room_id=r.id
        WHERE p.member_id=#{me} AND NOT r.dissolved AND r.room_kind<>'topic' ORDER BY p.pinned DESC, r.updated_at DESC, r.id
        """)
    List<Room> roomsWithSelfKey(@Param("me") String me, @Param("selfDirectKey") String selfDirectKey);

    @Select("""
        SELECT p.room_id,p.member_id,m.name,p.joined_seq,p.read_seq,v.version AS avatar_version,
               p.group_admin,c.client_version,c.client_platform,FALSE AS client_outdated,
               p.last_water_at,p.last_ready_at,p.last_offline_at,
               p.last_meditate_at,p.meditate_day,p.meditate_count AS meditate_today_count
        FROM im_participant a
        JOIN im_room r ON r.id=a.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_participant p ON a.room_id=p.room_id JOIN member m ON m.id=p.member_id
        LEFT JOIN im_avatar v ON v.member_id=p.member_id
        LEFT JOIN im_member_client c ON c.member_id=p.member_id
        WHERE a.member_id=#{me} ORDER BY p.room_id,m.id
        """)
    List<Person> people(String me);

    record PresenceCheckIn(Long lastReadyAt, Long lastOfflineAt) {}
    record MeditateCheckIn(Long lastMeditateAt, String meditateDay, int meditateCount) {}

    @Select("SELECT last_ready_at, last_offline_at FROM im_participant WHERE room_id=#{room} AND member_id=#{me}")
    PresenceCheckIn presenceCheckIn(String room, String me);

    @Select("SELECT last_meditate_at, meditate_day, meditate_count FROM im_participant WHERE room_id=#{room} AND member_id=#{me}")
    MeditateCheckIn meditateCheckIn(String room, String me);

    @Update("""
        UPDATE im_participant SET last_water_at=#{at}
        WHERE room_id=#{room} AND member_id=#{me} AND last_water_at <= #{cutoff}
        """)
    int recordWater(String room, String me, long at, long cutoff);

    @Update("""
        UPDATE im_participant
        SET meditate_count = CASE WHEN meditate_day = #{today} THEN meditate_count + 1 ELSE 1 END,
            meditate_day = #{today},
            last_meditate_at = #{at}
        WHERE room_id=#{room} AND member_id=#{me}
          AND (last_meditate_at IS NULL OR last_meditate_at <= #{cutoff})
        """)
    int recordMeditate(String room, String me, long at, long cutoff, String today);

    @Update("""
        UPDATE im_participant SET last_ready_at=#{at}
        WHERE room_id=#{room} AND member_id=#{me}
          AND (
            last_ready_at IS NULL
            OR last_ready_at < #{todayStart}
            OR (last_offline_at IS NOT NULL AND last_offline_at >= last_ready_at)
          )
        """)
    int recordReady(String room, String me, long at, long todayStart);

    @Update("""
        UPDATE im_participant SET last_offline_at=#{at}
        WHERE room_id=#{room} AND member_id=#{me}
          AND last_ready_at IS NOT NULL
          AND last_ready_at >= #{todayStart}
          AND (last_offline_at IS NULL OR last_ready_at > last_offline_at)
        """)
    int recordOffline(String room, String me, long at, long todayStart);

    @Insert("""
        INSERT INTO im_member_client(member_id,client_version,client_platform,updated_at)
        VALUES(#{memberId},#{version},#{platform},NOW(6))
        ON DUPLICATE KEY UPDATE client_version=#{version},client_platform=#{platform},updated_at=NOW(6)
        """)
    void upsertClientVersion(String memberId, String version, String platform);

    @Select("SELECT id FROM im_room WHERE id=#{room} FOR UPDATE")
    String lock(String room);

    record Access(long joinedSeq, long lastSeq, String ownerId, boolean direct, boolean groupAdmin, String roomKind, boolean selfChat) {
        @AutomapConstructor
        public Access(long joinedSeq, long lastSeq, String ownerId, boolean direct, boolean groupAdmin, String roomKind, boolean selfChat) {
            this.joinedSeq = joinedSeq;
            this.lastSeq = lastSeq;
            this.ownerId = ownerId;
            this.direct = direct;
            this.groupAdmin = groupAdmin;
            this.roomKind = roomKind == null || roomKind.isBlank() ? (direct ? "direct" : "group") : roomKind;
            this.selfChat = selfChat;
        }

        public Access(long joinedSeq, long lastSeq, String ownerId, boolean direct, boolean groupAdmin, String roomKind) {
            this(joinedSeq, lastSeq, ownerId, direct, groupAdmin, roomKind, false);
        }

        public Access(long joinedSeq, long lastSeq, String ownerId, boolean direct, boolean groupAdmin) {
            this(joinedSeq, lastSeq, ownerId, direct, groupAdmin, direct ? "direct" : "group", false);
        }

        public boolean topic() {
            return "topic".equals(roomKind);
        }
    }
    default Access access(String room, String me) {
        return accessWithSelfKey(room, me, selfDirectKey(me));
    }

    @Select("""
        SELECT p.joined_seq,r.last_seq,r.owner_id,r.direct_key IS NOT NULL AS direct,p.group_admin,r.room_kind,
               (r.direct_key IS NOT NULL AND r.direct_key=#{selfDirectKey} AND NOT r.dissolved AND NOT EXISTS (
                   SELECT 1 FROM im_participant op WHERE op.room_id=r.id AND op.member_id<>#{me}
               )) AS self_chat
        FROM im_room r JOIN im_participant p ON r.id=p.room_id
        WHERE r.id=#{room} AND p.member_id=#{me}
        """)
    Access accessWithSelfKey(@Param("room") String room, @Param("me") String me, @Param("selfDirectKey") String selfDirectKey);

    @Insert("""
        INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,updated_at)
        VALUES(#{id},CASE WHEN #{key} IS NOT NULL THEN 'direct' ELSE 'group' END,#{key},#{title},#{me},NOW(6))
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

    @Update("UPDATE im_participant SET group_admin=#{admin} WHERE room_id=#{room} AND member_id=#{member} AND member_id <> (SELECT owner_id FROM im_room WHERE id=#{room})")
    void setGroupAdmin(String room, String member, boolean admin);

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
        SELECT m.seq,COALESCE(m.sender_id,CONCAT('bot:',m.bot_id)) AS sender_id,COALESCE(m.bot_name,a.name) AS author,m.body,q.seq AS reply_seq,
          CASE WHEN q.deleted THEN '原消息已删除'
               WHEN q.recalled THEN '消息已撤回'
               WHEN COALESCE(q.media_type,
                    (SELECT f.media_type FROM im_message_attachment f
                     WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1)) LIKE 'image/%'
                    THEN COALESCE(NULLIF(LEFT(q.body,120),''),'[图片]')
               WHEN q.body<>'' THEN LEFT(q.body,120)
               ELSE LEFT(COALESCE(q.file_name,
                    (SELECT f.file_name FROM im_message_attachment f
                     WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1),''),120) END AS quote,
          m.file_name,m.media_type,m.created_at,m.revision,m.recalled,CASE WHEN m.sender_id=#{me} THEN m.nonce END AS nonce,m.rich_body,
          COALESCE(q.bot_name,qa.name) AS quote_author,
          CASE WHEN q.deleted OR q.recalled THEN NULL ELSE COALESCE(q.file_name,
               (SELECT f.file_name FROM im_message_attachment f
                WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1)) END AS quote_file_name,
          CASE WHEN q.deleted OR q.recalled THEN NULL ELSE COALESCE(q.media_type,
               (SELECT f.media_type FROM im_message_attachment f
                WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1)) END AS quote_media_type,
          NOT m.recalled AND EXISTS (SELECT 1 FROM im_urgent_recipient urgent
            WHERE urgent.room_id=m.room_id AND urgent.seq=m.seq) AS urgent,
          NOT m.recalled AND m.task_comment_id IS NOT NULL AS task_comment_mention,
          CASE WHEN m.recalled THEN 0
               ELSE GREATEST(m.next_attachment_idx,
                    CASE WHEN m.file_name IS NOT NULL THEN 1 ELSE 0 END,
                    COALESCE((SELECT MAX(f.idx)+1 FROM im_message_attachment f
                              WHERE f.room_id=m.room_id AND f.seq=m.seq),0)) END AS next_attachment_idx,
          CASE WHEN q.seq IS NULL OR q.deleted OR q.recalled THEN NULL
               WHEN q.file_name IS NOT NULL THEN 0
               ELSE (SELECT f.idx FROM im_message_attachment f
                     WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1) END AS quote_file_idx,
          m.meta_json,
          COALESCE(q.deleted, FALSE) AS quote_deleted,
          m.thread_root_seq
        FROM im_message m LEFT JOIN member a ON a.id=m.sender_id
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        LEFT JOIN im_message q ON q.room_id=m.room_id AND q.seq=m.reply_seq AND q.seq>p.joined_seq
        LEFT JOIN member qa ON qa.id=q.sender_id
        WHERE m.room_id=#{room} AND m.seq>p.joined_seq AND m.seq<#{before} AND m.thread_root_seq IS NULL AND NOT m.deleted
          AND (#{query}='' OR (NOT m.recalled AND (LOCATE(#{query},m.body)>0 OR LOCATE(#{query},m.file_name)>0
              OR EXISTS (SELECT 1 FROM im_message_attachment f WHERE f.room_id=m.room_id AND f.seq=m.seq
                         AND LOCATE(#{query},f.file_name)>0))))
        ORDER BY m.seq DESC LIMIT 60
        """)
    List<Message> messages(String room, String me, long before, String query);

    @Select("""
        SELECT m.seq,COALESCE(m.sender_id,CONCAT('bot:',m.bot_id)) AS sender_id,COALESCE(m.bot_name,a.name) AS author,m.body,q.seq AS reply_seq,
          CASE WHEN q.recalled THEN '消息已撤回'
               WHEN COALESCE(q.media_type,
                    (SELECT f.media_type FROM im_message_attachment f
                     WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1)) LIKE 'image/%'
                    THEN COALESCE(NULLIF(LEFT(q.body,120),''),'[图片]')
               WHEN q.body<>'' THEN LEFT(q.body,120)
               ELSE LEFT(COALESCE(q.file_name,
                    (SELECT f.file_name FROM im_message_attachment f
                     WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1),''),120) END AS quote,
          m.file_name,m.media_type,m.created_at,m.revision,m.recalled,CASE WHEN m.sender_id=#{me} THEN m.nonce END AS nonce,m.rich_body,
          COALESCE(q.bot_name,qa.name) AS quote_author,
          CASE WHEN q.recalled THEN NULL ELSE COALESCE(q.file_name,
               (SELECT f.file_name FROM im_message_attachment f
                WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1)) END AS quote_file_name,
          CASE WHEN q.recalled THEN NULL ELSE COALESCE(q.media_type,
               (SELECT f.media_type FROM im_message_attachment f
                WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1)) END AS quote_media_type,
          NOT m.recalled AND EXISTS (SELECT 1 FROM im_urgent_recipient urgent
            WHERE urgent.room_id=m.room_id AND urgent.seq=m.seq) AS urgent,
          NOT m.recalled AND m.task_comment_id IS NOT NULL AS task_comment_mention,
          CASE WHEN m.recalled THEN 0
               ELSE GREATEST(m.next_attachment_idx,
                    CASE WHEN m.file_name IS NOT NULL THEN 1 ELSE 0 END,
                    COALESCE((SELECT MAX(f.idx)+1 FROM im_message_attachment f
                              WHERE f.room_id=m.room_id AND f.seq=m.seq),0)) END AS next_attachment_idx,
          CASE WHEN q.seq IS NULL OR q.recalled THEN NULL
               WHEN q.file_name IS NOT NULL THEN 0
               ELSE (SELECT f.idx FROM im_message_attachment f
                     WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1) END AS quote_file_idx,
          m.meta_json,
          COALESCE(q.deleted, FALSE) AS quote_deleted,
          m.thread_root_seq
        FROM im_message m LEFT JOIN member a ON a.id=m.sender_id
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        LEFT JOIN im_message q ON q.room_id=m.room_id AND q.seq=m.reply_seq AND q.seq>p.joined_seq
        LEFT JOIN member qa ON qa.id=q.sender_id
        WHERE m.room_id=#{room} AND m.seq=#{seq} AND m.seq>p.joined_seq AND NOT m.deleted
        """)
    Message messageBySeq(@Param("room") String room, @Param("me") String me, @Param("seq") long seq);

    @Select("""
        SELECT m.seq,COALESCE(m.sender_id,CONCAT('bot:',m.bot_id)) AS sender_id,COALESCE(m.bot_name,a.name) AS author,m.body,q.seq AS reply_seq,
          CASE WHEN q.deleted THEN '原消息已删除'
               WHEN q.recalled THEN '消息已撤回'
               WHEN COALESCE(q.media_type,
                    (SELECT f.media_type FROM im_message_attachment f
                     WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1)) LIKE 'image/%'
                    THEN COALESCE(NULLIF(LEFT(q.body,120),''),'[图片]')
               WHEN q.body<>'' THEN LEFT(q.body,120)
               ELSE LEFT(COALESCE(q.file_name,
                    (SELECT f.file_name FROM im_message_attachment f
                     WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1),''),120) END AS quote,
          m.file_name,m.media_type,m.created_at,m.revision,m.recalled,CASE WHEN m.sender_id=#{me} THEN m.nonce END AS nonce,m.rich_body,
          COALESCE(q.bot_name,qa.name) AS quote_author,
          CASE WHEN q.deleted OR q.recalled THEN NULL ELSE COALESCE(q.file_name,
               (SELECT f.file_name FROM im_message_attachment f
                WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1)) END AS quote_file_name,
          CASE WHEN q.deleted OR q.recalled THEN NULL ELSE COALESCE(q.media_type,
               (SELECT f.media_type FROM im_message_attachment f
                WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1)) END AS quote_media_type,
          NOT m.recalled AND EXISTS (SELECT 1 FROM im_urgent_recipient urgent
            WHERE urgent.room_id=m.room_id AND urgent.seq=m.seq) AS urgent,
          NOT m.recalled AND m.task_comment_id IS NOT NULL AS task_comment_mention,
          CASE WHEN m.recalled THEN 0
               ELSE GREATEST(m.next_attachment_idx,
                    CASE WHEN m.file_name IS NOT NULL THEN 1 ELSE 0 END,
                    COALESCE((SELECT MAX(f.idx)+1 FROM im_message_attachment f
                              WHERE f.room_id=m.room_id AND f.seq=m.seq),0)) END AS next_attachment_idx,
          CASE WHEN q.seq IS NULL OR q.deleted OR q.recalled THEN NULL
               WHEN q.file_name IS NOT NULL THEN 0
               ELSE (SELECT f.idx FROM im_message_attachment f
                     WHERE f.room_id=q.room_id AND f.seq=q.seq ORDER BY f.idx LIMIT 1) END AS quote_file_idx,
          m.meta_json,
          COALESCE(q.deleted, FALSE) AS quote_deleted,
          m.thread_root_seq
        FROM im_message m LEFT JOIN member a ON a.id=m.sender_id
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        LEFT JOIN im_message q ON q.room_id=m.room_id AND q.seq=m.reply_seq AND q.seq>p.joined_seq
        LEFT JOIN member qa ON qa.id=q.sender_id
        WHERE m.room_id=#{room} AND m.thread_root_seq=#{rootSeq} AND m.seq>p.joined_seq AND m.seq<#{before} AND NOT m.deleted
        ORDER BY m.seq DESC LIMIT #{limit}
        """)
    List<Message> threadMessages(
            @Param("room") String room,
            @Param("me") String me,
            @Param("rootSeq") long rootSeq,
            @Param("before") long before,
            @Param("limit") int limit);

    record MessageBranchInfo(
            long seq,
            Long threadRootSeq,
            Long replySeq,
            String senderId,
            String botId,
            String botName,
            boolean recalled,
            String metaJson) {}

    @Select("""
        SELECT seq, thread_root_seq, reply_seq, sender_id, bot_id, bot_name, recalled, meta_json
        FROM im_message
        WHERE room_id=#{room} AND seq=#{seq} AND NOT deleted
        """)
    MessageBranchInfo messageBranchInfo(@Param("room") String room, @Param("seq") long seq);

    @Select("SELECT thread_root_seq FROM im_message WHERE room_id=#{room} AND seq=#{seq}")
    Long messageThreadRootSeq(@Param("room") String room, @Param("seq") long seq);

    record ThreadMetaRow(
            long seq,
            Long threadRootSeq,
            String senderId,
            String botId,
            String botName,
            String author,
            LocalDateTime createdAt,
            boolean recalled,
            String metaJson) {}

    @Select("""
        <script>
        SELECT m.seq, m.thread_root_seq, m.sender_id, m.bot_id, m.bot_name,
               COALESCE(m.bot_name, a.name, '成员') AS author,
               m.created_at, m.recalled, m.meta_json
        FROM im_message m
        LEFT JOIN member a ON a.id=m.sender_id
        WHERE m.room_id=#{room}
          AND m.seq &gt; #{joinedSeq}
          AND NOT m.recalled
          AND NOT m.deleted
          AND m.thread_root_seq IN
          <foreach collection="rootSeqs" item="rootSeq" open="(" close=")" separator=",">#{rootSeq}</foreach>
        ORDER BY m.seq ASC
        </script>
        """)
    List<ThreadMetaRow> threadReplyMetaForRoots(
            @Param("room") String room,
            @Param("joinedSeq") long joinedSeq,
            @Param("rootSeqs") java.util.Collection<Long> rootSeqs);

    @Select("""
        <script>
        SELECT DISTINCT m.thread_root_seq
        FROM im_ai_ask a
        JOIN im_message m ON m.room_id=a.room_id AND m.seq=a.answer_seq
        WHERE a.room_id=#{room}
          AND a.status IN ('queued', 'running')
          AND NOT m.recalled
          AND NOT m.deleted
          AND m.thread_root_seq IN
          <foreach collection="rootSeqs" item="rootSeq" open="(" close=")" separator=",">#{rootSeq}</foreach>
        </script>
        """)
    List<Long> activeAiAskThreadRoots(
            @Param("room") String room,
            @Param("rootSeqs") java.util.Collection<Long> rootSeqs);

    @Update("""
        UPDATE im_message SET task_comment_task_id=#{task}, task_comment_sub_id=#{sub}, task_comment_id=#{comment}
        WHERE room_id=#{room} AND seq=#{seq}
        """)
    void setTaskCommentSource(String room, long seq, String task, String sub, String comment);

    @Select("""
        SELECT task_comment_task_id AS task_id, task_comment_sub_id AS sub_id, task_comment_id AS comment_id, sender_id
        FROM im_message WHERE room_id=#{room} AND seq=#{seq} AND NOT recalled AND NOT deleted AND task_comment_id IS NOT NULL
        """)
    TaskCommentSource taskCommentSource(String room, long seq);

    @Select("""
        <script>
        SELECT seq,idx,file_name,media_type FROM im_message_attachment WHERE room_id=#{room} AND seq IN
        <foreach collection="sequences" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
        ORDER BY seq,idx
        </script>
        """)
    List<AttachmentMeta> messageAttachments(String room, List<Long> sequences);

    @Select("""
        <script>
        SELECT seq,member_id,emoji FROM im_reaction WHERE room_id=#{room} AND seq IN
        <foreach collection="sequences" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
        ORDER BY seq,created_at,emoji,member_id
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

    @Insert("""
        INSERT INTO im_message(room_id,seq,sender_id,nonce,body,reply_seq,file_name,media_type,thread_root_seq,created_at)
        VALUES(#{room},#{seq},#{me},#{nonce},#{body},#{reply},#{file},#{type},#{threadRootSeq},NOW(6))
        """)
    void insertInThread(
            @Param("room") String room,
            @Param("seq") long seq,
            @Param("me") String me,
            @Param("nonce") String nonce,
            @Param("body") String body,
            @Param("reply") Long reply,
            @Param("file") String file,
            @Param("type") String type,
            @Param("threadRootSeq") Long threadRootSeq);

    @Insert("""
        INSERT INTO im_message(room_id,seq,sender_id,nonce,body,reply_seq,file_name,media_type,meta_json,created_at)
        VALUES(#{room},#{seq},#{me},#{nonce},#{body},NULL,NULL,NULL,#{metaJson},NOW(6))
        """)
    void insertWithMeta(String room, long seq, String me, String nonce, String body, String metaJson);

    @Update("""
        UPDATE im_message
        SET body=#{body}, meta_json=#{metaJson}, revision=revision+1
        WHERE room_id=#{room} AND seq=#{seq} AND sender_id=#{senderId} AND NOT recalled
        """)
    int updateMemberMessageBodyAndMeta(
            @Param("room") String room,
            @Param("seq") long seq,
            @Param("senderId") String senderId,
            @Param("body") String body,
            @Param("metaJson") String metaJson);

    record OwnEditState(String richBody, int nextAttachmentIdx) {}

    @Select("SELECT rich_body, next_attachment_idx FROM im_message WHERE room_id=#{room} AND seq=#{seq} AND sender_id=#{me} AND NOT recalled AND NOT deleted")
    OwnEditState ownEditState(String room, long seq, String me);

    @Update("UPDATE im_message SET rich_body=#{html} WHERE room_id=#{room} AND seq=#{seq}")
    void setRichBody(String room, long seq, String html);

    @Update("UPDATE im_room SET last_seq=#{seq},updated_at=NOW(6) WHERE id=#{room}")
    void advance(String room, long seq);

    @Update("UPDATE im_room SET last_seq=#{seq} WHERE id=#{room}")
    void advanceSeqOnly(String room, long seq);

    record ExistingAttachment(int idx, String fileName, String mediaType, long bytes) {}

    @Select("""
        SELECT 0 AS idx, m.file_name, m.media_type, OCTET_LENGTH(f.payload) AS bytes
        FROM im_attachment f
        JOIN im_message m ON m.room_id=f.room_id AND m.seq=f.seq
        WHERE f.room_id=#{room} AND f.seq=#{seq}
        UNION ALL
        SELECT idx, file_name, media_type, OCTET_LENGTH(payload) AS bytes
        FROM im_message_attachment
        WHERE room_id=#{room} AND seq=#{seq}
        ORDER BY idx
        """)
    List<ExistingAttachment> existingAttachments(String room, long seq);

    @Update("UPDATE im_message SET file_name=#{name},media_type=#{type} WHERE room_id=#{room} AND seq=#{seq}")
    void setPrimaryFile(String room, long seq, String name, String type);

    @Update("UPDATE im_message SET file_name=NULL,media_type=NULL WHERE room_id=#{room} AND seq=#{seq}")
    void clearPrimaryFile(String room, long seq);

    @Delete("DELETE FROM im_attachment WHERE room_id=#{room} AND seq=#{seq}")
    void dropPrimaryAttachment(String room, long seq);

    @Delete("""
        <script>
        DELETE FROM im_message_attachment WHERE room_id=#{room} AND seq=#{seq} AND idx IN
        <foreach collection="indices" item="idx" open="(" close=")" separator=",">#{idx}</foreach>
        </script>
        """)
    void dropExtraAttachmentsByIndices(String room, long seq, List<Integer> indices);

    @Delete("""
        <script>
        DELETE FROM material_chat_reference WHERE room_id=#{room} AND seq=#{seq} AND idx IN
        <foreach collection="indices" item="idx" open="(" close=")" separator=",">#{idx}</foreach>
        </script>
        """)
    void dropMaterialChatReferences(String room, long seq, List<Integer> indices);

    @Update("""
        UPDATE im_message
        SET next_attachment_idx=CASE WHEN next_attachment_idx>#{nextIdx} THEN next_attachment_idx ELSE #{nextIdx} END
        WHERE room_id=#{room} AND seq=#{seq}
        """)
    void setNextAttachmentIdx(String room, long seq, int nextIdx);

    @Insert("INSERT INTO im_attachment(room_id,seq,payload) VALUES(#{room},#{seq},#{bytes})")
    void attach(String room, long seq, byte[] bytes);

    @Insert("""
        INSERT INTO im_message_attachment(room_id,seq,idx,file_name,media_type,payload)
        VALUES(#{room},#{seq},#{idx},#{fileName},#{mediaType},#{bytes})
        """)
    void attachExtra(String room, long seq, int idx, String fileName, String mediaType, byte[] bytes);

    @Select("""
        SELECT m.file_name,m.media_type,OCTET_LENGTH(f.payload) AS byte_size FROM im_attachment f
        JOIN im_message m ON m.room_id=f.room_id AND m.seq=f.seq
        JOIN im_room r ON r.id=m.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        WHERE f.room_id=#{room} AND f.seq=#{seq} AND f.seq>p.joined_seq AND NOT m.recalled AND NOT m.deleted
        """)
    AttachmentInfo attachmentInfo(String room, String me, long seq);

    @Select("""
        SELECT f.file_name,f.media_type,OCTET_LENGTH(f.payload) AS byte_size FROM im_message_attachment f
        JOIN im_message m ON m.room_id=f.room_id AND m.seq=f.seq
        JOIN im_room r ON r.id=m.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        WHERE f.room_id=#{room} AND f.seq=#{seq} AND f.idx=#{idx} AND f.seq>p.joined_seq AND NOT m.recalled AND NOT m.deleted
        """)
    AttachmentInfo attachmentExtraInfo(String room, String me, long seq, int idx);

    @Select("""
        SELECT SUBSTRING(f.payload, #{pos}, #{len}) AS bytes FROM im_attachment f
        JOIN im_message m ON m.room_id=f.room_id AND m.seq=f.seq
        JOIN im_room r ON r.id=m.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        WHERE f.room_id=#{room} AND f.seq=#{seq} AND f.seq>p.joined_seq AND NOT m.recalled AND NOT m.deleted
        """)
    Slice attachmentSlice(String room, String me, long seq, long pos, int len);

    @Select("""
        SELECT SUBSTRING(f.payload, #{pos}, #{len}) AS bytes FROM im_message_attachment f
        JOIN im_message m ON m.room_id=f.room_id AND m.seq=f.seq
        JOIN im_room r ON r.id=m.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        WHERE f.room_id=#{room} AND f.seq=#{seq} AND f.idx=#{idx} AND f.seq>p.joined_seq AND NOT m.recalled AND NOT m.deleted
        """)
    Slice attachmentExtraSlice(String room, String me, long seq, int idx, long pos, int len);

    @Select("""
        SELECT m.file_name,m.media_type,f.payload FROM im_attachment f
        JOIN im_message m ON m.room_id=f.room_id AND m.seq=f.seq
        JOIN im_room r ON r.id=m.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        WHERE f.room_id=#{room} AND f.seq=#{seq} AND f.seq>p.joined_seq AND NOT m.recalled AND NOT m.deleted
        """)
    Binary attachment(String room, String me, long seq);

    @Select("""
        SELECT f.file_name,f.media_type,f.payload FROM im_message_attachment f
        JOIN im_message m ON m.room_id=f.room_id AND m.seq=f.seq
        JOIN im_room r ON r.id=m.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        WHERE f.room_id=#{room} AND f.seq=#{seq} AND f.idx=#{idx} AND f.seq>p.joined_seq AND NOT m.recalled AND NOT m.deleted
        """)
    Binary attachmentExtra(String room, String me, long seq, int idx);

    @Update("""
        UPDATE im_message SET body=#{body},rich_body=NULL,revision=revision+1,recalled=#{recall},
          file_name=CASE WHEN #{recall} THEN NULL ELSE file_name END,media_type=CASE WHEN #{recall} THEN NULL ELSE media_type END,
          reply_seq=CASE WHEN #{recall} THEN NULL ELSE reply_seq END
        WHERE room_id=#{room} AND seq=#{seq} AND sender_id=#{me} AND NOT recalled AND NOT deleted AND revision=#{revision}
        """)
    int change(String room, long seq, String me, int revision, String body, boolean recall);

    @Delete("DELETE FROM im_message_attachment WHERE room_id=#{room} AND seq=#{seq}")
    void dropAllExtraAttachments(String room, long seq);

    default void dropMessageAttachments(String room, long seq) {
        dropPrimaryAttachment(room, seq);
        dropAllExtraAttachments(room, seq);
    }

    @Delete("DELETE FROM im_reaction WHERE room_id=#{room} AND seq=#{seq} AND (#{me} IS NULL OR member_id=#{me})")
    void clearReactions(String room, long seq, String me);

    @Delete("DELETE FROM im_reaction WHERE room_id=#{room} AND seq=#{seq} AND member_id=#{me} AND emoji=#{emoji}")
    int removeReaction(String room, long seq, String me, String emoji);

    @Select("SELECT EXISTS(SELECT 1 FROM im_reaction WHERE room_id=#{room} AND seq=#{seq} AND member_id=#{me} AND emoji=#{emoji})")
    boolean hasReaction(String room, long seq, String me, String emoji);

    @Select("SELECT COUNT(*) FROM im_reaction WHERE room_id=#{room} AND seq=#{seq} AND member_id=#{me}")
    int countOwnReactions(String room, long seq, String me);

    @Insert("""
        INSERT IGNORE INTO im_reaction(room_id,seq,member_id,emoji)
        SELECT room_id,seq,#{me},#{emoji} FROM im_message
        WHERE room_id=#{room} AND seq=#{seq} AND NOT recalled AND NOT deleted
        """)
    int react(String room, long seq, String me, String emoji);
    @Select("SELECT dissolved FROM im_room WHERE id=#{room}")
    boolean dissolved(String room);

    @Update("UPDATE im_room SET dissolved=TRUE WHERE id=#{room}")
    void dissolve(String room);

    @Delete("DELETE FROM im_participant WHERE room_id=#{room}")
    void removeParticipants(String room);

    @Update("""
        UPDATE im_participant SET flagged=COALESCE(#{flagged},flagged),label=COALESCE(#{label},label),
          manual_unread=COALESCE(#{unread},manual_unread),
          completed_seq=CASE WHEN #{completed} IS NULL THEN completed_seq WHEN #{completed} THEN #{seq} ELSE NULL END
        WHERE room_id=#{room} AND member_id=#{me}
        """)
    void organize(String room, String me, Boolean flagged, String label, Boolean unread, Boolean completed, long seq);

    record Bot(
            String id,
            String name,
            String description,
            String avatarColor,
            long avatarVersion,
            String botKind,
            String ownerMemberId,
            String ownerName,
            String orcaBotId,
            String preferredNodeId,
            String preferredNodeLabel,
            String invokePolicy,
            List<String> allowedMemberIds,
            boolean paused,
            boolean online,
            String onlineState,
            boolean canInvoke) {
        public Bot(String id, String name, String description, String avatarColor, long avatarVersion) {
            this(id, name, description, avatarColor, avatarVersion,
                    "webhook", null, null, null, null, null, "owner_only", null, false, false, null, false);
        }
    }

    record BotRow(
            String id,
            String name,
            String description,
            String avatarColor,
            long avatarVersion,
            String botKind,
            String ownerMemberId,
            String ownerName,
            String orcaBotId,
            String preferredNodeId,
            String invokePolicy,
            String allowedMemberIdsJson,
            boolean paused) {
        public Bot toWebhookBot() {
            return new Bot(id, name, description, avatarColor, avatarVersion);
        }
    }

    record SharedOrcaTwinRow(
            String id,
            String sourceRoomId,
            String sourceRoomTitle,
            boolean sourceDirect,
            boolean sourceDissolved,
            String sourceRoomKind,
            String name,
            String botKind,
            String ownerMemberId,
            String ownerName,
            String orcaBotId,
            String preferredNodeId,
            String invokePolicy,
            String allowedMemberIdsJson,
            boolean paused) {}

    record ReplyOrigin(long seq, String senderId, String botId, String botName, boolean recalled, boolean deleted, String metaJson) {
        @AutomapConstructor
        public ReplyOrigin(long seq, String senderId, String botId, String botName, boolean recalled, boolean deleted, String metaJson) {
            this.seq = seq;
            this.senderId = senderId;
            this.botId = botId;
            this.botName = botName;
            this.recalled = recalled;
            this.deleted = deleted;
            this.metaJson = metaJson;
        }

        public ReplyOrigin(long seq, String senderId, String botId, String botName, boolean recalled, String metaJson) {
            this(seq, senderId, botId, botName, recalled, false, metaJson);
        }
    }

    record BotSecret(String id, byte[] ciphertext, byte[] nonce) {}
    @Select("SELECT id,token_cipher AS ciphertext,token_nonce AS nonce FROM im_bot WHERE room_id=#{room} AND id=#{bot}")
    BotSecret botSecret(String room, String bot);
    @Update("UPDATE im_bot SET token_hash=#{hash},token_cipher=#{cipher},token_nonce=#{nonce} WHERE room_id=#{room} AND id=#{bot}")
    int setSecret(String room,String bot,String hash,byte[] cipher,byte[] nonce);
    @Update("""
        UPDATE im_room SET title=#{name},description=#{description},avatar_text=#{text},avatar_color=#{color},
        avatar_outline=#{outline},avatar_png=IF(#{changed},#{png},avatar_png),
        avatar_version=IF(#{changed},IF(#{png} IS NULL,0,avatar_version+1),avatar_version) WHERE id=#{room}
        """)
    void groupProfile(String room,String name,String description,String text,String color,boolean outline,boolean changed,byte[] png);
    @Update("""
        UPDATE im_bot SET name=#{name},description=#{description},avatar_color=#{color},
        avatar_png=IF(#{changed},#{png},avatar_png),
        avatar_version=IF(#{changed},IF(#{png} IS NULL,0,avatar_version+1),avatar_version)
        WHERE room_id=#{room} AND id=#{bot}
        """)
    int botProfile(String room,String bot,String name,String description,String color,boolean changed,byte[] png);
    @Update("""
        UPDATE im_bot SET name=#{name},description=#{description},avatar_color=#{color},
        avatar_png=CASE WHEN #{changed} THEN #{png} ELSE avatar_png END,
        avatar_version=CASE WHEN #{changed} THEN (CASE WHEN #{png} IS NULL THEN 0 ELSE avatar_version+1 END) ELSE avatar_version END,
        preferred_node_id=#{preferredNodeId},
        invoke_policy=#{invokePolicy},
        allowed_member_ids_json=#{allowedMemberIdsJson},
        paused=#{paused}
        WHERE room_id=#{room} AND id=#{bot} AND bot_kind='orca_twin' AND owner_member_id=#{ownerMemberId}
        """)
    int updateOrcaTwinBot(
            @Param("room") String room,
            @Param("bot") String bot,
            @Param("ownerMemberId") String ownerMemberId,
            @Param("name") String name,
            @Param("description") String description,
            @Param("color") String color,
            @Param("changed") boolean changed,
            @Param("png") byte[] png,
            @Param("preferredNodeId") String preferredNodeId,
            @Param("invokePolicy") String invokePolicy,
            @Param("allowedMemberIdsJson") String allowedMemberIdsJson,
            @Param("paused") boolean paused);
    @Select("SELECT avatar_png AS png FROM im_room WHERE id=#{room}")
    Avatar roomAvatar(String room);
    @Select("SELECT avatar_version FROM im_room WHERE id=#{room} AND avatar_png IS NOT NULL")
    Long roomAvatarVersion(String room);
    @Select("SELECT avatar_png AS png FROM im_bot WHERE room_id=#{room} AND id=#{bot}")
    Avatar botAvatar(String room,String bot);
    @Select("SELECT avatar_version FROM im_bot WHERE room_id=#{room} AND id=#{bot} AND avatar_png IS NOT NULL")
    Long botAvatarVersion(String room,String bot);
    record Hook(String id, String roomId, String name) {}

    @Select("SELECT id,name,description,avatar_color,avatar_version FROM im_bot WHERE room_id=#{room} ORDER BY name,id")
    List<Bot> bots(String room);

    @Select("""
        SELECT b.id, b.name, b.description, b.avatar_color, b.avatar_version,
               COALESCE(NULLIF(b.bot_kind, ''), 'webhook') AS bot_kind,
               b.owner_member_id, m.name AS owner_name, b.orca_bot_id,
               b.preferred_node_id, COALESCE(NULLIF(b.invoke_policy, ''), 'owner_only') AS invoke_policy,
               b.allowed_member_ids_json, b.paused
        FROM im_bot b
        LEFT JOIN member m ON m.id = b.owner_member_id
        WHERE b.room_id=#{room}
        ORDER BY CASE WHEN b.bot_kind='orca_twin' THEN 0 ELSE 1 END, b.name, b.id
        """)
    List<BotRow> botRows(String room);

    @Select("""
        SELECT b.id, b.name, b.description, b.avatar_color, b.avatar_version,
               COALESCE(NULLIF(b.bot_kind, ''), 'webhook') AS bot_kind,
               b.owner_member_id, m.name AS owner_name, b.orca_bot_id,
               b.preferred_node_id, COALESCE(NULLIF(b.invoke_policy, ''), 'owner_only') AS invoke_policy,
               b.allowed_member_ids_json, b.paused
        FROM im_bot b
        LEFT JOIN member m ON m.id = b.owner_member_id
        WHERE b.room_id=#{room} AND b.id=#{bot}
        """)
    BotRow botRow(String room, String bot);

    @Select("""
        SELECT b.id, b.name, b.description, b.avatar_color, b.avatar_version,
               COALESCE(NULLIF(b.bot_kind, ''), 'webhook') AS bot_kind,
               b.owner_member_id, m.name AS owner_name, b.orca_bot_id,
               b.preferred_node_id, COALESCE(NULLIF(b.invoke_policy, ''), 'owner_only') AS invoke_policy,
               b.allowed_member_ids_json, b.paused
        FROM im_bot b
        LEFT JOIN member m ON m.id = b.owner_member_id
        WHERE b.room_id=#{room} AND b.bot_kind='orca_twin'
        ORDER BY b.name, b.id
        """)
    List<BotRow> orcaTwinBotRows(String room);

    @Select("""
        SELECT b.id,
               b.room_id AS source_room_id,
               CASE
                 WHEN r.direct_key IS NOT NULL THEN COALESCE(
                   (SELECT pm.name FROM im_participant dp
                    JOIN member pm ON pm.id = dp.member_id
                    WHERE dp.room_id = r.id AND dp.member_id <> #{actor}
                    LIMIT 1), r.title)
                 ELSE r.title
               END AS source_room_title,
               r.direct_key IS NOT NULL AS source_direct,
               r.dissolved AS source_dissolved,
               r.room_kind AS source_room_kind,
               b.name,
               COALESCE(NULLIF(b.bot_kind, ''), 'webhook') AS bot_kind,
               b.owner_member_id,
               m.name AS owner_name,
               b.orca_bot_id,
               b.preferred_node_id,
               COALESCE(NULLIF(b.invoke_policy, ''), 'owner_only') AS invoke_policy,
               b.allowed_member_ids_json,
               b.paused
        FROM im_bot b
        JOIN im_room r ON r.id = b.room_id AND NOT r.dissolved AND r.room_kind <> 'topic'
        JOIN im_participant p ON p.room_id = b.room_id AND p.member_id = #{actor}
        JOIN im_participant op ON op.room_id = b.room_id AND op.member_id = b.owner_member_id
        LEFT JOIN member m ON m.id = b.owner_member_id
        WHERE b.bot_kind = 'orca_twin'
          AND b.owner_member_id IS NOT NULL
          AND b.owner_member_id <> #{actor}
        ORDER BY b.name, b.id
        """)
    List<SharedOrcaTwinRow> findSharedOrcaTwinsForMember(@Param("actor") String actor);

    @Select("""
        SELECT b.id,
               b.room_id AS source_room_id,
               r.title AS source_room_title,
               r.direct_key IS NOT NULL AS source_direct,
               r.dissolved AS source_dissolved,
               r.room_kind AS source_room_kind,
               b.name,
               COALESCE(NULLIF(b.bot_kind, ''), 'webhook') AS bot_kind,
               b.owner_member_id,
               m.name AS owner_name,
               b.orca_bot_id,
               b.preferred_node_id,
               COALESCE(NULLIF(b.invoke_policy, ''), 'owner_only') AS invoke_policy,
               b.allowed_member_ids_json,
               b.paused
        FROM im_bot b
        JOIN im_room r ON r.id = b.room_id
        LEFT JOIN member m ON m.id = b.owner_member_id
        WHERE b.id = #{groupBotId}
        """)
    SharedOrcaTwinRow findOrcaTwinById(@Param("groupBotId") String groupBotId);

    @Select("SELECT id,name,description,avatar_color,avatar_version FROM im_bot WHERE room_id=#{room} AND id=#{bot}")
    Bot bot(String room, String bot);

    @Insert("""
        INSERT INTO im_bot(id,room_id,name,description,avatar_color,avatar_version,avatar_png,token_hash,token_cipher,token_nonce)
        VALUES(#{bot.id},#{room},#{bot.name},#{bot.description},#{bot.avatarColor},#{bot.avatarVersion},#{png},#{hash},#{cipher},#{nonce})
        """)
    void addBot(String room, Bot bot, byte[] png, String hash, byte[] cipher, byte[] nonce);

    @Insert("""
        INSERT INTO im_bot(id,room_id,name,description,avatar_color,avatar_version,avatar_png,token_hash,token_cipher,token_nonce,
            bot_kind,owner_member_id,orca_bot_id,preferred_node_id,invoke_policy,allowed_member_ids_json,paused)
        VALUES(#{id},#{room},#{name},#{description},#{avatarColor},#{avatarVersion},#{png},#{hash},NULL,NULL,
            'orca_twin',#{ownerMemberId},#{orcaBotId},#{preferredNodeId},#{invokePolicy},#{allowedMemberIdsJson},#{paused})
        """)
    void addOrcaTwinBot(
            @Param("room") String room,
            @Param("id") String id,
            @Param("name") String name,
            @Param("description") String description,
            @Param("avatarColor") String avatarColor,
            @Param("avatarVersion") long avatarVersion,
            @Param("png") byte[] png,
            @Param("hash") String hash,
            @Param("ownerMemberId") String ownerMemberId,
            @Param("orcaBotId") String orcaBotId,
            @Param("preferredNodeId") String preferredNodeId,
            @Param("invokePolicy") String invokePolicy,
            @Param("allowedMemberIdsJson") String allowedMemberIdsJson,
            @Param("paused") boolean paused);

    @Delete("DELETE FROM im_bot WHERE room_id=#{room} AND id=#{id}")
    void removeBot(String room, String id);

    @Delete("DELETE FROM im_bot WHERE room_id=#{room}")
    void removeBots(String room);

    @Select("SELECT id,room_id,name FROM im_bot WHERE token_hash=#{hash} AND COALESCE(NULLIF(bot_kind,''),'webhook')='webhook'")
    Hook hook(String hash);

    @Select("SELECT last_seq FROM im_room WHERE id=#{room} AND NOT dissolved")
    Long lastSeq(String room);

    @Select("SELECT name FROM member WHERE id=#{memberId}")
    String memberName(String memberId);

    @Select("""
        SELECT seq, sender_id, bot_id, bot_name, recalled, deleted, meta_json
        FROM im_message
        WHERE room_id=#{room} AND seq=#{seq}
        """)
    ReplyOrigin messageReplyOrigin(String room, long seq);

    @Insert("""
        INSERT INTO im_message(room_id,seq,bot_id,bot_name,nonce,body,rich_body,created_at)
        VALUES(#{room},#{seq},#{bot},#{name},#{nonce},#{body},#{richBody},NOW(6))
        """)
    void insertNotification(String room, long seq, String bot, String name, String nonce, String body, String richBody);

    @Insert("""
        INSERT INTO im_message(room_id,seq,bot_id,bot_name,nonce,body,reply_seq,rich_body,created_at)
        VALUES(#{room},#{seq},#{bot},#{name},#{nonce},#{body},#{replySeq},NULL,NOW(6))
        """)
    void insertBotReply(String room, long seq, String bot, String name, String nonce, String body, Long replySeq);

    @Insert("""
        INSERT INTO im_message(room_id,seq,bot_id,bot_name,nonce,body,reply_seq,rich_body,thread_root_seq,created_at)
        VALUES(#{room},#{seq},#{bot},#{name},#{nonce},#{body},#{replySeq},NULL,#{threadRootSeq},NOW(6))
        """)
    void insertBotReplyInThread(
            @Param("room") String room,
            @Param("seq") long seq,
            @Param("bot") String bot,
            @Param("name") String name,
            @Param("nonce") String nonce,
            @Param("body") String body,
            @Param("replySeq") Long replySeq,
            @Param("threadRootSeq") Long threadRootSeq);

    @Insert("""
        INSERT INTO im_message(room_id,seq,bot_id,bot_name,nonce,body,reply_seq,rich_body,meta_json,created_at)
        VALUES(#{room},#{seq},#{bot},#{name},#{nonce},#{body},#{replySeq},NULL,#{metaJson},NOW(6))
        """)
    void insertBotReplyWithMeta(
            @Param("room") String room,
            @Param("seq") long seq,
            @Param("bot") String bot,
            @Param("name") String name,
            @Param("nonce") String nonce,
            @Param("body") String body,
            @Param("replySeq") Long replySeq,
            @Param("metaJson") String metaJson);

    @Insert("""
        INSERT INTO im_message(room_id,seq,bot_id,bot_name,nonce,body,reply_seq,rich_body,meta_json,thread_root_seq,created_at)
        VALUES(#{room},#{seq},#{bot},#{name},#{nonce},#{body},#{replySeq},NULL,#{metaJson},#{threadRootSeq},NOW(6))
        """)
    void insertBotReplyWithMetaInThread(
            @Param("room") String room,
            @Param("seq") long seq,
            @Param("bot") String bot,
            @Param("name") String name,
            @Param("nonce") String nonce,
            @Param("body") String body,
            @Param("replySeq") Long replySeq,
            @Param("metaJson") String metaJson,
            @Param("threadRootSeq") Long threadRootSeq);

    @Update("""
        UPDATE im_message
        SET body=#{body}, rich_body=NULL, revision=revision+1
        WHERE room_id=#{room} AND seq=#{seq} AND sender_id IS NULL AND bot_id=#{bot} AND NOT recalled AND NOT deleted
        """)
    int updateBotMessageBody(String room, long seq, String bot, String body);

    @Update("""
        UPDATE im_message
        SET body=#{body}, rich_body=NULL, meta_json=#{metaJson}, revision=revision+1
        WHERE room_id=#{room} AND seq=#{seq} AND sender_id IS NULL AND bot_id=#{bot} AND NOT recalled AND NOT deleted
        """)
    int updateBotMessageBodyAndMeta(
            @Param("room") String room,
            @Param("seq") long seq,
            @Param("bot") String bot,
            @Param("body") String body,
            @Param("metaJson") String metaJson);
    @Insert("""
        INSERT INTO im_avatar(member_id,version,png) VALUES(#{me},1,#{png})
        ON DUPLICATE KEY UPDATE version=version+1,png=#{png}
        """)
    void setAvatar(String me, byte[] png);

    @Select("SELECT version FROM im_avatar WHERE member_id=#{me}")
    Long avatarVersion(String me);

    @Select("""
        SELECT version FROM im_avatar WHERE member_id=#{member} AND (member_id=#{me} OR EXISTS (
          SELECT 1 FROM im_participant a JOIN im_participant b ON a.room_id=b.room_id
          WHERE a.member_id=#{me} AND b.member_id=#{member}))
        """)
    Long memberAvatarVersion(String me, String member);

    @Select("""
        SELECT png FROM im_avatar WHERE member_id=#{member} AND (member_id=#{me} OR EXISTS (
          SELECT 1 FROM im_participant a JOIN im_participant b ON a.room_id=b.room_id
          WHERE a.member_id=#{me} AND b.member_id=#{member}))
        """)
    Avatar avatar(String me, String member);
    record Avatar(byte[] png) {}
    record GroupLink(String id, String title, String url, boolean document) {}
    @Select("SELECT id,title,url,document FROM im_group_link WHERE room_id=#{room} ORDER BY created_at,id")
    List<GroupLink> links(String room);
    @Insert("INSERT INTO im_group_link(id,room_id,title,url,document,created_at) VALUES(#{link.id},#{room},#{link.title},#{link.url},#{link.document},NOW(6))")
    void addLink(String room,GroupLink link);
    @Delete("DELETE FROM im_group_link WHERE room_id=#{room} AND id=#{id}")
    void removeLink(String room,String id);
    @Select("SELECT announcement FROM im_room WHERE id=#{room}")
    String announcement(String room);
    @Update("UPDATE im_room SET announcement=#{text} WHERE id=#{room}")
    void setAnnouncement(String room,String text);
    @Insert("""
        INSERT INTO im_message_pin(room_id,seq)
        SELECT room_id,seq FROM im_message WHERE room_id=#{room} AND seq=#{seq} AND NOT recalled AND NOT deleted
        ON DUPLICATE KEY UPDATE seq=im_message_pin.seq
        """)
    void pinMessage(String room,long seq);
    @Delete("DELETE FROM im_message_pin WHERE room_id=#{room} AND seq=#{seq}")
    void unpinMessage(String room,long seq);

    record Entry(long seq,String author,String body,String fileName,String mediaType,Integer fileIdx) {}
    @Select("""
        SELECT m.seq,COALESCE(m.bot_name,a.name) AS author,m.body,
          COALESCE(m.file_name,(SELECT f.file_name FROM im_message_attachment f
                                WHERE f.room_id=m.room_id AND f.seq=m.seq ORDER BY f.idx LIMIT 1)) AS file_name,
          COALESCE(m.media_type,(SELECT f.media_type FROM im_message_attachment f
                                 WHERE f.room_id=m.room_id AND f.seq=m.seq ORDER BY f.idx LIMIT 1)) AS media_type,
          CASE WHEN m.file_name IS NOT NULL THEN 0
               ELSE (SELECT f.idx FROM im_message_attachment f
                     WHERE f.room_id=m.room_id AND f.seq=m.seq ORDER BY f.idx LIMIT 1) END AS file_idx
        FROM im_message m
        JOIN im_participant p ON p.room_id=m.room_id AND p.member_id=#{me}
        LEFT JOIN member a ON a.id=m.sender_id
        LEFT JOIN im_message_pin pin ON pin.room_id=m.room_id AND pin.seq=m.seq
        WHERE m.room_id=#{room} AND m.seq>p.joined_seq AND m.seq<#{before} AND m.thread_root_seq IS NULL AND NOT m.recalled AND NOT m.deleted
        AND ((#{pins}=TRUE AND pin.seq IS NOT NULL) OR (#{pins}=FALSE AND (m.file_name IS NOT NULL
             OR EXISTS (SELECT 1 FROM im_message_attachment f WHERE f.room_id=m.room_id AND f.seq=m.seq))))
        ORDER BY m.seq DESC LIMIT 60
        """)
    List<Entry> entries(String room,String me,boolean pins,long before);

    @Select("""
        SELECT p.member_id
        FROM im_participant p
        JOIN im_room r ON r.id = p.room_id AND NOT r.dissolved
        WHERE p.room_id = #{room}
        ORDER BY p.member_id
        """)
    List<String> roomActiveParticipants(@Param("room") String room);

    record MentionMember(String memberId, String name) {}

    @Select("""
        SELECT p.member_id AS memberId, m.name AS name
        FROM im_participant p
        JOIN member m ON m.id = p.member_id
        WHERE p.room_id = #{room}
        """)
    List<MentionMember> roomMentionMembers(@Param("room") String room);

    @Select("""
        SELECT p.member_id
        FROM im_participant p
        JOIN im_room r ON r.id = p.room_id AND NOT r.dissolved
        WHERE p.room_id = #{room} AND p.joined_seq < #{minSeq}
        ORDER BY p.member_id
        """)
    List<String> roomActiveParticipantsForSeq(@Param("room") String room, @Param("minSeq") long minSeq);

    @Select("SELECT EXISTS(SELECT 1 FROM im_message WHERE room_id = #{room} AND seq = #{seq} AND NOT recalled AND NOT deleted)")
    boolean isActiveMessage(@Param("room") String room, @Param("seq") long seq);

    @Select("""
        <script>
        SELECT COUNT(*) FROM im_message
        WHERE room_id = #{room} AND NOT recalled AND NOT deleted AND seq IN
        <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
        </script>
        """)
    int countActiveMessages(@Param("room") String room, @Param("seqs") java.util.Collection<Long> seqs);

    record DeleteCandidate(long seq, boolean deleted, Long threadRootSeq) {
        @AutomapConstructor
        public DeleteCandidate(long seq, boolean deleted, Long threadRootSeq) {
            this.seq = seq;
            this.deleted = deleted;
            this.threadRootSeq = threadRootSeq;
        }
        public DeleteCandidate(long seq, boolean deleted) {
            this(seq, deleted, null);
        }
    }

    @Select("""
        <script>
        SELECT seq, deleted, thread_root_seq FROM im_message
        WHERE room_id = #{room} AND seq IN
        <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
        ORDER BY seq ASC
        </script>
        """)
    List<DeleteCandidate> findDeleteCandidates(@Param("room") String room, @Param("seqs") java.util.Collection<Long> seqs);

    @Update("""
        <script>
        UPDATE im_message
        SET deleted = TRUE, deleted_at = NOW(6), deleted_by = #{me}, revision = revision + 1
        WHERE room_id = #{room} AND NOT deleted AND seq IN
        <foreach collection="seqs" item="seq" open="(" close=")" separator=",">#{seq}</foreach>
        </script>
        """)
    int softDeleteMessages(@Param("room") String room, @Param("me") String me, @Param("seqs") java.util.Collection<Long> seqs);

    @Select("""
        SELECT COALESCE(MAX(seq), #{joinedSeq}) FROM im_message
        WHERE room_id = #{room} AND seq > #{joinedSeq} AND NOT deleted
        """)
    long latestVisibleSeq(@Param("room") String room, @Param("joinedSeq") long joinedSeq);

    @Select("SELECT EXISTS(SELECT 1 FROM im_message WHERE room_id = #{room} AND seq = #{seq} AND deleted)")
    boolean isMessageDeleted(@Param("room") String room, @Param("seq") long seq);

    // ==================== chat-branch-v2: 分支收件箱、已读游标与完成/归档 ====================

    record InboxThreadStamp(
            long stateCount,
            long sumLastSeq,
            long sumReplyCount,
            LocalDateTime maxStateUpdatedAt,
            long titleLenSum,
            long partCount,
            long sumReadSeq,
            long sumCompletedSeq,
            long flagsSum,
            LocalDateTime maxPartUpdatedAt) {}

    @Select("""
        SELECT COUNT(ts.root_seq) AS state_count,
               COALESCE(SUM(ts.last_seq), 0) AS sum_last_seq,
               COALESCE(SUM(ts.reply_count), 0) AS sum_reply_count,
               MAX(ts.updated_at) AS max_state_updated_at,
               COALESCE(SUM(CHAR_LENGTH(COALESCE(ts.title, '')) + CHAR_LENGTH(COALESCE(ts.last_preview, ''))), 0) AS title_len_sum,
               COUNT(tp.member_id) AS part_count,
               COALESCE(SUM(COALESCE(tp.read_seq, 0)), 0) AS sum_read_seq,
               COALESCE(SUM(COALESCE(tp.completed_seq, 0)), 0) AS sum_completed_seq,
               COALESCE(SUM(
                   (CASE WHEN tp.archived THEN 1 ELSE 0 END)
                 + (CASE WHEN tp.pinned THEN 2 ELSE 0 END)
                 + (CASE WHEN tp.muted THEN 4 ELSE 0 END)
                 + (CASE WHEN tp.flagged THEN 8 ELSE 0 END)
                 + (CASE WHEN tp.manual_unread THEN 16 ELSE 0 END)
               ), 0) AS flags_sum,
               MAX(tp.updated_at) AS max_part_updated_at
        FROM im_participant p
        JOIN im_room r ON r.id=p.room_id AND NOT r.dissolved AND r.room_kind<>'topic'
        JOIN im_thread_state ts ON ts.room_id=p.room_id AND ts.root_seq>p.joined_seq
        LEFT JOIN im_thread_participant tp
          ON tp.room_id=ts.room_id AND tp.root_seq=ts.root_seq AND tp.member_id=p.member_id
        WHERE p.member_id=#{me}
        """)
    InboxThreadStamp inboxThreadStamp(@Param("me") String me);

    record ThreadStateAgg(
            long lastSeq,
            int replyCount,
            String lastSenderId,
            String lastPreview,
            LocalDateTime updatedAt) {}

    @Select("""
        SELECT agg.last_seq,
               agg.reply_count,
               COALESCE(lm.sender_id, CASE WHEN lm.bot_id IS NOT NULL THEN CONCAT('bot:', lm.bot_id) ELSE NULL END) AS last_sender_id,
               CASE
                   WHEN lm.media_type LIKE 'image/%' THEN COALESCE(NULLIF(LEFT(lm.body, 160), ''), '[图片]')
                   WHEN lm.file_name IS NOT NULL THEN COALESCE(NULLIF(LEFT(lm.body, 160), ''), LEFT(lm.file_name, 160))
                   ELSE LEFT(COALESCE(lm.body, ''), 160)
               END AS last_preview,
               lm.created_at AS updated_at
        FROM (
            SELECT MAX(seq) AS last_seq, COUNT(*) AS reply_count
            FROM im_message
            WHERE room_id=#{room} AND thread_root_seq=#{rootSeq} AND NOT deleted AND NOT recalled
        ) agg
        JOIN im_message lm ON lm.room_id=#{room} AND lm.seq=agg.last_seq
        """)
    ThreadStateAgg computeThreadStateAgg(@Param("room") String room, @Param("rootSeq") long rootSeq);

    @Insert("""
        INSERT INTO im_thread_state(room_id, root_seq, title, last_seq, reply_count, last_sender_id, last_preview, updated_at)
        VALUES(#{room}, #{rootSeq}, NULL, #{lastSeq}, #{replyCount}, #{lastSenderId}, #{lastPreview}, #{updatedAt})
        ON DUPLICATE KEY UPDATE
            last_seq=#{lastSeq},
            reply_count=#{replyCount},
            last_sender_id=#{lastSenderId},
            last_preview=#{lastPreview},
            updated_at=#{updatedAt}
        """)
    void upsertThreadState(
            @Param("room") String room,
            @Param("rootSeq") long rootSeq,
            @Param("lastSeq") long lastSeq,
            @Param("replyCount") int replyCount,
            @Param("lastSenderId") String lastSenderId,
            @Param("lastPreview") String lastPreview,
            @Param("updatedAt") LocalDateTime updatedAt);

    @Update("""
        UPDATE im_thread_state
        SET last_seq=0, reply_count=0, last_sender_id=NULL, last_preview='', updated_at=NOW(6)
        WHERE room_id=#{room} AND root_seq=#{rootSeq}
        """)
    void resetThreadStateEmpty(@Param("room") String room, @Param("rootSeq") long rootSeq);

    @Insert("""
        INSERT INTO im_thread_state(room_id, root_seq, title, last_seq, reply_count, last_sender_id, last_preview, updated_at)
        VALUES(#{room}, #{rootSeq}, #{title}, 0, 0, NULL, '', NOW(6))
        ON DUPLICATE KEY UPDATE title=#{title}, updated_at=NOW(6)
        """)
    void upsertThreadTitle(@Param("room") String room, @Param("rootSeq") long rootSeq, @Param("title") String title);

    @Select("SELECT title FROM im_thread_state WHERE room_id=#{room} AND root_seq=#{rootSeq}")
    String threadStateTitle(@Param("room") String room, @Param("rootSeq") long rootSeq);

    record ThreadStateRow(
            String roomId,
            long rootSeq,
            String title,
            long lastSeq,
            int replyCount,
            String lastSenderId,
            String lastPreview,
            LocalDateTime updatedAt) {}

    @Select("""
        SELECT room_id, root_seq, title, last_seq, reply_count, last_sender_id, last_preview, updated_at
        FROM im_thread_state
        WHERE room_id=#{room} AND root_seq=#{rootSeq}
        """)
    ThreadStateRow threadState(@Param("room") String room, @Param("rootSeq") long rootSeq);

    record ThreadParticipantState(
            String roomId,
            long rootSeq,
            String memberId,
            long readSeq,
            Long completedSeq,
            boolean archived,
            boolean pinned,
            boolean muted,
            boolean flagged,
            boolean manualUnread) {}

    @Select("""
        SELECT room_id, root_seq, member_id, read_seq, completed_seq, archived, pinned, muted, flagged, manual_unread
        FROM im_thread_participant
        WHERE room_id=#{room} AND root_seq=#{rootSeq} AND member_id=#{me}
        """)
    ThreadParticipantState threadParticipantState(
            @Param("room") String room, @Param("rootSeq") long rootSeq, @Param("me") String me);

    @Select("""
        <script>
        SELECT room_id, root_seq, member_id, read_seq, completed_seq, archived, pinned, muted, flagged, manual_unread
        FROM im_thread_participant
        WHERE room_id=#{room} AND member_id=#{me} AND root_seq IN
        <foreach collection="rootSeqs" item="rootSeq" open="(" close=")" separator=",">#{rootSeq}</foreach>
        </script>
        """)
    List<ThreadParticipantState> threadParticipantStatesForRoots(
            @Param("room") String room, @Param("me") String me, @Param("rootSeqs") java.util.Collection<Long> rootSeqs);

    @Insert("""
        INSERT INTO im_thread_participant(
            room_id, root_seq, member_id, read_seq, completed_seq, archived, pinned, muted, flagged, manual_unread, updated_at
        )
        VALUES(#{room}, #{rootSeq}, #{me}, #{seq}, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, NOW(6))
        ON DUPLICATE KEY UPDATE
            read_seq=GREATEST(read_seq, #{seq}),
            manual_unread=FALSE,
            updated_at=NOW(6)
        """)
    void upsertThreadRead(
            @Param("room") String room, @Param("rootSeq") long rootSeq, @Param("me") String me, @Param("seq") long seq);

    @Insert("""
        INSERT INTO im_thread_participant(
            room_id, root_seq, member_id, read_seq, completed_seq, archived, pinned, muted, flagged, manual_unread, updated_at
        )
        VALUES(
            #{room}, #{rootSeq}, #{me},
            #{readSeq},
            #{insertCompletedSeq},
            COALESCE(#{archived}, FALSE),
            COALESCE(#{pinned}, FALSE),
            COALESCE(#{muted}, FALSE),
            COALESCE(#{flagged}, FALSE),
            COALESCE(#{manualUnread}, FALSE),
            NOW(6)
        )
        ON DUPLICATE KEY UPDATE
            read_seq=GREATEST(read_seq, #{readSeq}),
            completed_seq=CASE
                WHEN #{completed} IS NULL THEN completed_seq
                WHEN #{completed} THEN #{completedSeq}
                ELSE NULL
            END,
            archived=COALESCE(#{archived}, archived),
            pinned=COALESCE(#{pinned}, pinned),
            muted=COALESCE(#{muted}, muted),
            flagged=COALESCE(#{flagged}, flagged),
            manual_unread=COALESCE(#{manualUnread}, manual_unread),
            updated_at=NOW(6)
        """)
    void upsertThreadOrganization(
            @Param("room") String room,
            @Param("rootSeq") long rootSeq,
            @Param("me") String me,
            @Param("readSeq") long readSeq,
            @Param("completed") Boolean completed,
            @Param("completedSeq") long completedSeq,
            @Param("insertCompletedSeq") Long insertCompletedSeq,
            @Param("archived") Boolean archived,
            @Param("pinned") Boolean pinned,
            @Param("muted") Boolean muted,
            @Param("flagged") Boolean flagged,
            @Param("manualUnread") Boolean manualUnread);

    record ThreadParticipantReadRow(
            String memberId,
            String name,
            long joinedSeq,
            long readSeq) {}

    @Select("""
        SELECT p.member_id,
               COALESCE(m.name, p.member_id) AS name,
               p.joined_seq,
               COALESCE(tp.read_seq, p.joined_seq) AS read_seq
        FROM im_participant p
        JOIN member m ON m.id = p.member_id
        LEFT JOIN im_thread_participant tp
          ON tp.room_id = p.room_id AND tp.root_seq = #{rootSeq} AND tp.member_id = p.member_id
        WHERE p.room_id = #{room}
          AND p.joined_seq < #{rootSeq}
        ORDER BY m.id
        """)
    List<ThreadParticipantReadRow> threadParticipantReads(@Param("room") String room, @Param("rootSeq") long rootSeq);

    record ThreadReplyParticipantHint(String senderId, String body) {}

    @Select("""
        SELECT sender_id, body
        FROM im_message
        WHERE room_id = #{room}
          AND thread_root_seq = #{rootSeq}
          AND seq > #{joinedSeq}
          AND NOT deleted
          AND NOT recalled
        ORDER BY seq ASC
        """)
    List<ThreadReplyParticipantHint> threadReplyParticipantHints(
            @Param("room") String room, @Param("rootSeq") long rootSeq, @Param("joinedSeq") long joinedSeq);

    record ThreadInboxRow(
            String roomId,
            String roomTitle,
            boolean roomDirect,
            long joinedSeq,
            long rootSeq,
            String rootSenderId,
            String rootBotId,
            String rootAuthor,
            String rootPreview,
            String rootMetaJson,
            String title,
            long lastSeq,
            int replyCount,
            String lastSenderId,
            String latestSenderName,
            String latestPreview,
            LocalDateTime updatedAt,
            long readSeq,
            long unread,
            boolean manualUnread,
            boolean pinned,
            boolean muted,
            boolean flagged,
            boolean completed,
            boolean archived,
            boolean repliedByMe) {}

    @Select("""
        SELECT ts.room_id,
               r.title AS room_title,
               (r.direct_key IS NOT NULL) AS room_direct,
               p.joined_seq,
               ts.root_seq,
               root.sender_id AS root_sender_id,
               root.bot_id AS root_bot_id,
               COALESCE(root.bot_name, ra.name, '成员') AS root_author,
               CASE
                   WHEN root.media_type LIKE 'image/%' THEN COALESCE(NULLIF(LEFT(root.body, 120), ''), '[图片]')
                   WHEN root.file_name IS NOT NULL THEN COALESCE(NULLIF(LEFT(root.body, 120), ''), LEFT(root.file_name, 120))
                   ELSE LEFT(COALESCE(root.body, ''), 120)
               END AS root_preview,
               root.meta_json AS root_meta_json,
               ts.title,
               ts.last_seq,
               ts.reply_count,
               ts.last_sender_id,
               COALESCE(lm.bot_name, lma.name, '成员') AS latest_sender_name,
               ts.last_preview AS latest_preview,
               ts.updated_at,
               COALESCE(tp.read_seq, p.joined_seq) AS read_seq,
               COALESCE((
                   SELECT COUNT(*)
                   FROM im_message um
                   WHERE um.room_id = ts.room_id
                     AND um.thread_root_seq = ts.root_seq
                     AND um.seq > COALESCE(tp.read_seq, p.joined_seq)
                     AND (um.sender_id IS NULL OR um.sender_id <> #{me})
                     AND NOT um.recalled
                     AND NOT um.deleted
               ), 0) AS unread,
               COALESCE(tp.manual_unread, FALSE) AS manual_unread,
               COALESCE(tp.pinned, FALSE) AS pinned,
               COALESCE(tp.muted, FALSE) AS muted,
               COALESCE(tp.flagged, FALSE) AS flagged,
               COALESCE(tp.completed_seq >= ts.last_seq, FALSE) AS completed,
               COALESCE(tp.archived, FALSE) AS archived,
               EXISTS(
                   SELECT 1
                   FROM im_message rm
                   WHERE rm.room_id = ts.room_id
                     AND rm.thread_root_seq = ts.root_seq
                     AND rm.sender_id = #{me}
                     AND rm.seq > p.joined_seq
                     AND NOT rm.recalled
                     AND NOT rm.deleted
               ) AS replied_by_me
        FROM im_participant p
        JOIN im_room r ON r.id = p.room_id AND NOT r.dissolved AND r.room_kind <> 'topic'
        JOIN im_thread_state ts ON ts.room_id = p.room_id AND ts.root_seq > p.joined_seq AND ts.reply_count >= 1
        JOIN im_message root ON root.room_id = ts.room_id AND root.seq = ts.root_seq AND NOT root.deleted AND NOT root.recalled
        LEFT JOIN member ra ON ra.id = root.sender_id
        LEFT JOIN im_message lm ON lm.room_id = ts.room_id AND lm.seq = ts.last_seq
        LEFT JOIN member lma ON lma.id = lm.sender_id
        LEFT JOIN im_thread_participant tp
          ON tp.room_id = ts.room_id AND tp.root_seq = ts.root_seq AND tp.member_id = p.member_id
        WHERE p.member_id = #{me}
        ORDER BY COALESCE(tp.pinned, FALSE) DESC, ts.updated_at DESC, ts.room_id ASC, ts.root_seq DESC
        """)
    List<ThreadInboxRow> inboxThreadRows(@Param("me") String me);

    record ThreadInboxReplyRow(
            long seq,
            long threadRootSeq,
            String senderId,
            String botId,
            String botName,
            String body,
            String metaJson) {}

    @Select("""
        <script>
        SELECT seq, thread_root_seq, sender_id, bot_id, bot_name, body, meta_json
        FROM im_message
        WHERE room_id = #{room}
          AND seq &gt; #{joinedSeq}
          AND NOT deleted
          AND NOT recalled
          AND thread_root_seq IN
          <foreach collection="rootSeqs" item="rootSeq" open="(" close=")" separator=",">#{rootSeq}</foreach>
        ORDER BY seq ASC
        </script>
        """)
    List<ThreadInboxReplyRow> threadInboxRepliesForRoots(
            @Param("room") String room,
            @Param("joinedSeq") long joinedSeq,
            @Param("rootSeqs") java.util.Collection<Long> rootSeqs);
}
