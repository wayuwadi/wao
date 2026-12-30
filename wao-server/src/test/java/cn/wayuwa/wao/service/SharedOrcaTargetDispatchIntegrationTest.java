package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.MemberOrcaRelayController;
import cn.wayuwa.wao.dto.MessageConversionDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CompleteRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreateDispatchRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaNodeBotDto;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.core.io.ClassPathResource;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * 覆盖「转到 Orca」共享数字分身目标目录（GET /api/orca/targets）与私密跨成员 handoff 派发全链路：
 * 权限白名单、暂停态、双成员校验、joinedSeq 防越权、防伪造 groupBotId、非属主脱敏、发起人列表/详情/取消及属主认领与完成。
 */
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:h2:mem:sharedorcatargets;DB_CLOSE_DELAY=-1;MODE=MySQL",
        "wao.orca.group-twin.reconcile-enabled=false"
})
class SharedOrcaTargetDispatchIntegrationTest {

    @Autowired private JdbcTemplate jdbc;
    @Autowired private MemberOrcaRelayService relayService;
    @Autowired private OrcaRelayTokenService relayTokenService;
    @Autowired private ConversationService conversationService;
    @Autowired private ObjectMapper json;

    private AtomicReference<String> actor;
    private MockMvc mvc;

    @BeforeEach
    void setupSchema() throws Exception {
        jdbc.execute("DROP ALL OBJECTS");
        jdbc.execute("CREATE TABLE member (id VARCHAR(32) PRIMARY KEY, name VARCHAR(64), initial VARCHAR(4), color VARCHAR(7), role VARCHAR(32), directory_visible INT DEFAULT 1)");
        jdbc.execute("CREATE TABLE kb (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), icon VARCHAR(64), color VARCHAR(16), project_id VARCHAR(32), auto BOOLEAN DEFAULT FALSE, notes BOOLEAN DEFAULT FALSE, description VARCHAR(256), group_id VARCHAR(32), perm VARCHAR(64), ord INT DEFAULT 0, directory_json TEXT, owner_id VARCHAR(32), deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32))");
        jdbc.execute("CREATE TABLE doc (id VARCHAR(32) PRIMARY KEY, kb_id VARCHAR(32), folder_id VARCHAR(32), title VARCHAR(256), author_id VARCHAR(32), auto BOOLEAN DEFAULT FALSE, system_generated BOOLEAN DEFAULT FALSE, auto_polish_disabled BOOLEAN DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32), cascade_del BOOLEAN DEFAULT FALSE, archived_at TIMESTAMP NULL, archived_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, rev INT DEFAULT 1, ord INT DEFAULT 0)");
        jdbc.execute("CREATE TABLE project (id VARCHAR(32) PRIMARY KEY, name VARCHAR(128), area VARCHAR(32), status VARCHAR(16), health VARCHAR(16), progress INT DEFAULT 0, owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), visibility VARCHAR(64), updated_label VARCHAR(32), goal VARCHAR(512), detail_json TEXT)");
        jdbc.execute("CREATE TABLE task (id VARCHAR(32) PRIMARY KEY, title VARCHAR(256), project_id VARCHAR(32), status VARCHAR(16), pr CHAR(2), owner_id VARCHAR(32), start_date VARCHAR(16), due_date VARCHAR(16), waiting VARCHAR(64), description TEXT, detail_json TEXT, created_by VARCHAR(32), created_at TIMESTAMP, updated_at TIMESTAMP, completed_at TIMESTAMP, parent_task_id VARCHAR(32), sort_order INT NULL)");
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
                    last_ready_at BIGINT NULL DEFAULT NULL, last_offline_at BIGINT NULL DEFAULT NULL,
                    last_meditate_at BIGINT NULL DEFAULT NULL, meditate_day VARCHAR(10) NULL DEFAULT NULL,
                    meditate_count INT NOT NULL DEFAULT 0,
                    PRIMARY KEY (room_id, member_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_bot (
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL,
                    name VARCHAR(60) NOT NULL, token_hash VARCHAR(64) NOT NULL UNIQUE,
                    description VARCHAR(256) NOT NULL DEFAULT '', avatar_color VARCHAR(7) NOT NULL DEFAULT '#7957ed',
                    avatar_png BLOB NULL, avatar_version BIGINT NOT NULL DEFAULT 0,
                    token_cipher VARBINARY(128) NULL, token_nonce BINARY(12) NULL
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
                    deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL,
                    thread_root_seq BIGINT NULL, PRIMARY KEY (room_id, seq)
                )
                """);
        jdbc.execute("CREATE TABLE im_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, payload BLOB NOT NULL, PRIMARY KEY (room_id, seq))");
        jdbc.execute("CREATE TABLE im_message_attachment (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, idx INT NOT NULL, file_name VARCHAR(255), media_type VARCHAR(64), payload BLOB, PRIMARY KEY (room_id, seq, idx))");
        jdbc.execute("CREATE TABLE im_reaction (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, emoji VARCHAR(128) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (room_id, seq, member_id, emoji))");
        jdbc.execute("CREATE TABLE im_urgent_recipient (room_id VARCHAR(32) NOT NULL, seq BIGINT NOT NULL, member_id VARCHAR(32) NOT NULL, acknowledged_at TIMESTAMP NULL, PRIMARY KEY (room_id, seq, member_id))");
        jdbc.execute("CREATE TABLE im_avatar (member_id VARCHAR(32) PRIMARY KEY, version BIGINT NOT NULL DEFAULT 1, png BLOB)");
        jdbc.execute("CREATE TABLE im_member_client (member_id VARCHAR(32) PRIMARY KEY, client_version VARCHAR(64), client_platform VARCHAR(16), updated_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE im_call_peer (room_id VARCHAR(32) NOT NULL, member_id VARCHAR(32) NOT NULL, endpoint VARCHAR(64) NOT NULL, video BOOLEAN NOT NULL DEFAULT FALSE, expires_at TIMESTAMP NOT NULL)");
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
                    id VARCHAR(32) PRIMARY KEY, room_id VARCHAR(32) NOT NULL, target_seq BIGINT NOT NULL,
                    answer_seq BIGINT NOT NULL, requester_id VARCHAR(32) NOT NULL, client_request_id VARCHAR(64) NOT NULL,
                    ai_run_id VARCHAR(32) NULL, capability_id VARCHAR(64) NULL, model_label VARCHAR(80) NULL,
                    web_search BOOLEAN NOT NULL DEFAULT TRUE, instruction TEXT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'queued', error_message VARCHAR(500) NULL,
                    attempt_count INT NOT NULL DEFAULT 1,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    finished_at TIMESTAMP NULL,
                    UNIQUE (room_id, requester_id, client_request_id), UNIQUE (room_id, answer_seq)
                )
                """);
        jdbc.execute("""
                CREATE TABLE member_orca_agent_node (
                    member_id VARCHAR(32) NOT NULL, device_id VARCHAR(64) NOT NULL,
                    device_label VARCHAR(80) NOT NULL, platform VARCHAR(24) NOT NULL DEFAULT 'macos',
                    app_version VARCHAR(40) NOT NULL DEFAULT '', orca_installed BOOLEAN NOT NULL DEFAULT FALSE,
                    orca_running BOOLEAN NOT NULL DEFAULT FALSE, bots_json TEXT NOT NULL,
                    needs_you_snapshot_json CLOB NULL, snapshot_hash VARCHAR(64) NULL,
                    last_seen_at TIMESTAMP NOT NULL, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (member_id, device_id)
                )
                """);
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
                    UNIQUE (member_id, client_request_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE orca_relay_token (
                    id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32) NOT NULL,
                    name VARCHAR(80) NOT NULL, token_prefix VARCHAR(24) NOT NULL,
                    token_hash VARCHAR(64) NOT NULL UNIQUE, scopes_json TEXT NOT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    last_used_at TIMESTAMP NULL, revoked_at TIMESTAMP NULL
                )
                """);

        // 执行真实 V257 迁移验证零新增迁移即可完整支撑共享目标目录与跨成员 handoff 派发
        String v257 = new ClassPathResource("db/migration/V257__group_orca_twin.sql")
                .getContentAsString(StandardCharsets.UTF_8);
        for (String stmt : v257.split(";")) {
            String trimmed = stmt.replaceAll("(?m)^--.*$", "").trim();
            if (!trimmed.isEmpty()) jdbc.execute(trimmed);
        }

        // 成员：wg（娃哥，分身属主）、wd（娃弟，发起人）、other（旁观者/其他属主）
        jdbc.update("""
                INSERT INTO member(id,name,initial,color,role) VALUES
                ('wg','娃哥','哥','#4358d6','管理员'),
                ('wd','娃弟','弟','#2c8a5b','管理员'),
                ('other','同事丙','丙','#d97706','成员')
                """);

        // 会话：
        // r_main: 群聊（wg 从 joined_seq=2 加入，wd 从 0 加入，other 从 0 加入）
        // r_direct: wg 与 wd 私聊（双方 joined_seq=0）
        // r_wd_only: wd 与 other 群聊（wg 不在其中！）
        // r_secret: wg 与 other 群聊（wd 不在其中！）
        jdbc.update("""
                INSERT INTO im_room(id,room_kind,direct_key,title,owner_id,last_seq,updated_at) VALUES
                ('r_main','group',NULL,'产品讨论群','wd',5,CURRENT_TIMESTAMP),
                ('r_direct','direct','wd:wg','私聊','wd',2,CURRENT_TIMESTAMP),
                ('r_wd_only','group',NULL,'娃弟与丙群','wd',3,CURRENT_TIMESTAMP),
                ('r_secret','group',NULL,'保密群','wg',2,CURRENT_TIMESTAMP)
                """);
        jdbc.update("""
                INSERT INTO im_participant(room_id,member_id,joined_seq,read_seq) VALUES
                ('r_main','wd',0,5),('r_main','wg',2,5),('r_main','other',0,5),
                ('r_direct','wd',0,2),('r_direct','wg',0,2),
                ('r_wd_only','wd',0,3),('r_wd_only','other',0,3),
                ('r_secret','wg',0,2),('r_secret','other',0,2)
                """);

        // r_main 消息：seq 1-2 在 wg 入群（joined_seq=2）之前，seq 3-5 在 wg 入群之后；seq 4 引用 seq 2（含旧附件）
        jdbc.update("""
                INSERT INTO im_message(room_id,seq,sender_id,nonce,body,reply_seq,file_name,media_type,created_at,revision,recalled) VALUES
                ('r_main',1,'wd','m1','入群前历史消息1',NULL,'before1.png','image/png',CURRENT_TIMESTAMP,0,FALSE),
                ('r_main',2,'wd','m2','入群前历史消息2',NULL,'before2.png','image/png',CURRENT_TIMESTAMP,0,FALSE),
                ('r_main',3,'wd','m3','入群后可见需求A',NULL,'visible3.png','image/png',CURRENT_TIMESTAMP,0,FALSE),
                ('r_main',4,'wd','m4','补充引用旧消息',2,NULL,NULL,CURRENT_TIMESTAMP,0,FALSE),
                ('r_main',5,'wg','m5','娃哥确认收到',NULL,NULL,NULL,CURRENT_TIMESTAMP,0,FALSE),
                ('r_direct',1,'wd','d1','私聊同步需求',NULL,NULL,NULL,CURRENT_TIMESTAMP,0,FALSE),
                ('r_direct',2,'wg','d2','好的我看看',NULL,NULL,NULL,CURRENT_TIMESTAMP,0,FALSE),
                ('r_wd_only',1,'wd','o1','仅娃弟和丙可见的消息',NULL,NULL,NULL,CURRENT_TIMESTAMP,0,FALSE),
                ('r_secret',1,'wg','s1','保密群消息',NULL,NULL,NULL,CURRENT_TIMESTAMP,0,FALSE)
                """);
        jdbc.update("INSERT INTO im_attachment(room_id,seq,payload) VALUES ('r_main',2,X'89504E4702'),('r_main',3,X'89504E4703')");
        jdbc.update("INSERT INTO im_message_attachment(room_id,seq,idx,file_name,media_type,payload) VALUES ('r_main',2,1,'before2_extra.png','image/png',X'89504E4712'),('r_main',3,1,'visible3_extra.png','image/png',X'89504E4713')");

        // 注册节点：wg 有 24h 在线节点，wd 有本人 Mac 节点，other 有节点
        relayService.heartbeat("wg", new HeartbeatRequest(
                "win_wg_secret_node_24h", "WG-Home-Win32G-SecretHost", "windows", "wao-cli/0.12.0",
                true, true,
                List.of(
                        new OrcaNodeBotDto("bot_wg_dev", "WAO-研发负责人（24h）", "antigravity", false, "研发", true),
                        new OrcaNodeBotDto("bot_wg_ops", "WAO-运维助手", "codex", false, "运维", true),
                        new OrcaNodeBotDto("bot_wg_paused", "WAO-暂停分身", "codex", false, "暂停", true)),
                null, null));
        relayService.heartbeat("wd", new HeartbeatRequest(
                "mac_wd_local_1111", "wadideMacBook-Pro", "macos", "1.1.15",
                true, true,
                List.of(new OrcaNodeBotDto("bot_wd_self", "娃弟本机助手", "antigravity", false, "本机", true)),
                null, null));
        relayService.heartbeat("other", new HeartbeatRequest(
                "linux_other_node_1", "Other-Secret-Host", "linux", "wao-cli/0.12.0",
                true, true,
                List.of(new OrcaNodeBotDto("bot_other_1", "丙的助手", "codex", false, "分析", true)),
                null, null));

        // 预置 im_bot 记录：
        // 1. gbot_main_dev: r_main 中 wg 共享给 all_members 的 bot_wg_dev（在线、未暂停）
        // 2. gbot_direct_dev: r_direct 中 wg 也共享了同一个 bot_wg_dev（测试按 (owner, orcaBotId) 去重优先保留 inCurrentRoom=true）
        // 3. gbot_main_paused: r_main 中 wg 共享给 wd 的暂停分身（paused=true）
        // 4. gbot_main_denied: r_main 中 wg 仅 whitelist=['other'] 的分身（对 wd 未授权）
        // 5. gbot_main_webhook: r_main 中的普通 webhook 机器人（非 orca_twin）
        // 6. gbot_main_wd_self: r_main 中 wd 自己分享的分身（不应出现在 wd 的 sharedTargets）
        // 7. gbot_wd_only_other: r_wd_only 中 other 共享给 all_members 的分身（other 也在 r_main 中，不在 r_direct 中）
        // 8. gbot_secret_wg: r_secret 中 wg 共享给 all_members 的分身（wd 不在 r_secret，严禁伪造盗用）
        insertBot("gbot_main_dev", "r_main", "WAO-研发负责人（24h）", "orca_twin", "wg", "bot_wg_dev", "win_wg_secret_node_24h", "all_members", null, false);
        insertBot("gbot_direct_dev", "r_direct", "WAO-研发负责人（私聊副本）", "orca_twin", "wg", "bot_wg_dev", "win_wg_secret_node_24h", "all_members", null, false);
        insertBot("gbot_main_paused", "r_main", "WAO-暂停分身", "orca_twin", "wg", "bot_wg_paused", "win_wg_secret_node_24h", "whitelist", "[\"wd\"]", true);
        insertBot("gbot_main_denied", "r_main", "WAO-未授权运维", "orca_twin", "wg", "bot_wg_ops", "win_wg_secret_node_24h", "whitelist", "[\"other\"]", false);
        insertBot("gbot_main_webhook", "r_main", "构建通知 Webhook", "webhook", null, null, null, "owner_only", null, false);
        insertBot("gbot_main_wd_self", "r_main", "娃弟本机助手", "orca_twin", "wd", "bot_wd_self", "mac_wd_local_1111", "all_members", null, false);
        insertBot("gbot_wd_only_other", "r_wd_only", "丙的助手", "orca_twin", "other", "bot_other_1", "linux_other_node_1", "all_members", null, false);
        insertBot("gbot_secret_wg", "r_secret", "保密群分身", "orca_twin", "wg", "bot_wg_ops", "win_wg_secret_node_24h", "all_members", null, false);

        actor = new AtomicReference<>("wd");
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenAnswer(inv -> actor.get());
        mvc = MockMvcBuilders.standaloneSetup(
                        new MemberOrcaRelayController(relayService, relayTokenService, conversationService, current))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    private void insertBot(
            String id,
            String roomId,
            String name,
            String botKind,
            String ownerMemberId,
            String orcaBotId,
            String preferredNodeId,
            String invokePolicy,
            String allowedIdsJson,
            boolean paused) {
        jdbc.update("""
                INSERT INTO im_bot(id,room_id,name,token_hash,bot_kind,owner_member_id,orca_bot_id,
                    preferred_node_id,invoke_policy,allowed_member_ids_json,paused)
                VALUES (?,?,?,?,?,?,?,?,?,?,?)
                """,
                id, roomId, name, "hash_" + id, botKind, ownerMemberId, orcaBotId,
                preferredNodeId, invokePolicy, allowedIdsJson, paused);
    }

    @Test
    void targetsDirectoryFiltersAuthorizesDeduplicatesAndRedactsHostInfo() throws Exception {
        // 1. wd 查询 r_main 的目标目录
        actor.set("wd");
        var mainResp = mvc.perform(get("/api/orca/targets").param("roomId", "r_main"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.serverNow").exists())
                .andExpect(jsonPath("$.data.nodes.length()").value(1))
                .andExpect(jsonPath("$.data.nodes[0].deviceId").value("mac_wd_local_1111"))
                .andReturn();
        String mainBody = mainResp.getResponse().getContentAsString(StandardCharsets.UTF_8);

        // 绝不向非属主暴露属主 deviceId / 宿主机名
        assertThat(mainBody)
                .doesNotContain("win_wg_secret_node_24h")
                .doesNotContain("WG-Home-Win32G-SecretHost")
                .doesNotContain("linux_other_node_1")
                .doesNotContain("Other-Secret-Host");

        JsonNode shared = json.readTree(mainBody).path("data").path("sharedTargets");
        // 期望 3 条：
        // - gbot_main_dev (inCurrentRoom=true, paused=false, 与 r_direct 去重保留当前房)
        // - gbot_main_paused (inCurrentRoom=true, paused=true，如实标记 paused 与 GroupOrcaTwinService 一致)
        // - gbot_wd_only_other (inCurrentRoom=false, paused=false，因为 other 也在 r_main 中)
        // 不包含：gbot_main_denied（未授权）、gbot_main_webhook（非 orca_twin）、gbot_main_wd_self（本人分身）、gbot_secret_wg（wd 不在 r_secret）
        assertThat(shared).hasSize(3);
        assertThat(shared.get(0).path("groupBotId").asText()).isEqualTo("gbot_main_dev");
        assertThat(shared.get(0).path("orcaBotId").asText()).isEqualTo("bot_wg_dev");
        assertThat(shared.get(0).path("ownerMemberId").asText()).isEqualTo("wg");
        assertThat(shared.get(0).path("ownerName").asText()).isEqualTo("娃哥");
        assertThat(shared.get(0).path("sourceRoomId").asText()).isEqualTo("r_main");
        assertThat(shared.get(0).path("sourceRoomTitle").asText()).isEqualTo("产品讨论群");
        assertThat(shared.get(0).path("inCurrentRoom").asBoolean()).isTrue();
        assertThat(shared.get(0).path("paused").asBoolean()).isFalse();
        assertThat(shared.get(0).path("online").asBoolean()).isTrue();
        assertThat(shared.get(0).path("onlineState").asText()).isEqualTo("online");

        assertThat(shared.get(1).path("groupBotId").asText()).isEqualTo("gbot_main_paused");
        assertThat(shared.get(1).path("inCurrentRoom").asBoolean()).isTrue();
        assertThat(shared.get(1).path("paused").asBoolean()).isTrue();

        assertThat(shared.get(2).path("groupBotId").asText()).isEqualTo("gbot_wd_only_other");
        assertThat(shared.get(2).path("inCurrentRoom").asBoolean()).isFalse();
        assertThat(shared.get(2).path("sourceRoomId").asText()).isEqualTo("r_wd_only");

        // 2. wd 查询 r_wd_only（wg 不在该群！）：不得返回 wg 的任何分身，只返回 other 的 gbot_wd_only_other
        var wdOnlyResp = mvc.perform(get("/api/orca/targets").param("roomId", "r_wd_only"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.sharedTargets.length()").value(1))
                .andExpect(jsonPath("$.data.sharedTargets[0].groupBotId").value("gbot_wd_only_other"))
                .andExpect(jsonPath("$.data.sharedTargets[0].inCurrentRoom").value(true))
                .andReturn();
        assertThat(wdOnlyResp.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .doesNotContain("bot_wg_dev")
                .doesNotContain("gbot_main_dev");

        // 3. wd 不传 roomId：返回所有所在会话的已授权共享分身，去重后 inCurrentRoom 全部为 false
        var allResp = mvc.perform(get("/api/orca/targets"))
                .andExpect(status().isOk())
                .andReturn();
        JsonNode allShared = json.readTree(allResp.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .path("data").path("sharedTargets");
        assertThat(allShared).hasSize(3);
        for (JsonNode item : allShared) {
            assertThat(item.path("inCurrentRoom").asBoolean()).isFalse();
        }

        // 4. 无权访问的 roomId 返回 404；未登录返回 401
        mvc.perform(get("/api/orca/targets").param("roomId", "r_secret"))
                .andExpect(status().isNotFound());
        actor.set(null);
        mvc.perform(get("/api/orca/targets"))
                .andExpect(status().isUnauthorized());

        // 5. 旧版 GET /api/orca/nodes 与 GET /api/orca/bots 行为与响应结构 100% 不变
        actor.set("wd");
        mvc.perform(get("/api/orca/nodes"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.nodes.length()").value(1))
                .andExpect(jsonPath("$.data.nodes[0].deviceId").value("mac_wd_local_1111"))
                .andExpect(jsonPath("$.data.sharedTargets").doesNotExist());
        mvc.perform(get("/api/orca/bots"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].botId").value("bot_wd_self"));
    }

    @Test
    void sharedTwinPrivateHandoffEnforcesSecurityBoundariesAndFullLifecycle() throws Exception {
        // 1. 正常跨成员私密派发：wd 在 r_main 把 seq=[3, 4]（均 > wg.joined_seq=2）派发给 wg 的 gbot_main_dev
        actor.set("wd");
        var createReq = new CreateDispatchRequest(
                "req_shared_ok_01", null, "bot_wg_dev", "前端伪造名",
                "home", "r_main", List.of(3L, 4L), true, List.of("3:0", "3:1"),
                "帮我跟进这个需求", "gbot_main_dev");
        var createdMvc = mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(createReq)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.dispatch.status").value("queued"))
                .andExpect(jsonPath("$.data.dispatch.dispatchKind").value("handoff"))
                .andExpect(jsonPath("$.data.dispatch.groupBotId").value("gbot_main_dev"))
                .andExpect(jsonPath("$.data.dispatch.botId").value("bot_wg_dev"))
                .andExpect(jsonPath("$.data.dispatch.botName").value("WAO-研发负责人（24h）"))
                .andExpect(jsonPath("$.data.dispatch.targetNodeId").doesNotExist())
                .andExpect(jsonPath("$.data.dispatch.claimedNodeId").doesNotExist())
                .andExpect(jsonPath("$.data.conversions.length()").value(2))
                .andReturn();
        String dispatchId = json.readTree(createdMvc.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .path("data").path("dispatch").path("id").asText();

        // 核验落库归属字段：member_id=wg, requester_member_id=wd, group_bot_id=gbot_main_dev, dispatch_kind=handoff
        var dbRow = jdbc.queryForMap(
                "SELECT member_id, requester_member_id, group_bot_id, target_node_id, dispatch_kind FROM member_orca_dispatch WHERE id = ?",
                dispatchId);
        assertThat(dbRow.get("MEMBER_ID")).isEqualTo("wg");
        assertThat(dbRow.get("REQUESTER_MEMBER_ID")).isEqualTo("wd");
        assertThat(dbRow.get("GROUP_BOT_ID")).isEqualTo("gbot_main_dev");
        assertThat(dbRow.get("TARGET_NODE_ID")).isEqualTo("win_wg_secret_node_24h");
        assertThat(dbRow.get("DISPATCH_KIND")).isEqualTo("handoff");

        // 幂等重试返回同一 dispatchId，且不影响属主 wg 使用相同 clientRequestId 派发自己的任务
        var replay = relayService.createDispatch("wd", createReq);
        assertThat(replay.dispatch().id()).isEqualTo(dispatchId);
        var ownerOwnDispatch = relayService.createDispatch("wg", new CreateDispatchRequest(
                "req_shared_ok_01", "win_wg_secret_node_24h", "bot_wg_dev", "WAO-研发负责人（24h）",
                "home", "r_main", List.of(5L), false, null, "娃哥自己的派发"));
        assertThat(ownerOwnDispatch.dispatch().id()).isNotEqualTo(dispatchId);
        relayService.cancel("wg", ownerOwnDispatch.dispatch().id());

        // 2. 发起人 wd 可在列表与详情查看该任务，且响应严格脱敏（不含属主 deviceId）；旁观者 other 不可见
        mvc.perform(get("/api/orca/dispatches").param("roomId", "r_main"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].id").value(dispatchId))
                .andExpect(jsonPath("$.data[0].targetNodeId").doesNotExist());
        mvc.perform(get("/api/orca/dispatches/" + dispatchId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(dispatchId))
                .andExpect(jsonPath("$.data.targetNodeId").doesNotExist());

        actor.set("other");
        mvc.perform(get("/api/orca/dispatches/" + dispatchId)).andExpect(status().isNotFound());
        mvc.perform(post("/api/orca/dispatches/" + dispatchId + "/cancel")).andExpect(status().isNotFound());

        // 3. 发起人 wd 绝不能 claim 或 complete 属于 wg 的任务！
        assertThat(relayService.claim("wd", new ClaimRequest("mac_wd_local_1111", true, List.of("bot_wg_dev", "bot_wd_self"))))
                .isNull();

        // 4. 属主 wg 使用 relay:node Bearer 令牌正常 claim：
        //    拿到完整 handoff 载荷（groupMention=null），且 seq 4 引用的入群前 seq 2 正文与附件均不泄露！
        String wgRelayToken = relayTokenService.createToken("wg", "WG Win 24h").secret();
        actor.set(null);
        var claimedMvc = mvc.perform(post("/api/orca/dispatches/claim")
                        .header("Authorization", "Bearer " + wgRelayToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new ClaimRequest("win_wg_secret_node_24h", true, List.of("bot_wg_dev")))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.dispatch.id").value(dispatchId))
                .andExpect(jsonPath("$.data.dispatch.dispatchKind").value("handoff"))
                .andExpect(jsonPath("$.data.groupMention").doesNotExist())
                .andExpect(jsonPath("$.data.messages.length()").value(2))
                .andExpect(jsonPath("$.data.quotedMessages.length()").value(0))
                .andReturn();
        String claimedBody = claimedMvc.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(claimedBody)
                .doesNotContain("入群前历史消息2")
                .doesNotContain("before2.png")
                .doesNotContain("before2_extra.png");
        String leaseToken = json.readTree(claimedBody).path("data").path("leaseToken").asText();

        // 属主可凭租约下载合法附件 3:0 与 3:1，但无法下载入群前 seq 2；发起人令牌无法下载属主任务附件
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/3")
                        .header("Authorization", "Bearer " + wgRelayToken)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, leaseToken))
                .andExpect(status().isOk())
                .andExpect(content().bytes(new byte[] {(byte) 0x89, 0x50, 0x4E, 0x47, 0x03}));
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/3/1")
                        .header("Authorization", "Bearer " + wgRelayToken)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, leaseToken))
                .andExpect(status().isOk())
                .andExpect(content().bytes(new byte[] {(byte) 0x89, 0x50, 0x4E, 0x47, 0x13}));
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/2")
                        .header("Authorization", "Bearer " + wgRelayToken)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, leaseToken))
                .andExpect(status().isNotFound());

        String wdRelayToken = relayTokenService.createToken("wd", "WD Mac").secret();
        mvc.perform(get("/api/orca/dispatches/" + dispatchId + "/files/3")
                        .header("Authorization", "Bearer " + wdRelayToken)
                        .header(MemberOrcaRelayController.LEASE_TOKEN_HEADER, leaseToken))
                .andExpect(status().isNotFound());

        // 5. 属主完成（模拟失败带敏感路径）→ 状态胶囊更新为 failed，不向 WAO 聊天发任何机器人消息，
        //    且发起人查询详情时 errorMessage 中的本机路径已被脱敏、resultChatId/claimedNodeId 均隐藏
        int msgCountBefore = jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r_main'", Integer.class);
        mvc.perform(post("/api/orca/dispatches/" + dispatchId + "/complete")
                        .header("Authorization", "Bearer " + wgRelayToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CompleteRequest(
                                "win_wg_secret_node_24h", leaseToken, false, "CLI_TIMEOUT",
                                "执行超时 C:\\Users\\wg\\secret\\key.txt", "chat_private_999"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("failed"));

        int msgCountAfter = jdbc.queryForObject("SELECT COUNT(*) FROM im_message WHERE room_id = 'r_main'", Integer.class);
        assertThat(msgCountAfter).isEqualTo(msgCountBefore);

        actor.set("wd");
        var detailAfterFail = mvc.perform(get("/api/orca/dispatches/" + dispatchId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("failed"))
                .andExpect(jsonPath("$.data.targetNodeId").doesNotExist())
                .andExpect(jsonPath("$.data.claimedNodeId").doesNotExist())
                .andExpect(jsonPath("$.data.resultChatId").doesNotExist())
                .andReturn();
        String detailStr = detailAfterFail.getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(detailStr)
                .doesNotContain("C:\\Users\\wg")
                .doesNotContain("win_wg_secret_node_24h")
                .doesNotContain("chat_private_999");

        List<MessageConversionDto> convs = conversationService.page("wd", "r_main", Long.MAX_VALUE, "").conversions();
        assertThat(convs).hasSize(2).allSatisfy(c -> {
            assertThat(c.kind()).isEqualTo("orca");
            assertThat(c.creatorId()).isEqualTo("wd");
            assertThat(c.mine()).isTrue();
            assertThat(c.status()).isEqualTo("failed");
            assertThat(c.meta()).containsEntry("errorCode", "CLI_TIMEOUT");
        });
    }

    @Test
    void rejectsUnauthorizedPausedOutOfRoomPreJoinForgedAndAllowsRequesterCancel() throws Exception {
        actor.set("wd");

        // 1. 未授权（whitelist 仅含 other）-> 403
        mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_denied_0001", null, "bot_wg_ops", "WAO-未授权运维",
                                "home", "r_main", List.of(3L), true, null, null, "gbot_main_denied"))))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.data.errorCode").value("ORCA_SHARED_BOT_FORBIDDEN"));

        // 2. 已暂停 -> 409
        mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_paused_0001", null, "bot_wg_paused", "WAO-暂停分身",
                                "home", "r_main", List.of(3L), true, null, null, "gbot_main_paused"))))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.data.errorCode").value("ORCA_SHARED_BOT_PAUSED"));

        // 3. 属主 wg 不在当前会话 r_wd_only -> 403
        mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_no_owner_01", null, "bot_wg_dev", "WAO-研发负责人（24h）",
                                "home", "r_wd_only", List.of(1L), true, null, null, "gbot_main_dev"))))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.data.errorCode").value("ORCA_OWNER_NOT_IN_ROOM"));

        // 4. 存在 seq <= owner.joinedSeq()（wg.joined_seq=2，请求含 seq=2）-> 403
        mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_prejoin_001", null, "bot_wg_dev", "WAO-研发负责人（24h）",
                                "home", "r_main", List.of(2L, 3L), true, null, null, "gbot_main_dev"))))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.data.errorCode").value("ORCA_MESSAGE_NOT_VISIBLE_TO_OWNER"));

        // 4b. selectedAttachments 含入群前消息 seq=2 的附件 -> 403
        mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_prejoin_att", null, "bot_wg_dev", "WAO-研发负责人（24h）",
                                "home", "r_main", List.of(4L), true, List.of("2:0"), null, "gbot_main_dev"))))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.data.errorCode").value("ORCA_MESSAGE_NOT_VISIBLE_TO_OWNER"));

        // 5. 伪造不存在、非 orca_twin（webhook）或 wd 无权访问的 sourceRoomId 的 groupBotId -> 404
        for (String badGroupBotId : List.of("gbot_missing", "gbot_main_webhook", "gbot_secret_wg")) {
            mvc.perform(post("/api/orca/dispatches")
                            .contentType(MediaType.APPLICATION_JSON)
                            .content(json.writeValueAsString(new CreateDispatchRequest(
                                    "req_bad_" + badGroupBotId.substring(5), null, null, null,
                                    "home", "r_main", List.of(3L), true, null, null, badGroupBotId))))
                    .andExpect(status().isNotFound())
                    .andExpect(jsonPath("$.data.errorCode").value("ORCA_SHARED_BOT_NOT_FOUND"));
        }

        // 6. 冲突的 botId 或非属主越权传 targetNodeId -> 400
        mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_bot_mismatch", null, "bot_wg_ops", "越权指定其他Bot",
                                "home", "r_main", List.of(3L), true, null, null, "gbot_main_dev"))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.data.errorCode").value("ORCA_BOT_MISMATCH"));

        mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_node_forbid1", "win_wg_secret_node_24h", "bot_wg_dev", "越权指定节点",
                                "home", "r_main", List.of(3L), true, null, null, "gbot_main_dev"))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.data.errorCode").value("ORCA_TARGET_NODE_FORBIDDEN"));

        // 7. 属主节点离线时依然允许排队，且发起人可取消排队并撤销状态胶囊
        relayService.heartbeat("wg", new HeartbeatRequest(
                "win_wg_secret_node_24h", "WG-Home-Win32G-SecretHost", "windows", "wao-cli/0.12.0",
                true, false, List.of(), null, null));
        var queued = mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_cancel_sh_1", null, null, null,
                                "new_chat", "r_direct", List.of(1L), true, null, "离线排队取消测试", "gbot_main_dev"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.dispatch.status").value("queued"))
                .andReturn();
        String cancelId = json.readTree(queued.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .path("data").path("dispatch").path("id").asText();

        mvc.perform(post("/api/orca/dispatches/" + cancelId + "/cancel"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("cancelled"))
                .andExpect(jsonPath("$.data.targetNodeId").doesNotExist());
        assertThat(conversationService.page("wd", "r_direct", Long.MAX_VALUE, "").conversions()).isEmpty();

        // 8. 属主本人传入自己的 groupBotId 亦可兼容创建，且本人响应保留 targetNodeId
        var selfTwinDispatch = mvc.perform(post("/api/orca/dispatches")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(json.writeValueAsString(new CreateDispatchRequest(
                                "req_self_twin_1", null, "bot_wd_self", "娃弟本机助手",
                                "home", "r_main", List.of(3L), false, null, "本人分身兼容测试", "gbot_main_wd_self"))))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.dispatch.status").value("queued"))
                .andExpect(jsonPath("$.data.dispatch.groupBotId").value("gbot_main_wd_self"))
                .andExpect(jsonPath("$.data.dispatch.targetNodeId").value("mac_wd_local_1111"))
                .andReturn();
        String selfTwinId = json.readTree(selfTwinDispatch.getResponse().getContentAsString(StandardCharsets.UTF_8))
                .path("data").path("dispatch").path("id").asText();
        mvc.perform(post("/api/orca/dispatches/" + selfTwinId + "/cancel"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("cancelled"));
    }
}
