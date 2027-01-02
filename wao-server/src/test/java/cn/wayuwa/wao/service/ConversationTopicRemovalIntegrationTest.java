package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.controller.ConversationController;
import cn.wayuwa.wao.dto.ChatAskAiDtos;
import cn.wayuwa.wao.mapper.CallMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.IPhonePushMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 聊天话题下线回归测试：
 * 1) 历史 room_kind='topic' 房间从 /api/conversations、未读数、people、pendingUrgent、mentions、documents、access() 与 iPhone 推送角标中彻底隐藏；
 * 2) 历史 im_message_conversion(kind='topic') 含 label 时只读投影为 kind='orca'(succeeded)，同消息已有真实 orca 记录时不重复，纯人类话题忽略，且禁止新建 kind='topic'；
 * 3) /api/conversations/filters/topics 与 discussions 兼容返回空列表，不报 400。
 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:topicremoval;DB_CLOSE_DELAY=-1;MODE=MySQL")
class ConversationTopicRemovalIntegrationTest {

    @Autowired private JdbcTemplate jdbc;
    @Autowired private ConversationService conversationService;
    @Autowired private ConversationConversionService conversionService;
    @Autowired private ConversationMapper conversationMapper;
    @Autowired private IPhonePushMapper pushMapper;
    @Autowired private ChatAskAiService chatAskAiService;
    @Autowired private ConversationCallService conversationCallService;
    @Autowired private CallMapper callMapper;
    @Autowired private MemberOrcaRelayMapper orcaRelayMapper;
    @Autowired private MaterialChatService materialChatService;
    @Autowired private ConversationImageMaterializeService imageMaterializeService;

    @BeforeEach
    void setupSchema() {
        jdbc.execute("DROP ALL OBJECTS");
        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("CREATE TABLE account (id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32) NOT NULL, status VARCHAR(16) NOT NULL DEFAULT 'ACTIVE')");
        jdbc.execute("CREATE TABLE SPRING_SESSION (PRIMARY_ID VARCHAR(64) PRIMARY KEY, SESSION_ID VARCHAR(64), PRINCIPAL_NAME VARCHAR(32), EXPIRY_TIME BIGINT)");
        jdbc.execute("CREATE TABLE im_iphone_push (session_pk VARCHAR(64) PRIMARY KEY, token_hash VARCHAR(64), ciphertext VARBINARY(256), nonce VARBINARY(32), binding VARCHAR(64), topic VARCHAR(128), environment VARCHAR(32))");
        jdbc.execute("CREATE TABLE kb (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), icon VARCHAR(64), color VARCHAR(16), project_id VARCHAR(32), auto BOOLEAN DEFAULT FALSE, notes BOOLEAN DEFAULT FALSE, description VARCHAR(256), group_id VARCHAR(32), perm VARCHAR(64), ord INT DEFAULT 0, directory_json TEXT, owner_id VARCHAR(32), deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32))");
        jdbc.execute("CREATE TABLE doc (id VARCHAR(32) PRIMARY KEY, kb_id VARCHAR(32), folder_id VARCHAR(32), title VARCHAR(256), author_id VARCHAR(32), auto BOOLEAN DEFAULT FALSE, system_generated BOOLEAN DEFAULT FALSE, auto_polish_disabled BOOLEAN DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32), cascade_del BOOLEAN DEFAULT FALSE, archived_at TIMESTAMP NULL, archived_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, rev INT DEFAULT 1, ord INT DEFAULT 0)");
        jdbc.execute("CREATE TABLE project (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), area VARCHAR(32), status VARCHAR(16), health VARCHAR(16), progress INT DEFAULT 0, owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), visibility VARCHAR(64), updated_label VARCHAR(32), goal VARCHAR(512), detail_json TEXT)");
        jdbc.execute("CREATE TABLE task (id VARCHAR(32) PRIMARY KEY, title VARCHAR(256), project_id VARCHAR(32), status VARCHAR(16), pr CHAR(2), owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), waiting VARCHAR(64), description TEXT, detail_json TEXT, created_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, completed_at TIMESTAMP, parent_task_id VARCHAR(32), sort_order INT NULL)");
        jdbc.execute("CREATE TABLE task_member_access (task_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, granted_by VARCHAR(32) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (task_id, member_id))");
        jdbc.execute("""
                CREATE TABLE im_room (
                    id VARCHAR(32) PRIMARY KEY, room_kind VARCHAR(16) NOT NULL DEFAULT 'group',
                    direct_key VARCHAR(64) UNIQUE, title VARCHAR(80) NOT NULL,
                    owner_id VARCHAR(32) NOT NULL, last_seq BIGINT NOT NULL DEFAULT 0, updated_at TIMESTAMP NOT NULL,
                    dissolved BOOLEAN NOT NULL DEFAULT FALSE, description VARCHAR(256) DEFAULT '',
                    avatar_text VARCHAR(12) DEFAULT '', avatar_color VARCHAR(7) DEFAULT '#4358d6',
                    avatar_outline BOOLEAN NOT NULL DEFAULT FALSE, avatar_version BIGINT NOT NULL DEFAULT 0
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_participant (
                    room_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL,
                    joined_seq BIGINT NOT NULL, read_seq BIGINT NOT NULL,
                    pinned BOOLEAN NOT NULL DEFAULT FALSE, muted BOOLEAN NOT NULL DEFAULT FALSE,
                    flagged BOOLEAN NOT NULL DEFAULT FALSE, label VARCHAR(40) DEFAULT '',
                    manual_unread BOOLEAN NOT NULL DEFAULT FALSE, completed_seq BIGINT NULL,
                    group_admin BOOLEAN NOT NULL DEFAULT FALSE, last_water_at BIGINT NOT NULL DEFAULT 0,
                    last_ready_at BIGINT NULL DEFAULT NULL,
                    last_offline_at BIGINT NULL DEFAULT NULL,
                    last_meditate_at BIGINT NULL DEFAULT NULL,
                    meditate_day VARCHAR(10) NULL DEFAULT NULL,
                    meditate_count INT NOT NULL DEFAULT 0,
                    PRIMARY KEY (room_id, member_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_message (
                    room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, sender_id VARCHAR(32) NULL,
                    bot_id VARCHAR(32) NULL, bot_name VARCHAR(64) NULL, nonce VARCHAR(64) NOT NULL,
                    body TEXT NOT NULL, reply_seq BIGINT NULL, file_name VARCHAR(255) NULL,
                    media_type VARCHAR(64) NULL, created_at TIMESTAMP NOT NULL,
                    revision INT NOT NULL DEFAULT 0, recalled BOOLEAN NOT NULL DEFAULT FALSE,
                    rich_body CLOB NULL, task_comment_task_id VARCHAR(32) NULL,
                    task_comment_sub_id VARCHAR(64) NULL, task_comment_id VARCHAR(64) NULL,
                    next_attachment_idx INT NOT NULL DEFAULT 0,
                    meta_json TEXT NULL,
                    deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL,
                    thread_root_seq BIGINT NULL, PRIMARY KEY (room_id, seq)
                )
                """);
        jdbc.execute("CREATE TABLE im_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY (room_id, seq))");
        jdbc.execute("CREATE TABLE im_message_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, file_name VARCHAR(255), media_type VARCHAR(64), payload BLOB, PRIMARY KEY (room_id, seq, idx))");
        jdbc.execute("CREATE TABLE im_reaction (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, emoji VARCHAR(128) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (room_id, seq, member_id, emoji))");
        jdbc.execute("CREATE TABLE im_urgent_recipient (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, acknowledged_at TIMESTAMP NULL, PRIMARY KEY (room_id, seq, member_id))");
        jdbc.execute("CREATE TABLE im_group_link (id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, title VARCHAR(80), url VARCHAR(2000), document BOOLEAN DEFAULT FALSE, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)");
        jdbc.execute("CREATE TABLE im_avatar (member_id VARCHAR(32) PRIMARY KEY, version BIGINT NOT NULL DEFAULT 1, png BLOB)");
        jdbc.execute("CREATE TABLE im_member_client (member_id VARCHAR(32) PRIMARY KEY, client_version VARCHAR(64), client_platform VARCHAR(16), updated_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE im_call_peer (room_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, endpoint VARCHAR(64) NOT NULL, video BOOLEAN NOT NULL DEFAULT FALSE, expires_at TIMESTAMP NOT NULL)");
        jdbc.execute("CREATE TABLE im_thread_state (room_id VARCHAR(32) NOT NULL, root_seq BIGINT NOT NULL, title VARCHAR(80) NULL, last_seq BIGINT NOT NULL DEFAULT 0, reply_count INT NOT NULL DEFAULT 0, last_sender_id VARCHAR(64) NULL, last_preview VARCHAR(160) NOT NULL DEFAULT '', updated_at TIMESTAMP NOT NULL, PRIMARY KEY (room_id, root_seq))");
        jdbc.execute("CREATE TABLE im_thread_participant (room_id VARCHAR(32) NOT NULL, root_seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, read_seq BIGINT NOT NULL DEFAULT 0, completed_seq BIGINT NULL, archived BOOLEAN NOT NULL DEFAULT FALSE, pinned BOOLEAN NOT NULL DEFAULT FALSE, muted BOOLEAN NOT NULL DEFAULT FALSE, flagged BOOLEAN NOT NULL DEFAULT FALSE, manual_unread BOOLEAN NOT NULL DEFAULT FALSE, updated_at TIMESTAMP NOT NULL, PRIMARY KEY (room_id, root_seq, member_id))");
        jdbc.execute("""
                CREATE TABLE im_message_conversion (
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL,
                    kind VARCHAR(16) NOT NULL, creator_id VARCHAR(32) NOT NULL, target_id VARCHAR(64) NOT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'active', meta_json TEXT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE (room_id, seq, kind, target_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_ai_ask (
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL,
                    target_seq BIGINT NOT NULL, answer_seq BIGINT NOT NULL,
                    requester_id VARCHAR(32) NOT NULL, client_request_id VARCHAR(64) NOT NULL DEFAULT '',
                    ai_run_id VARCHAR(32) NULL, capability_id VARCHAR(64) NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'queued',
                    web_search BOOLEAN NOT NULL DEFAULT TRUE, instruction TEXT NULL, model_label VARCHAR(80) NULL,
                    error_message VARCHAR(240) NULL, attempt_count INT NOT NULL DEFAULT 1,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    finished_at TIMESTAMP NULL
                )
                """);
        jdbc.execute("CREATE TABLE material_chat_reference (member_id VARCHAR(32) NOT NULL, room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, saved_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (member_id, room_id, seq, idx))");
        jdbc.execute("""
                CREATE TABLE member_orca_dispatch (
                    id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32) NOT NULL,
                    client_request_id VARCHAR(64) NOT NULL, target_node_id VARCHAR(64) NULL,
                    claimed_node_id VARCHAR(64) NULL, bot_id VARCHAR(128) NOT NULL,
                    bot_name VARCHAR(120) NOT NULL, mode VARCHAR(16) NOT NULL DEFAULT 'home',
                    room_id VARCHAR(32) NOT NULL, seqs_json TEXT NOT NULL,
                    include_quotes BOOLEAN NOT NULL DEFAULT TRUE, selected_attachments_json TEXT NULL,
                    instruction TEXT NULL, status VARCHAR(16) NOT NULL DEFAULT 'queued',
                    lease_token VARCHAR(32) NULL, lease_until TIMESTAMP NULL,
                    attempts INT NOT NULL DEFAULT 0, max_attempts INT NOT NULL DEFAULT 1,
                    error_code VARCHAR(32) NULL, error_message VARCHAR(240) NULL,
                    expires_at TIMESTAMP NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, finished_at TIMESTAMP NULL,
                    dispatch_kind VARCHAR(24) NOT NULL DEFAULT 'handoff',
                    target_chat_id VARCHAR(128) NULL,
                    result_chat_id VARCHAR(128) NULL,
                    group_bot_id VARCHAR(32) NULL,
                    requester_member_id VARCHAR(32) NULL,
                    status_message_seq BIGINT NULL,
                    reply_card_meta_json TEXT NULL
                )
                """);

        jdbc.update("INSERT INTO member(id,name,initial,color,role) VALUES ('a','娃哥','哥','#4358d6','member'),('b','娃弟','弟','#10b981','member')");
        jdbc.update("INSERT INTO account(id,member_id,status) VALUES ('acc-a','a','ACTIVE'),('acc-b','b','ACTIVE')");
        jdbc.update("INSERT INTO SPRING_SESSION(PRIMARY_ID,SESSION_ID,PRINCIPAL_NAME,EXPIRY_TIME) VALUES ('sess-a','s-a','acc-a',9999999999999)");
        jdbc.update("INSERT INTO im_iphone_push(session_pk,token_hash,ciphertext,nonce,binding,topic,environment) VALUES ('sess-a','hash1',X'0102',X'0304','bind1','cn.wayuwa.wao','production')");

        // 正常私聊 r1 + 历史遗留话题 t1（有未读消息、加急、@提及与文档链接）
        jdbc.update("""
                INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at,dissolved)
                VALUES ('r1','direct','a:b','','a',3,CURRENT_TIMESTAMP,FALSE),
                       ('t1','topic',NULL,'历史话题','a',2,CURRENT_TIMESTAMP,FALSE)
                """);
        jdbc.update("""
                INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq)
                VALUES ('r1','a',0,2),('r1','b',0,3),
                       ('t1','a',0,0),('t1','b',0,2)
                """);
        jdbc.update("""
                INSERT INTO im_message(room_id,seq,sender_id,nonce,body,created_at)
                VALUES ('r1',1,'a','n1','需求一',CURRENT_TIMESTAMP),
                       ('r1',2,'a','n2','需求二',CURRENT_TIMESTAMP),
                       ('r1',3,'b','n3','私聊新消息',CURRENT_TIMESTAMP),
                       ('t1',1,'b','tn1','@娃哥 话题首帖',CURRENT_TIMESTAMP),
                       ('t1',2,'b','tn2','话题未读回复',CURRENT_TIMESTAMP)
                """);
        jdbc.update("INSERT INTO im_urgent_recipient(room_id,seq,member_id) VALUES ('t1',2,'a')");
        jdbc.update("INSERT INTO im_group_link(id,room_id,title,url,document) VALUES ('l1','t1','话题文档','https://example.com',TRUE)");
    }

    @Test
    void topicRoomsAreCompletelyHiddenFromInboxUnreadPushAndDirectAccess() throws Exception {
        // 1. /api/conversations 列表、people、pendingUrgent、inboxRoomStamp 全部排除 topic 房间
        var inbox = conversationService.inbox("a");
        assertThat(inbox.rooms()).extracting(ConversationMapper.Room::id).containsExactly("r1");
        assertThat(inbox.rooms().get(0).unread()).isEqualTo(1L);
        assertThat(inbox.people()).extracting(ConversationMapper.Person::roomId).containsOnly("r1");
        assertThat(inbox.urgent()).isEmpty();

        var stamp = conversationMapper.inboxRoomStamp("a");
        assertThat(stamp.roomCount()).isEqualTo(1L);
        assertThat(stamp.unreadCount()).isEqualTo(1L);
        assertThat(conversationMapper.pendingUrgentStamp("a").pendingCount()).isZero();
        assertThat(conversationMapper.mentionedRooms("a")).isEmpty();
        assertThat(conversationMapper.documentRooms("a")).isEmpty();

        // 2. 兼容遗留筛选接口返回空列表而不报错
        assertThat(conversationService.filteredRooms("a", "topics")).isEmpty();
        assertThat(conversationService.filteredRooms("a", "discussions")).isEmpty();

        // 3. 直接访问历史 topic 房间消息/转存返回 404
        assertThatThrownBy(() -> conversationService.page("a", "t1", Long.MAX_VALUE, ""))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> conversionService.listForSeqs("a", "t1", List.of(1L)))
                .isInstanceOf(NotFoundException.class);

        // 4. iPhone APNs 推送 badge 仅统计 r1 的 1 条未读，绝不计入 t1 的 2 条未读；且 t1 自身不产生推送
        var r1Recipients = pushMapper.recipients("r1", 3L, 1000L, "cn.wayuwa.wao", "production");
        assertThat(r1Recipients).hasSize(1);
        assertThat(r1Recipients.get(0).badge()).isEqualTo(1L);
        var t1Recipients = pushMapper.recipients("t1", 2L, 1000L, "cn.wayuwa.wao", "production");
        assertThat(t1Recipients).isEmpty();

        // 5. Controller ETag 正常下发并支持 304 复用
        CurrentMember current = mock(CurrentMember.class);
        AtomicReference<String> actor = new AtomicReference<>("a");
        when(current.id(org.mockito.ArgumentMatchers.any())).thenAnswer(inv -> actor.get());
        ConversationPresence presence = mock(ConversationPresence.class);
        when(presence.refresh(org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyList(), org.mockito.ArgumentMatchers.anyBoolean()))
                .thenReturn(Map.of());
        var controller = new ConversationController(conversationService, current, null, null, presence);
        var mvc = MockMvcBuilders.standaloneSetup(controller).build();

        var first = mvc.perform(get("/api/conversations"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.rooms.length()").value(1))
                .andExpect(jsonPath("$.data.rooms[0].id").value("r1"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        mvc.perform(get("/api/conversations").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified());
    }

    @Test
    void legacyTopicConversionsProjectOrcaOnlyWhenLabelPresentAndDeduplicated() {
        // seq 1: 历史融合话题（有 Bot label）-> 投影为 kind='orca' (succeeded)
        jdbc.update("""
                INSERT INTO im_message_conversion(id,room_id,seq,kind,creator_id,target_id,status,meta_json)
                VALUES ('c-legacy-bot','r1',1,'topic','a','t1','active','{"label":"WAO负责人"}'),
                       ('c-legacy-human','r1',1,'topic','a','t2','active',NULL)
                """);
        // seq 2: 成员 a 既有真实 kind='orca'，又有历史 kind='topic'(带 label) -> 同消息同创建人去重，仅返回真实 orca；
        //        成员 b 同消息的历史 kind='topic'(带 label) 不被成员 a 的真实 orca 误抑制，仍保留 b 的投影！
        jdbc.update("""
                INSERT INTO im_message_conversion(id,room_id,seq,kind,creator_id,target_id,status,meta_json)
                VALUES ('c-real-orca','r1',2,'orca','a','orca_d1','succeeded','{"label":"WAO负责人"}'),
                       ('c-dup-topic','r1',2,'topic','a','t3','active','{"label":"WAO负责人"}'),
                       ('c-other-topic','r1',2,'topic','b','t4','active','{"label":"产品经理"}')
                """);

        var list = conversionService.hydrateForPage("a", "r1", List.of(1L, 2L));
        assertThat(list).hasSize(3);

        var seq1 = list.stream().filter(i -> i.seq() == 1L).toList();
        assertThat(seq1).hasSize(1);
        assertThat(seq1.get(0).kind()).isEqualTo("orca");
        assertThat(seq1.get(0).status()).isEqualTo("succeeded");
        assertThat(seq1.get(0).accessible()).isFalse();
        assertThat(seq1.get(0).meta()).containsEntry("label", "WAO负责人");

        var seq2 = list.stream().filter(i -> i.seq() == 2L).toList();
        assertThat(seq2).hasSize(2);
        assertThat(seq2).extracting(item -> item.id())
                .containsExactlyInAnyOrder("c-real-orca", "c-other-topic");
        var projectedOther = seq2.stream().filter(i -> "c-other-topic".equals(i.id())).findFirst().orElseThrow();
        assertThat(projectedOther.creatorId()).isEqualTo("b");
        assertThat(projectedOther.kind()).isEqualTo("orca");
        assertThat(projectedOther.status()).isEqualTo("succeeded");
        assertThat(projectedOther.meta()).containsEntry("label", "产品经理");

        // 新建 kind='topic' 必须被拒绝
        assertThatThrownBy(() -> conversionService.record("a", "r1", 3L, "topic", "t99", "active", null))
                .isInstanceOf(BadRequestException.class);
    }

    @Test
    void topicRoomsAndTopicTurnDispatchesAreBlockedAcrossAiAttachmentsCallsRelayAndMaterials() {
        byte[] png = new byte[]{(byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3, 4};
        jdbc.update("UPDATE im_message SET file_name='t.png', media_type='image/png' WHERE room_id='t1' AND seq=1");
        jdbc.update("INSERT INTO im_attachment(room_id,seq,payload) VALUES ('t1',1,?)", (Object) png);
        jdbc.update("INSERT INTO im_message_attachment(room_id,seq,idx,file_name,media_type,payload) VALUES ('t1',1,1,'extra.png','image/png',?)", (Object) png);
        jdbc.update("INSERT INTO im_ai_ask(id,room_id,target_seq,answer_seq,requester_id,client_request_id,ai_run_id,status) VALUES ('ask-t1','t1',1,2,'a','req-1','run-t1','running')");
        jdbc.update("INSERT INTO im_call_peer(room_id,member_id,endpoint,video,expires_at) VALUES ('t1','b','ep-t1',FALSE,DATEADD('SECOND',60,CURRENT_TIMESTAMP))");
        jdbc.update("""
                INSERT INTO member_orca_dispatch(id,member_id,client_request_id,bot_id,bot_name,mode,room_id,seqs_json,status,expires_at,dispatch_kind)
                VALUES ('d-handoff','a','cr-1','bot1','WAO负责人','home','r1','[1]','succeeded',DATEADD('HOUR',1,CURRENT_TIMESTAMP),'handoff'),
                       ('d-topic','a','cr-2','bot1','WAO负责人','new_chat','t1','[1]','succeeded',DATEADD('HOUR',1,CURRENT_TIMESTAMP),'topic_turn')
                """);

        // 1. ChatAskAiService 拒绝历史 topic 房间读/图/写
        assertThat(chatAskAiService.hydrateForPage("a", "t1", List.of(2L))).isEmpty();
        assertThat(chatAskAiService.loadImagesForRun("run-t1")).isEmpty();
        assertThatThrownBy(() -> chatAskAiService.ask("a", "t1", 1L, new ChatAskAiDtos.AskAiRequest("req-topic-2", null, true, false)))
                .isInstanceOf(NotFoundException.class);

        // 2. 附件下载（fileInfo / fileChunk / file）及图片物化（materialize）全部拒绝 topic 房间
        assertThatThrownBy(() -> conversationService.fileInfo("a", "t1", 1L, 0)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> conversationService.fileInfo("a", "t1", 1L, 1)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> conversationService.fileChunk("a", "t1", 1L, 0, 0, 4)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> conversationService.fileChunk("a", "t1", 1L, 1, 0, 4)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> conversationService.file("a", "t1", 1L, 0)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> conversationService.file("a", "t1", 1L, 1)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> imageMaterializeService.materialize(
                "a", "t1", "note", List.of(new ConversationImageMaterializeService.AttachmentRef(1L, 0))))
                .isInstanceOf(NotFoundException.class);

        // 3. 通话服务与 CallMapper.rings 均排除 topic 房间
        assertThatThrownBy(() -> conversationCallService.join("a", "t1", false)).isInstanceOf(NotFoundException.class);
        assertThat(callMapper.rings("a")).isEmpty();

        // 4. MemberOrcaRelayMapper.selectRoomHeader 排除 topic，listByMember 排除 topic_turn
        assertThat(orcaRelayMapper.selectRoomHeader("t1", "a")).isNull();
        assertThat(orcaRelayMapper.selectRoomHeader("r1", "a")).isNotNull();
        var dispatches = orcaRelayMapper.listByMember("a", null, 20);
        assertThat(dispatches).extracting(MemberOrcaRelayMapper.DispatchRow::id).containsExactly("d-handoff");

        // 5. MaterialChatService.save 拒绝 topic 房间新收藏
        assertThatThrownBy(() -> materialChatService.save("a", "t1", 1L, 0)).isInstanceOf(NotFoundException.class);
    }
}
