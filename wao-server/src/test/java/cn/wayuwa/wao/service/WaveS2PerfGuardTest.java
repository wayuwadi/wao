package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.AuthSessionManager;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.AreaController;
import cn.wayuwa.wao.controller.DrawingFileController;
import cn.wayuwa.wao.controller.FileController;
import cn.wayuwa.wao.controller.ImageController;
import cn.wayuwa.wao.controller.MemberController;
import cn.wayuwa.wao.controller.NotePolishVersionController;
import cn.wayuwa.wao.controller.SharedChatController;
import cn.wayuwa.wao.controller.VoiceRecordingController;
import cn.wayuwa.wao.domain.AiAssistantRunEntity;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.dto.ChatAskAiDtos.AiAskDto;
import cn.wayuwa.wao.dto.ChatBranchDtos.ThreadSummary;
import cn.wayuwa.wao.dto.CreateDrawingFileRequest;
import cn.wayuwa.wao.dto.CreateProjectRequest;
import cn.wayuwa.wao.dto.CreateSharedChatMessageRequest;
import cn.wayuwa.wao.dto.CreateTaskRequest;
import cn.wayuwa.wao.dto.PatchProjectRequest;
import cn.wayuwa.wao.dto.PatchTaskRequest;
import cn.wayuwa.wao.dto.RenameDrawingFileRequest;
import cn.wayuwa.wao.dto.SaveNotePolishVersionRequest;
import cn.wayuwa.wao.dto.UpdateSharedChatMessageRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.CreateVoiceRecordingRequest;
import cn.wayuwa.wao.dto.VoiceRecordingDtos.PatchVoiceRecordingRequest;
import cn.wayuwa.wao.mapper.AiAssistantRunMapper;
import cn.wayuwa.wao.mapper.AiRunnerNodeMapper;
import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.NotePolishVersionMapper;
import cn.wayuwa.wao.mapper.ProjectMapper;
import cn.wayuwa.wao.mapper.TaskMapper;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * Wave S2 永久性能防回归护栏：
 * <ul>
 *   <li>OPT-04：/api/docs/notes/polish-versions/reading 单条 JOIN doc 消 2N+1 + ETag/304 变更即失效；</li>
 *   <li>OPT-07：ConversationEventStream.onThreadChanged 仅服务在线连接、单次查库、joinedSeq 摘要复用与有界异步派发；</li>
 *   <li>OPT-08：聊天/文件/图床/录音/草图/成员/组织/领域列表 ETag/304 与可选向后兼容 ?limit=&amp;offset=；</li>
 *   <li>OPT-09：TaskService.visibleTaskIds / syncWatermark、ProjectService.listLightweight、MacSync 与 TodoDayService 轻量路径；</li>
 *   <li>OPT-10：AiAssistantService.waitForResult 渐进退避（250→500→1000ms）与等待期轻量状态轮询。</li>
 * </ul>
 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:wave_s2_perf_guard;MODE=MySQL;DB_CLOSE_DELAY=-1")
class WaveS2PerfGuardTest {

    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper objectMapper;
    @Autowired NotePolishVersionMapper notePolishVersionMapper;
    @Autowired KnowledgeService knowledgeService;
    @Autowired SharedChatService sharedChatService;
    @Autowired FileService fileService;
    @Autowired ImageService imageService;
    @Autowired VoiceRecordingService voiceRecordingService;
    @Autowired DrawingFileService drawingFileService;
    @Autowired MemberService memberService;
    @Autowired AreaService areaService;
    @Autowired TaskService taskService;
    @Autowired ProjectService projectService;
    @Autowired TaskMapper taskMapper;
    @Autowired ProjectMapper projectMapper;
    @Autowired WorkItemNumberService workItemNumberService;
    @Autowired AiAssistantRunMapper aiAssistantRunMapper;

    @BeforeEach
    void initSchema() {
        for (String table : List.of(
                "note_polish_version", "note_source_asset_ref", "doc_asset_ref", "member_note_asset", "private_note_asset",
                "doc_link", "doc", "kb_folder", "kb",
                "shared_chat_reaction", "shared_chat_message_read", "shared_chat_message",
                "file_blob", "image_item", "image_blob", "voice_recording", "voice_recording_folder",
                "drawing_public_share", "drawing_file_version", "drawing_group_assignment",
                "drawing_group", "drawing_file",
                "wao_todo_day_note_context", "wao_todo_task_day_entry", "wao_todo_task_day_event", "wao_todo_recording_scope",
                "im_message_conversion", "system_setting",
                "task_mention", "task_member_access", "work_item_number", "task", "project",
                "ai_assistant_run", "area", "org", "member")) {
            jdbc.execute("DROP TABLE IF EXISTS " + table);
        }

        jdbc.execute("""
                CREATE TABLE member (
                    id VARCHAR(32) PRIMARY KEY,
                    name VARCHAR(64) NOT NULL,
                    initial VARCHAR(16),
                    role VARCHAR(64),
                    color VARCHAR(16),
                    directory_visible TINYINT(1) NOT NULL DEFAULT 1,
                    ord INT DEFAULT 0
                )
                """);
        jdbc.execute("""
                CREATE TABLE org (
                    id VARCHAR(32) PRIMARY KEY,
                    name VARCHAR(128) NOT NULL,
                    member_count INT NOT NULL DEFAULT 0
                )
                """);
        jdbc.execute("""
                CREATE TABLE area (
                    id VARCHAR(32) PRIMARY KEY,
                    name VARCHAR(64) NOT NULL,
                    color VARCHAR(16) NOT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE project (
                    id VARCHAR(32) PRIMARY KEY,
                    name VARCHAR(128) NOT NULL,
                    area VARCHAR(32) NOT NULL,
                    status VARCHAR(16) NOT NULL,
                    health VARCHAR(16) NOT NULL,
                    progress INT NOT NULL DEFAULT 0,
                    owner_id VARCHAR(32) NOT NULL,
                    start_date VARCHAR(16),
                    due_date VARCHAR(16),
                    visibility VARCHAR(64),
                    updated_label VARCHAR(32),
                    goal VARCHAR(512),
                    detail_json TEXT,
                    notify_enabled TINYINT(1) NOT NULL DEFAULT 1
                )
                """);
        jdbc.execute("""
                CREATE TABLE task (
                    id VARCHAR(32) PRIMARY KEY,
                    parent_task_id VARCHAR(32) NULL,
                    sort_order INT NULL,
                    title VARCHAR(256) NOT NULL,
                    project_id VARCHAR(32) NOT NULL,
                    status VARCHAR(16) NOT NULL,
                    pr CHAR(2) NOT NULL,
                    owner_id VARCHAR(32) NOT NULL,
                    created_by VARCHAR(32) NULL,
                    created_at TIMESTAMP NULL,
                    updated_at TIMESTAMP NULL,
                    start_date VARCHAR(16),
                    due_date VARCHAR(16),
                    waiting VARCHAR(64),
                    description TEXT,
                    detail_json TEXT,
                    completed_at TIMESTAMP NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE system_setting (
                    cfg_key VARCHAR(128) PRIMARY KEY,
                    cfg_value TEXT,
                    updated_at TIMESTAMP(6) NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_message_conversion (
                    id VARCHAR(32) PRIMARY KEY,
                    room_id VARCHAR(32) NOT NULL,
                    seq BIGINT NOT NULL,
                    kind VARCHAR(16) NOT NULL,
                    creator_id VARCHAR(32) NOT NULL,
                    target_id VARCHAR(64) NOT NULL,
                    status VARCHAR(16) NOT NULL DEFAULT 'active',
                    meta_json TEXT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
                )
                """);
        jdbc.execute("""
                CREATE TABLE task_mention (
                    mentioned_member_id VARCHAR(32) NOT NULL,
                    event_id VARCHAR(160) NOT NULL,
                    task_id VARCHAR(32) NOT NULL,
                    sub_id VARCHAR(64) NOT NULL DEFAULT '',
                    comment_ordinal INT NOT NULL,
                    author_member_id VARCHAR(32) NULL,
                    comment_text TEXT NOT NULL,
                    occurred_at TIMESTAMP NULL,
                    PRIMARY KEY (mentioned_member_id, event_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE task_member_access (
                    task_id VARCHAR(32) NOT NULL,
                    member_id VARCHAR(32) NOT NULL,
                    granted_by VARCHAR(32) NOT NULL DEFAULT '',
                    PRIMARY KEY (task_id, member_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE work_item_number (
                    sequence_id BIGINT AUTO_INCREMENT PRIMARY KEY,
                    item_key VARCHAR(128) NOT NULL UNIQUE
                )
                """);
        jdbc.execute("""
                CREATE TABLE kb (
                    id VARCHAR(32) PRIMARY KEY,
                    name VARCHAR(128) NOT NULL,
                    icon VARCHAR(64),
                    color VARCHAR(16),
                    project_id VARCHAR(32),
                    auto TINYINT(1) NOT NULL DEFAULT 0,
                    description VARCHAR(512),
                    group_id VARCHAR(32),
                    perm VARCHAR(32) NOT NULL DEFAULT '仅自己',
                    owner_id VARCHAR(32),
                    ord INT NOT NULL DEFAULT 0,
                    notes TINYINT(1) NOT NULL DEFAULT 0,
                    directory_json TEXT,
                    deleted_at TIMESTAMP NULL,
                    deleted_by VARCHAR(32) NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE kb_folder (
                    id VARCHAR(32) PRIMARY KEY,
                    kb_id VARCHAR(32) NOT NULL,
                    name VARCHAR(128) NOT NULL,
                    ord INT NOT NULL DEFAULT 0,
                    deleted_at TIMESTAMP NULL,
                    cascade_del TINYINT(1) NOT NULL DEFAULT 0
                )
                """);
        jdbc.execute("""
                CREATE TABLE doc (
                    id VARCHAR(32) PRIMARY KEY,
                    kb_id VARCHAR(32) NOT NULL,
                    folder_id VARCHAR(32) NOT NULL,
                    title VARCHAR(256) NOT NULL,
                    page_type VARCHAR(32) DEFAULT 'document',
                    drawing_id VARCHAR(32) NULL,
                    author_id VARCHAR(32) NOT NULL,
                    auto TINYINT(1) NOT NULL DEFAULT 0,
                    system_generated TINYINT(1) NOT NULL DEFAULT 0,
                    auto_polish_disabled TINYINT(1) NOT NULL DEFAULT 0,
                    created_label VARCHAR(32),
                    updated_label VARCHAR(32),
                    blocks_json TEXT,
                    content_json TEXT,
                    content_markdown TEXT,
                    content_version INT,
                    tags_json TEXT,
                    links_json TEXT,
                    ord INT NOT NULL DEFAULT 0,
                    created_at TIMESTAMP NULL,
                    updated_at TIMESTAMP NULL,
                    rev INT NOT NULL DEFAULT 1,
                    deleted_at TIMESTAMP NULL,
                    deleted_by VARCHAR(32) NULL,
                    cascade_del TINYINT(1) NOT NULL DEFAULT 0,
                    archived_at TIMESTAMP NULL,
                    archived_by VARCHAR(32) NULL,
                    auto_sync_scope VARCHAR(64) NULL,
                    auto_sync_date DATE NULL,
                    auto_sync_version BIGINT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE doc_link (
                    source_doc_id VARCHAR(32) NOT NULL,
                    target_doc_id VARCHAR(32) NOT NULL,
                    PRIMARY KEY (source_doc_id, target_doc_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE note_source_asset_ref (
                    snapshot_id VARCHAR(64) NOT NULL,
                    asset_type VARCHAR(16) NOT NULL,
                    asset_id VARCHAR(64) NOT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE doc_asset_ref (
                    asset_type VARCHAR(16) NOT NULL,
                    asset_id VARCHAR(64) NOT NULL,
                    doc_id VARCHAR(32) NOT NULL,
                    PRIMARY KEY (asset_type, asset_id, doc_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE member_note_asset (
                    asset_type VARCHAR(16) NOT NULL,
                    asset_id VARCHAR(64) NOT NULL,
                    member_id VARCHAR(32) NOT NULL,
                    PRIMARY KEY (asset_type, asset_id, member_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE private_note_asset (
                    asset_type VARCHAR(16) NOT NULL,
                    asset_id VARCHAR(64) NOT NULL,
                    PRIMARY KEY (asset_type, asset_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE note_polish_version (
                    doc_id VARCHAR(32) NOT NULL,
                    member_id VARCHAR(32) NOT NULL,
                    source_markdown LONGTEXT NOT NULL,
                    polished_markdown LONGTEXT NOT NULL,
                    updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
                    verified_ai_job_id VARCHAR(64) NULL,
                    source_body_fingerprint VARCHAR(64) NULL,
                    verified_output_fingerprint VARCHAR(64) NULL,
                    source_rev INT NULL,
                    verified_at TIMESTAMP(6) NULL,
                    PRIMARY KEY (doc_id, member_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE shared_chat_message (
                    id VARCHAR(32) PRIMARY KEY,
                    member_id VARCHAR(32),
                    client_token VARCHAR(64),
                    source VARCHAR(16) NOT NULL,
                    external_sender_id VARCHAR(64),
                    external_sender_name VARCHAR(128),
                    content TEXT,
                    image_id VARCHAR(64),
                    image_name VARCHAR(255),
                    reply_to_id VARCHAR(32),
                    deleted TINYINT(1) NOT NULL DEFAULT 0,
                    feishu_chat_id VARCHAR(128),
                    feishu_message_id VARCHAR(128),
                    feishu_source_hash VARCHAR(64),
                    feishu_status VARCHAR(32),
                    feishu_error VARCHAR(512),
                    created_at TIMESTAMP(6) NOT NULL,
                    updated_at TIMESTAMP(6) NOT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE shared_chat_message_read (
                    id VARCHAR(32) PRIMARY KEY,
                    message_id VARCHAR(32) NOT NULL,
                    reader_key VARCHAR(64) NOT NULL,
                    member_id VARCHAR(32),
                    source VARCHAR(16) NOT NULL,
                    read_at TIMESTAMP(6) NOT NULL,
                    UNIQUE (message_id, reader_key)
                )
                """);
        jdbc.execute("""
                CREATE TABLE shared_chat_reaction (
                    id VARCHAR(32) PRIMARY KEY,
                    message_id VARCHAR(32) NOT NULL,
                    reactor_key VARCHAR(64) NOT NULL,
                    member_id VARCHAR(32),
                    reactor_name VARCHAR(64),
                    emoji_type VARCHAR(32) NOT NULL,
                    source VARCHAR(16) NOT NULL,
                    feishu_reaction_id VARCHAR(128) NULL,
                    created_at TIMESTAMP(6) NOT NULL,
                    UNIQUE (message_id, reactor_key, emoji_type)
                )
                """);
        jdbc.execute("""
                CREATE TABLE file_blob (
                    id VARCHAR(64) PRIMARY KEY,
                    name VARCHAR(255) NOT NULL,
                    display_name VARCHAR(255) NULL,
                    content_type VARCHAR(128) NOT NULL,
                    byte_size BIGINT NOT NULL,
                    created_by VARCHAR(64) NOT NULL,
                    project_id VARCHAR(32) NULL,
                    created_at TIMESTAMP(6) NOT NULL,
                    content BLOB NULL,
                    object_key VARCHAR(255) NULL,
                    content_hash VARCHAR(64) NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE image_item (
                    id VARCHAR(64) PRIMARY KEY,
                    ord INT NOT NULL DEFAULT 0,
                    payload TEXT NOT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE image_blob (
                    id VARCHAR(64) PRIMARY KEY,
                    name VARCHAR(255) NOT NULL,
                    content_type VARCHAR(128) NOT NULL,
                    byte_size BIGINT NOT NULL,
                    source VARCHAR(128) NULL,
                    project_id VARCHAR(32) NULL,
                    content_hash VARCHAR(64) NULL,
                    dedupe_key VARCHAR(64) NULL,
                    object_key VARCHAR(255) NULL,
                    object_content_type VARCHAR(128) NULL,
                    object_byte_size BIGINT NULL,
                    object_hash VARCHAR(64) NULL,
                    preview_key VARCHAR(255) NULL,
                    original_archive_key VARCHAR(255) NULL,
                    created_at TIMESTAMP(6) NOT NULL,
                    content BLOB NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE voice_recording_folder (
                    id VARCHAR(32) PRIMARY KEY,
                    owner_member_id VARCHAR(32) NOT NULL,
                    name VARCHAR(80) NOT NULL,
                    sort_order INT NOT NULL DEFAULT 0,
                    created_at TIMESTAMP(6) NOT NULL,
                    updated_at TIMESTAMP(6) NOT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE voice_recording (
                    id VARCHAR(32) PRIMARY KEY,
                    owner_member_id VARCHAR(32) NOT NULL,
                    folder_id VARCHAR(32) NULL,
                    source VARCHAR(32) NOT NULL,
                    external_voice_id VARCHAR(128) NOT NULL,
                    external_version INT NOT NULL DEFAULT 1,
                    title VARCHAR(255) NOT NULL,
                    recorded_at BIGINT NOT NULL,
                    duration_ms BIGINT NOT NULL DEFAULT 0,
                    transcript_text LONGTEXT NOT NULL,
                    raw_html LONGTEXT NULL,
                    share_token VARCHAR(255) NULL,
                    editable_markdown LONGTEXT NULL,
                    user_edited TINYINT(1) NOT NULL DEFAULT 0,
                    wao_analysis_json LONGTEXT NULL,
                    wao_template_id VARCHAR(64) NULL,
                    archived_doc_id VARCHAR(32) NULL,
                    created_at TIMESTAMP(6) NOT NULL,
                    updated_at TIMESTAMP(6) NOT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE drawing_file (
                    id VARCHAR(32) PRIMARY KEY,
                    owner_member_id VARCHAR(32) NOT NULL,
                    title VARCHAR(128) NOT NULL,
                    engine VARCHAR(32) NOT NULL DEFAULT 'excalidraw',
                    scene_json LONGTEXT NOT NULL,
                    revision INT NOT NULL DEFAULT 1,
                    knowledge_doc_id VARCHAR(32) NULL,
                    created_at TIMESTAMP(6) NOT NULL,
                    updated_at TIMESTAMP(6) NOT NULL,
                    deleted_at TIMESTAMP(6) NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE drawing_file_version (
                    file_id VARCHAR(32) NOT NULL,
                    revision INT NOT NULL,
                    scene_json LONGTEXT NOT NULL,
                    created_at TIMESTAMP(6) NOT NULL,
                    PRIMARY KEY (file_id, revision)
                )
                """);
        jdbc.execute("""
                CREATE TABLE drawing_group (
                    id VARCHAR(32) PRIMARY KEY,
                    member_id VARCHAR(32) NOT NULL,
                    name VARCHAR(128) NOT NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE drawing_group_assignment (
                    member_id VARCHAR(32) NOT NULL,
                    file_id VARCHAR(32) NOT NULL,
                    group_id VARCHAR(32) NOT NULL,
                    PRIMARY KEY (member_id, file_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE drawing_public_share (
                    id VARCHAR(32) PRIMARY KEY,
                    drawing_id VARCHAR(32) NOT NULL,
                    revoked_at TIMESTAMP(6) NULL
                )
                """);
        jdbc.execute("""
                CREATE TABLE wao_todo_recording_scope (
                    id INT PRIMARY KEY,
                    started_at TIMESTAMP
                )
                """);
        jdbc.execute("""
                CREATE TABLE wao_todo_task_day_event (
                    id BIGINT AUTO_INCREMENT PRIMARY KEY,
                    member_id VARCHAR(64),
                    task_id VARCHAR(64),
                    occurred_at TIMESTAMP,
                    business_date DATE,
                    event_type VARCHAR(32),
                    actor_id VARCHAR(64),
                    before_snapshot VARCHAR(4000),
                    after_snapshot VARCHAR(4000),
                    operation_id VARCHAR(64)
                )
                """);
        jdbc.execute("""
                CREATE TABLE wao_todo_task_day_entry (
                    member_id VARCHAR(64) NOT NULL,
                    task_id VARCHAR(64) NOT NULL,
                    business_date DATE NOT NULL,
                    first_at TIMESTAMP,
                    last_at TIMESTAMP,
                    snapshot VARCHAR(4000),
                    PRIMARY KEY (member_id, task_id, business_date)
                )
                """);
        jdbc.execute("""
                CREATE TABLE wao_todo_day_note_context (
                    doc_id VARCHAR(32),
                    member_id VARCHAR(64),
                    business_date DATE,
                    late BOOLEAN,
                    task_id VARCHAR(64)
                )
                """);
        jdbc.execute("""
                CREATE TABLE ai_assistant_run (
                    id VARCHAR(32) PRIMARY KEY,
                    member_id VARCHAR(64) NOT NULL,
                    ai_capability_id VARCHAR(64),
                    requested_model VARCHAR(64),
                    reasoning_effort VARCHAR(32),
                    usage_purpose VARCHAR(64),
                    web_search_enabled TINYINT(1) DEFAULT 0,
                    status VARCHAR(32) NOT NULL,
                    prompt_text LONGTEXT,
                    web_context LONGTEXT,
                    response_text LONGTEXT,
                    error_text TEXT,
                    reference_image_ids VARCHAR(255),
                    conversation_id VARCHAR(64),
                    user_message_id VARCHAR(64),
                    runner_id VARCHAR(64),
                    claim_token VARCHAR(64),
                    claimed_at TIMESTAMP(6),
                    finished_at TIMESTAMP(6),
                    created_at TIMESTAMP(6),
                    updated_at TIMESTAMP(6)
                )
                """);

        jdbc.update("INSERT INTO member(id, name, initial, role, color, directory_visible) VALUES "
                + "('wg','娃哥','娃','admin','#6655BE',1),('wd','娃弟','弟','member','#2c8a5b',1)");
        jdbc.update("INSERT INTO org(id, name) VALUES ('org-1', 'WAO 实验室')");
        jdbc.update("INSERT INTO area(id, name, color) VALUES ('career','事业','#4358d6'),('life','生活','#2c8a5b')");
        jdbc.update("INSERT INTO kb(id, name, perm, owner_id, notes) VALUES ('kb-notes','小记','仅自己','wg',1)");
        jdbc.update("INSERT INTO kb_folder(id, kb_id, name, ord) VALUES ('kb-notes-f','kb-notes','默认',0)");
    }

    // ==================== OPT-04 ====================

    @Test
    void opt04ReadingUsesSingleJoinDocSqlWithoutNPlusOneAndSupportsFreshEtag304() throws Exception {
        LocalDateTime t0 = LocalDateTime.of(2026, 12, 31, 10, 0, 0);
        // 两条匹配、一条原文已变更（过期润色）、一条已软删除
        jdbc.update("INSERT INTO doc(id, kb_id, folder_id, title, author_id, content_version, content_markdown, rev, created_at, updated_at) "
                + "VALUES ('n1','kb-notes','kb-notes-f','小记1','wg',1,'原文一',2,?,?)", t0, t0);
        jdbc.update("INSERT INTO doc(id, kb_id, folder_id, title, author_id, content_version, content_markdown, rev, created_at, updated_at) "
                + "VALUES ('n2','kb-notes','kb-notes-f','小记2','wg',1,'原文二',3,?,?)", t0, t0);
        jdbc.update("INSERT INTO doc(id, kb_id, folder_id, title, author_id, content_version, content_markdown, rev, created_at, updated_at) "
                + "VALUES ('n3','kb-notes','kb-notes-f','小记3','wg',1,'已修改的新正文',4,?,?)", t0, t0);
        jdbc.update("INSERT INTO doc(id, kb_id, folder_id, title, author_id, content_version, content_markdown, rev, created_at, updated_at, deleted_at) "
                + "VALUES ('n4','kb-notes','kb-notes-f','已删','wg',1,'原文四',1,?,?,?)", t0, t0, t0);
        jdbc.update("INSERT INTO note_polish_version(doc_id, member_id, source_markdown, polished_markdown, updated_at) VALUES "
                + "('n1','wg','原文一','润色一',?), ('n2','wg','原文二','润色二',?), "
                + "('n3','wg','旧原文三','旧润色三',?), ('n4','wg','原文四','润色四',?)", t0, t0, t0, t0);

        KnowledgeService knowledgeMock = mock(KnowledgeService.class);
        NotePolishVersionService polishService = new NotePolishVersionService(knowledgeMock, notePolishVersionMapper);
        CurrentMember currentMember = mock(CurrentMember.class);
        when(currentMember.id(any())).thenReturn("wg");
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new NotePolishVersionController(polishService, currentMember))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        // 1) /reading 首次 200：仅返回 n1/n2，且绝对不调用 knowledge.getDoc()（2N+1 -> 1 SQL）
        MvcResult firstReading = mvc.perform(get("/api/docs/notes/polish-versions/reading"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data.length()").value(2))
                .andExpect(jsonPath("$.data[0].docId").value("n1"))
                .andExpect(jsonPath("$.data[0].sourceRev").value(2))
                .andExpect(jsonPath("$.data[0].polishedMarkdown").value("润色一"))
                .andReturn();
        verify(knowledgeMock, never()).getDoc(anyString());
        String readingEtag1 = firstReading.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(readingEtag1).isNotBlank();

        // 2) 携带 If-None-Match 命中 304
        mvc.perform(get("/api/docs/notes/polish-versions/reading").header(HttpHeaders.IF_NONE_MATCH, readingEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().string(HttpHeaders.ETAG, readingEtag1));

        // 3) 关联 doc.rev / updated_at / content_markdown 变化后立即失效，绝不返回陈旧 304
        jdbc.update("UPDATE doc SET rev = 3, content_markdown = '原文一更新', updated_at = ? WHERE id = 'n1'",
                t0.plusMinutes(1));
        MvcResult afterDocEdit = mvc.perform(get("/api/docs/notes/polish-versions/reading")
                        .header(HttpHeaders.IF_NONE_MATCH, readingEtag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].docId").value("n2"))
                .andReturn();
        String readingEtag2 = afterDocEdit.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(readingEtag2).isNotEqualTo(readingEtag1);

        // 4) 关联 doc 软删除后立即失效
        jdbc.update("UPDATE doc SET deleted_at = ? WHERE id = 'n2'", t0.plusMinutes(2));
        MvcResult afterDocDelete = mvc.perform(get("/api/docs/notes/polish-versions/reading")
                        .header(HttpHeaders.IF_NONE_MATCH, readingEtag2))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(0))
                .andReturn();
        assertThat(afterDocDelete.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(readingEtag2);

        // 5) /polish-versions 同样支持 ETag/304 并在润色更新后立即失效
        MvcResult firstList = mvc.perform(get("/api/docs/notes/polish-versions"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String listEtag1 = firstList.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(listEtag1).isNotBlank();
        mvc.perform(get("/api/docs/notes/polish-versions").header(HttpHeaders.IF_NONE_MATCH, listEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, listEtag1));

        jdbc.update("UPDATE note_polish_version SET polished_markdown = '更新后润色', updated_at = ? WHERE doc_id = 'n1'",
                t0.plusMinutes(3));
        MvcResult afterPolishUpdate = mvc.perform(get("/api/docs/notes/polish-versions")
                        .header(HttpHeaders.IF_NONE_MATCH, listEtag1))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(afterPolishUpdate.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(listEtag1);
        verify(knowledgeMock, never()).getDoc(anyString());
    }

    // ==================== OPT-07 ====================

    @Test
    void opt07OnThreadChangedDeduplicatesDbLookupsAndDispatchesAsynchronouslyWithoutBlocking() throws Exception {
        ConversationConversionMapper conversions = mock(ConversationConversionMapper.class);
        ConversationMapper convMapper = mock(ConversationMapper.class);
        ConversationService convService = mock(ConversationService.class);
        ChatAskAiService askService = mock(ChatAskAiService.class);

        when(conversions.eligibleRecipients("r1", 10L))
                .thenReturn(List.of("m1", "m2", "m3", "m4", "off1", "off2"));

        // (A) 无人在线时零额外查库
        ConversationEventStream syncStream = new ConversationEventStream(conversions, objectMapper);
        ReflectionTestUtils.setField(syncStream, "conversationMapper", convMapper);
        ReflectionTestUtils.setField(syncStream, "conversationServiceProvider", staticProvider(convService));
        ReflectionTestUtils.setField(syncStream, "chatAskAiServiceProvider", staticProvider(askService));
        try {
            syncStream.subscribe("unrelated-member");
            syncStream.onThreadChanged(new ConversationThreadChangedEvent("r1", 10L, 12L, "created", 1L));
            verify(convMapper, never()).access(anyString(), anyString());
            verify(convMapper, never()).messageBySeq(anyString(), anyString(), anyLong());
            verify(askService, never()).hydrateForPage(anyString(), anyString(), anyCollection());
            verify(convService, never()).computeThreadSummary(anyString(), anyLong(), anyLong());

            // (B) 4 个在线接收方（m1/m2/m3 joinedSeq=0，m4 joinedSeq=5）+ 2 个离线：
            // messageBySeq 仅查 1 次，hydrateForPage 仅查 1 次，computeThreadSummary 按 joinedSeq 仅查 2 次
            when(convMapper.access("r1", "m1")).thenReturn(new ConversationMapper.Access(0L, 12L, "m1", false, false));
            when(convMapper.access("r1", "m2")).thenReturn(new ConversationMapper.Access(0L, 12L, "m1", false, false));
            when(convMapper.access("r1", "m3")).thenReturn(new ConversationMapper.Access(0L, 12L, "m1", false, true));
            when(convMapper.access("r1", "m4")).thenReturn(new ConversationMapper.Access(5L, 12L, "m1", false, false));

            ConversationMapper.Message aiBotMsg = new ConversationMapper.Message(
                    12L, "bot:" + ChatAskAiService.BOT_ID, "AI 助手", "分支答复", 10L, null,
                    null, null, LocalDateTime.now(), 1, false, "secret-nonce", null, null, null, null,
                    false, false, 0, null, null, false, 10L, null);
            when(convMapper.messageBySeq(eq("r1"), anyString(), eq(12L))).thenReturn(aiBotMsg);
            AiAskDto askDto = new AiAskDto("ask1", 10L, 12L, "m1", "娃哥", "running",
                    false, "model", null, 1, false, true, LocalDateTime.now());
            when(askService.hydrateForPage(anyString(), eq("r1"), eq(List.of(12L)))).thenReturn(List.of(askDto));
            when(convService.computeThreadSummary("r1", 0L, 10L))
                    .thenReturn(new ThreadSummary(10L, 2, List.of("娃哥"), LocalDateTime.now(), null, null, true, false));
            when(convService.computeThreadSummary("r1", 5L, 10L))
                    .thenReturn(new ThreadSummary(10L, 1, List.of("娃哥"), LocalDateTime.now(), null, null, true, false));

            Map<String, List<String>> receivedByMember = new java.util.concurrent.ConcurrentHashMap<>();
            @SuppressWarnings("unchecked")
            var clients = (java.util.concurrent.ConcurrentHashMap<String, Set<SseEmitter>>)
                    ReflectionTestUtils.getField(syncStream, "clients");
            for (String m : List.of("m1", "m2", "m3", "m4")) {
                List<String> events = Collections.synchronizedList(new ArrayList<>());
                receivedByMember.put(m, events);
                clients.computeIfAbsent(m, k -> java.util.concurrent.ConcurrentHashMap.newKeySet()).add(new SseEmitter(60_000L) {
                    @Override public void send(SseEventBuilder builder) {
                        builder.build().forEach(p -> events.add(String.valueOf(p.getData())));
                    }
                });
            }

            syncStream.onThreadChanged(new ConversationThreadChangedEvent("r1", 10L, 12L, "updated", 2L));

            verify(convMapper, times(1)).messageBySeq(eq("r1"), anyString(), eq(12L));
            verify(askService, times(1)).hydrateForPage(anyString(), eq("r1"), eq(List.of(12L)));
            verify(convService, times(1)).computeThreadSummary("r1", 0L, 10L);
            verify(convService, times(1)).computeThreadSummary("r1", 5L, 10L);
            // 非发送者绝不收到发送者 nonce，且 canCancel 按接收方权限精确计算（m1 发起人/群主=true，m3 群管=true，m2/m4 普通成员=false）
            assertThat(String.join("\n", receivedByMember.get("m1")))
                    .doesNotContain("secret-nonce").contains("\"canCancel\":true").contains("\"replyCount\":2");
            assertThat(String.join("\n", receivedByMember.get("m2")))
                    .doesNotContain("secret-nonce").contains("\"canCancel\":false").contains("\"replyCount\":2");
            assertThat(String.join("\n", receivedByMember.get("m3")))
                    .contains("\"canCancel\":true");
            assertThat(String.join("\n", receivedByMember.get("m4")))
                    .contains("\"canCancel\":false").contains("\"replyCount\":1");
        } finally {
            syncStream.close();
        }

        // (C) 有界异步派发队列：慢客户端 emitter.send 阻塞 350ms 时，onThreadChanged 立即返回，且在后台线程送达
        ConversationEventStream asyncStream = new ConversationEventStream(
                conversions, objectMapper, ConversationEventStream.DEFAULT_TIMEOUT_MS, true);
        ReflectionTestUtils.setField(asyncStream, "conversationMapper", convMapper);
        ReflectionTestUtils.setField(asyncStream, "conversationServiceProvider", staticProvider(convService));
        try {
            assertThat(asyncStream.isAsyncDispatchEnabled()).isTrue();
            CountDownLatch delivered = new CountDownLatch(2);
            AtomicReference<String> workerThreadName = new AtomicReference<>();
            SseEmitter slowEmitter = new SseEmitter(60_000L) {
                @Override public void send(SseEventBuilder builder) {
                    workerThreadName.set(Thread.currentThread().getName());
                    try { Thread.sleep(200L); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
                    delivered.countDown();
                }
            };
            @SuppressWarnings("unchecked")
            var asyncClients = (java.util.concurrent.ConcurrentHashMap<String, Set<SseEmitter>>)
                    ReflectionTestUtils.getField(asyncStream, "clients");
            asyncClients.computeIfAbsent("m1", k -> java.util.concurrent.ConcurrentHashMap.newKeySet()).add(slowEmitter);

            long tStart = System.nanoTime();
            asyncStream.onThreadChanged(new ConversationThreadChangedEvent("r1", 10L, 12L, "updated", 3L));
            long callerMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - tStart);
            assertThat(callerMs).isLessThan(150L);
            assertThat(delivered.await(5, TimeUnit.SECONDS)).isTrue();
            assertThat(workerThreadName.get()).startsWith("conversation-sse-dispatch-");
        } finally {
            asyncStream.close();
        }

        // (D) 队列满载时安全丢弃，不抛出异常、不阻塞写请求线程
        ExecutorService tinyPool = new ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(1), new ThreadPoolExecutor.AbortPolicy());
        ConversationEventStream boundedStream = new ConversationEventStream(
                conversions, objectMapper, ConversationEventStream.DEFAULT_TIMEOUT_MS, tinyPool);
        ReflectionTestUtils.setField(boundedStream, "conversationMapper", convMapper);
        ReflectionTestUtils.setField(boundedStream, "conversationServiceProvider", staticProvider(convService));
        CountDownLatch blocker = new CountDownLatch(1);
        try {
            tinyPool.execute(() -> {
                try { blocker.await(5, TimeUnit.SECONDS); } catch (InterruptedException ignored) { Thread.currentThread().interrupt(); }
            });
            @SuppressWarnings("unchecked")
            var bClients = (java.util.concurrent.ConcurrentHashMap<String, Set<SseEmitter>>)
                    ReflectionTestUtils.getField(boundedStream, "clients");
            bClients.computeIfAbsent("m1", k -> java.util.concurrent.ConcurrentHashMap.newKeySet()).add(new SseEmitter(60_000L));
            // 连续派发超过容量 1 的事件不应抛异常
            for (int i = 0; i < 6; i++) {
                boundedStream.onThreadChanged(new ConversationThreadChangedEvent("r1", 10L, 12L, "updated", 10L + i));
            }
        } finally {
            blocker.countDown();
            tinyPool.shutdownNow();
            boundedStream.close();
        }
    }

    // ==================== OPT-08 ====================

    @Test
    void opt08ReadOnlyListsSupportFreshEtag304AndBackwardCompatiblePagination() throws Exception {
        CurrentMember currentMember = mock(CurrentMember.class);
        AtomicReference<String> actor = new AtomicReference<>("wg");
        when(currentMember.id(any())).thenAnswer(inv -> actor.get());
        when(currentMember.idOr(any(), anyString())).thenAnswer(inv -> actor.get());

        MockMvc mvc = MockMvcBuilders.standaloneSetup(
                        new SharedChatController(sharedChatService, currentMember),
                        new FileController(fileService, currentMember, mock(DownloadTicketService.class),
                                mock(AuthSessionManager.class), projectService),
                        new ImageController(imageService, currentMember, projectService),
                        new VoiceRecordingController(voiceRecordingService, currentMember),
                        new DrawingFileController(drawingFileService, currentMember),
                        new MemberController(memberService, mock(AccountAuthService.class), currentMember),
                        new AreaController(areaService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        // 1) SharedChatController: GET /api/chat/messages ETag/304 + 发消息/编辑/已读/表情/换成员立即失效
        var m1 = sharedChatService.create("wg", new CreateSharedChatMessageRequest("tok_12345678", "第一条消息", null));
        MvcResult chat1 = mvc.perform(get("/api/chat/messages"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data.length()").value(1))
                .andReturn();
        String chatEtag1 = chat1.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(chatEtag1).isNotBlank();
        mvc.perform(get("/api/chat/messages").header(HttpHeaders.IF_NONE_MATCH, chatEtag1))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, chatEtag1));

        // 编辑消息（H2 不支持原 editContent 的 MySQL BINARY 语法，直接更新 content + updated_at 验证水印失效） -> ETag 立即变化
        jdbc.update("UPDATE shared_chat_message SET content = '第一条已改', updated_at = ? WHERE id = ?",
                LocalDateTime.now().plusSeconds(1), m1.id());
        String chatEtag2 = mvc.perform(get("/api/chat/messages").header(HttpHeaders.IF_NONE_MATCH, chatEtag1))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(chatEtag2).isNotEqualTo(chatEtag1);

        // 表情回复 -> ETag 立即变化
        sharedChatService.toggleReaction("wg", m1.id(), "THUMBSUP");
        String chatEtag3 = mvc.perform(get("/api/chat/messages").header(HttpHeaders.IF_NONE_MATCH, chatEtag2))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(chatEtag3).isNotEqualTo(chatEtag2);

        // 其他成员 markRead -> ETag 立即变化
        sharedChatService.markRead("wd", m1.id());
        String chatEtag4 = mvc.perform(get("/api/chat/messages").header(HttpHeaders.IF_NONE_MATCH, chatEtag3))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(chatEtag4).isNotEqualTo(chatEtag3);

        // 切换 memberId -> 不同 ETag
        actor.set("wd");
        String chatEtagWd = mvc.perform(get("/api/chat/messages").header(HttpHeaders.IF_NONE_MATCH, chatEtag4))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(chatEtagWd).isNotEqualTo(chatEtag4);
        actor.set("wg");

        // 2) FileController: GET /api/files ETag/304 + 改名/替换失效 + 可选 ?limit=&offset=
        var f1 = fileService.upload(new MockMultipartFile("file", "a.txt", "text/plain", "aaa".getBytes(StandardCharsets.UTF_8)), "wg", null);
        Thread.sleep(5);
        var f2 = fileService.upload(new MockMultipartFile("file", "b.txt", "text/plain", "bbb".getBytes(StandardCharsets.UTF_8)), "wg", null);
        Thread.sleep(5);
        var f3 = fileService.upload(new MockMultipartFile("file", "c.txt", "text/plain", "ccc".getBytes(StandardCharsets.UTF_8)), "wg", null);

        MvcResult filesFull = mvc.perform(get("/api/files"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data.length()").value(3))
                .andReturn();
        String filesEtag1 = filesFull.getResponse().getHeader(HttpHeaders.ETAG);
        mvc.perform(get("/api/files").header(HttpHeaders.IF_NONE_MATCH, filesEtag1))
                .andExpect(status().isNotModified());
        // 分页切片 + 向后兼容
        MvcResult filesPage = mvc.perform(get("/api/files").param("limit", "1").param("offset", "1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].id").value(f2.id()))
                .andReturn();
        assertThat(filesPage.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(filesEtag1);
        mvc.perform(get("/api/files").param("limit", "0")).andExpect(status().isBadRequest());
        mvc.perform(get("/api/files").param("offset", "-1")).andExpect(status().isBadRequest());
        // 重命名展示名后 ETag 必须立即失效
        fileService.renameDisplayName(f1.id(), "重命名后的A");
        String filesEtag2 = mvc.perform(get("/api/files").header(HttpHeaders.IF_NONE_MATCH, filesEtag1))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(filesEtag2).isNotEqualTo(filesEtag1);

        // 3) ImageController: GET /api/images ETag/304 + 可选 ?limit=&offset=
        var img1 = imageService.store(new byte[]{1, 2, 3, 4}, "image/png", "1.png", "上传");
        Thread.sleep(5);
        var img2 = imageService.store(new byte[]{5, 6, 7, 8}, "image/png", "2.png", "上传");
        MvcResult imgsFull = mvc.perform(get("/api/images"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andReturn();
        String imgsEtag1 = imgsFull.getResponse().getHeader(HttpHeaders.ETAG);
        mvc.perform(get("/api/images").header(HttpHeaders.IF_NONE_MATCH, imgsEtag1))
                .andExpect(status().isNotModified());
        mvc.perform(get("/api/images").param("limit", "1").param("offset", "0"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].id").value(img2.id()));
        imageService.delete(img1.id());
        String imgsEtag2 = mvc.perform(get("/api/images").header(HttpHeaders.IF_NONE_MATCH, imgsEtag1))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(imgsEtag2).isNotEqualTo(imgsEtag1);

        // 4) VoiceRecordingController: GET /api/voice-recordings ETag/304 + 变更失效 + 可选 ?limit=&offset=
        var v1 = voiceRecordingService.createRecording("wg", new CreateVoiceRecordingRequest(
                "录音一", "这是第一段转写内容", null, null, null, "manual_web", "ext-1", 1, 1000L, 5000L));
        var v2 = voiceRecordingService.createRecording("wg", new CreateVoiceRecordingRequest(
                "录音二", "这是第二段转写内容", null, null, null, "manual_web", "ext-2", 1, 2000L, 6000L));
        MvcResult vrFull = mvc.perform(get("/api/voice-recordings"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String vrEtag1 = vrFull.getResponse().getHeader(HttpHeaders.ETAG);
        mvc.perform(get("/api/voice-recordings").header(HttpHeaders.IF_NONE_MATCH, vrEtag1))
                .andExpect(status().isNotModified());
        mvc.perform(get("/api/voice-recordings").param("limit", "1").param("offset", "1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].id").value(v1.id()));
        voiceRecordingService.patchRecording("wg", v2.id(), new PatchVoiceRecordingRequest("录音二改名", null, false, null, null, null));
        String vrEtag2 = mvc.perform(get("/api/voice-recordings").header(HttpHeaders.IF_NONE_MATCH, vrEtag1))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(vrEtag2).isNotEqualTo(vrEtag1);

        // 5) DrawingFileController: GET /api/drawings ETag/304 + 变更失效 + 可选 ?limit=&offset=
        var d1 = drawingFileService.create(new CreateDrawingFileRequest("草图一", null), "wg");
        Thread.sleep(5);
        var d2 = drawingFileService.create(new CreateDrawingFileRequest("草图二", null), "wg");
        MvcResult drFull = mvc.perform(get("/api/drawings"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String drEtag1 = drFull.getResponse().getHeader(HttpHeaders.ETAG);
        mvc.perform(get("/api/drawings").header(HttpHeaders.IF_NONE_MATCH, drEtag1))
                .andExpect(status().isNotModified());
        mvc.perform(get("/api/drawings").param("limit", "1").param("offset", "1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].id").value(d1.id()));
        drawingFileService.rename(d2.id(), new RenameDrawingFileRequest("草图二改名"), "wg");
        String drEtag2 = mvc.perform(get("/api/drawings").header(HttpHeaders.IF_NONE_MATCH, drEtag1))
                .andExpect(status().isOk())
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(drEtag2).isNotEqualTo(drEtag1);

        // 6) MemberController: GET /api/members & GET /api/org ETag/304 + 变更失效
        String memEtag1 = mvc.perform(get("/api/members"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        mvc.perform(get("/api/members").header(HttpHeaders.IF_NONE_MATCH, memEtag1))
                .andExpect(status().isNotModified());
        String orgEtag1 = mvc.perform(get("/api/org"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data.memberCount").value(2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        mvc.perform(get("/api/org").header(HttpHeaders.IF_NONE_MATCH, orgEtag1))
                .andExpect(status().isNotModified());
        jdbc.update("INSERT INTO member(id, name, initial, role, color, directory_visible) VALUES ('m3','新成员','新','member','#123456',1)");
        String memEtag2 = mvc.perform(get("/api/members").header(HttpHeaders.IF_NONE_MATCH, memEtag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(3))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(memEtag2).isNotEqualTo(memEtag1);
        String orgEtag2 = mvc.perform(get("/api/org").header(HttpHeaders.IF_NONE_MATCH, orgEtag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.memberCount").value(3))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(orgEtag2).isNotEqualTo(orgEtag1);

        // 7) AreaController: GET /api/areas ETag/304 + 变更失效
        String areaEtag1 = mvc.perform(get("/api/areas"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        mvc.perform(get("/api/areas").header(HttpHeaders.IF_NONE_MATCH, areaEtag1))
                .andExpect(status().isNotModified());
        jdbc.update("INSERT INTO area(id, name, color) VALUES ('health','健康','#10b981')");
        String areaEtag2 = mvc.perform(get("/api/areas").header(HttpHeaders.IF_NONE_MATCH, areaEtag1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(3))
                .andReturn().getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(areaEtag2).isNotEqualTo(areaEtag1);
    }

    // ==================== OPT-09 ====================

    @Test
    void opt09MacSyncFingerprintsAndTodoDayUseLightweightPathsWithoutFullListOrActivityScan() throws Exception {
        // 准备项目和任务数据
        var sharedProj = projectService.create(new CreateProjectRequest("共享项目", "career", "目标", true, false), "wg");
        var privateProj = projectService.create(new CreateProjectRequest("娃弟私有", "career", "私密", false, false), "wd");
        var taskVisible = taskService.create(new CreateTaskRequest("可见任务", sharedProj.id(), "P1", "wg", "2026-12-31", "正文", null), "wg");
        var taskHidden = taskService.create(new CreateTaskRequest("不可见任务", privateProj.id(), "P2", "wd", "2026-12-31", "正文", null), "wd");

        // 1) TaskService.visibleTaskIds 只查询标量 id，绝不读取 detail_json
        TaskMapper taskMapperSpy = spy(taskMapper);
        TaskService isolatedTasks = new TaskService(taskMapperSpy, objectMapper,
                mock(FeishuCommentNotifier.class), mock(FeishuTaskNotifier.class),
                memberService, projectService, workItemNumberService);
        ReflectionTestUtils.setField(isolatedTasks, "jdbc", jdbc);

        Set<String> visibleIds = isolatedTasks.visibleTaskIds("wg");
        assertThat(visibleIds).contains(taskVisible.id()).doesNotContain(taskHidden.id());
        @SuppressWarnings("unchecked")
        ArgumentCaptor<QueryWrapper<TaskEntity>> queryCaptor = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(taskMapperSpy).selectList(queryCaptor.capture());
        assertThat(queryCaptor.getValue().getSqlSelect()).isEqualTo("id");

        // 2) ProjectService.listLightweight 跳过 ProjectActivityService 全扫
        ProjectActivityService activitySpy = mock(ProjectActivityService.class);
        ProjectService isolatedProjects = new ProjectService(projectMapper, objectMapper,
                mock(FeishuTaskNotifier.class), memberService, activitySpy);
        var lightProjects = isolatedProjects.listLightweight("wg");
        assertThat(lightProjects).extracting(p -> p.id()).contains(sharedProj.id()).doesNotContain(privateProj.id());
        verify(activitySpy, never()).forProjects(any());

        // 3) MacSync.fingerprints() 使用 tasks.syncWatermark() 与 projects.listLightweight()，绝不调全量 list()
        TaskService plainTasks = new TaskService(taskMapper, objectMapper,
                mock(FeishuCommentNotifier.class), mock(FeishuTaskNotifier.class),
                memberService, isolatedProjects, workItemNumberService);
        ReflectionTestUtils.setField(plainTasks, "jdbc", jdbc);
        TaskService taskServiceSpy = spy(plainTasks);
        ProjectService projectServiceSpy = spy(isolatedProjects);
        MacSync macSync = new MacSync(null, null, taskServiceSpy, projectServiceSpy, jdbc, objectMapper, null);
        Map<String, String> fp1 = macSync.fingerprints("wg");
        assertThat(fp1).containsKeys("project", "task");
        verify(taskServiceSpy, never()).list(anyString());
        verify(taskServiceSpy).syncWatermark("wg");
        verify(projectServiceSpy, never()).list(anyString());
        verify(projectServiceSpy).listLightweight("wg");
        verify(activitySpy, never()).forProjects(any());

        // 任务与项目修改后指纹立即变化
        taskService.patch(taskVisible.id(), new PatchTaskRequest("可见任务已改", null, null, null, null, null, null), "wg");
        projectService.update(sharedProj.id(), new PatchProjectRequest("共享项目改名", null, null, null, null), "wg");
        Map<String, String> fp2 = macSync.fingerprints("wg");
        assertThat(fp2.get("task")).isNotEqualTo(fp1.get("task"));
        assertThat(fp2.get("project")).isNotEqualTo(fp1.get("project"));

        // 4) TodoDayService.month & day 使用轻量 visibleTaskIds / visibleTasksByIds，绝不调用全量 tasks.list()
        LocalDate day1 = LocalDate.now(ZoneId.of("Asia/Shanghai")).minusDays(2);
        LocalDate day2 = day1.plusDays(1);
        jdbc.update("INSERT INTO wao_todo_recording_scope VALUES (1, ?)", day1.atTime(8, 0));
        String snapOpen = "{\"title\":\"可见任务\",\"status\":\"待办\",\"owner\":\"wg\",\"parts\":[],\"subs\":[],\"start\":\"" + day1 + "\"}";
        String snapDone = snapOpen.replace("待办", "已完成");
        jdbc.update("INSERT INTO wao_todo_task_day_event (member_id, task_id, occurred_at, business_date, event_type, after_snapshot) VALUES (?,?,?,?,?,?)",
                "wg", taskVisible.id(), day1.atTime(8, 0), day1, "BASELINE", snapOpen);
        jdbc.update("INSERT INTO wao_todo_task_day_event (member_id, task_id, occurred_at, business_date, event_type, before_snapshot, after_snapshot) VALUES (?,?,?,?,?,?,?)",
                "wg", taskVisible.id(), day1.atTime(15, 0), day1, "TASK_CHANGED", snapOpen, snapDone);
        jdbc.update("INSERT INTO wao_todo_task_day_event (member_id, task_id, occurred_at, business_date, event_type, after_snapshot) VALUES (?,?,?,?,?,?)",
                "wg", taskHidden.id(), day1.atTime(8, 0), day1, "BASELINE", snapOpen);

        TaskService todoTaskSpy = spy(plainTasks);
        TodoDayService todoDayService = new TodoDayService(jdbc, objectMapper, todoTaskSpy);
        var month = todoDayService.month(day1, day2, "wg");
        assertThat(month.days().get(0).plannedCount()).isEqualTo(1);
        assertThat(month.days().get(0).finishedCount()).isEqualTo(1);
        verify(todoTaskSpy, never()).list(anyString());
        verify(todoTaskSpy).visibleTaskIds("wg");

        var day = todoDayService.day(day1, "wg");
        assertThat(day.tasks()).hasSize(1);
        assertThat(day.tasks().get(0).task().id()).isEqualTo(taskVisible.id());
        assertThat(day.summary().finishedCount()).isEqualTo(1);
        verify(todoTaskSpy, never()).list(anyString());
        verify(todoTaskSpy).visibleTasksByIds(eq("wg"), anyCollection());
    }

    // ==================== OPT-10 ====================

    @Test
    void opt10WaitForResultUsesProgressiveBackoffAndLightweightPollStateUntilTerminal() {
        // 1) 验证退避曲线精确值：前 3s 250ms -> 3~15s 500ms -> 15s 后 1000ms
        assertThat(AiAssistantService.pollIntervalMillis(0L)).isEqualTo(250L);
        assertThat(AiAssistantService.pollIntervalMillis(2_999L)).isEqualTo(250L);
        assertThat(AiAssistantService.pollIntervalMillis(3_000L)).isEqualTo(500L);
        assertThat(AiAssistantService.pollIntervalMillis(14_999L)).isEqualTo(500L);
        assertThat(AiAssistantService.pollIntervalMillis(15_000L)).isEqualTo(1_000L);
        assertThat(AiAssistantService.pollIntervalMillis(60_000L)).isEqualTo(1_000L);

        // 2) 验证真实 H2 SQL：selectPollStateById 返回轻量状态列
        LocalDateTime now = LocalDateTime.now();
        jdbc.update("INSERT INTO ai_assistant_run(id, member_id, status, prompt_text, response_text, created_at, updated_at) "
                + "VALUES ('run-opt10', 'wg', 'secure_running', 'HUGE_PROMPT', NULL, ?, ?)", now, now);
        AiAssistantRunMapper.RunPollState polled = aiAssistantRunMapper.selectPollStateById("run-opt10");
        assertThat(polled).isEqualTo(new AiAssistantRunMapper.RunPollState("run-opt10", "wg", "secure_running"));

        // 3) 模拟 18 秒等待全过程：等待期只查 selectPollStateById，终态后仅执行一次 selectById 读取完整结果
        AiAssistantRunMapper runMapperSpy = spy(aiAssistantRunMapper);
        AiAssistantService aiService = new AiAssistantService(
                runMapperSpy,
                mock(AiRunnerNodeMapper.class),
                mock(AiRunService.class),
                mock(AiAccountService.class),
                mock(DeepSeekApiClient.class),
                mock(AiAssistantConversationService.class),
                mock(AiAssistantAssetService.class),
                mock(RunnerScriptService.class),
                mock(IdeaResearchService.class),
                mock(ReferenceImageService.class),
                Duration.ofMinutes(60),
                Duration.ofMinutes(30));

        AtomicLong virtualNanos = new AtomicLong(0L);
        List<Long> recordedSleeps = new ArrayList<>();
        AtomicInteger pollCount = new AtomicInteger(0);

        AiAssistantRunEntity result = aiService.waitForResult("run-opt10", "wg", null,
                virtualNanos::get,
                millis -> {
                    recordedSleeps.add(millis);
                    long nextMs = TimeUnit.NANOSECONDS.toMillis(virtualNanos.addAndGet(TimeUnit.MILLISECONDS.toNanos(millis)));
                    pollCount.incrementAndGet();
                    if (nextMs >= 18_000L) {
                        jdbc.update("UPDATE ai_assistant_run SET status = 'succeeded', response_text = '完整最终答复文本' WHERE id = 'run-opt10'");
                    }
                });

        assertThat(result.getStatus()).isEqualTo("succeeded");
        assertThat(result.getResponseText()).isEqualTo("完整最终答复文本");
        // 验证退避间隔严格依次包含 250ms、500ms、1000ms，且总轮询次数大幅低于原固定 250ms（72次 -> 39次）
        assertThat(recordedSleeps).contains(250L, 500L, 1_000L);
        assertThat(recordedSleeps.get(0)).isEqualTo(250L);
        assertThat(recordedSleeps.get(recordedSleeps.size() - 1)).isEqualTo(1_000L);
        assertThat(recordedSleeps.size()).isLessThan(45);
        // 关键护栏：等待期间不调 selectById，终态后严格只调用 1 次 selectById
        verify(runMapperSpy, times(1)).selectById("run-opt10");
        verify(runMapperSpy, times(recordedSleeps.size() + 1)).selectPollStateById("run-opt10");
    }

    private static <T> ObjectProvider<T> staticProvider(T instance) {
        return new ObjectProvider<>() {
            @Override public T getObject(Object... args) { return instance; }
            @Override public T getIfAvailable() { return instance; }
            @Override public T getIfUnique() { return instance; }
            @Override public T getObject() { return instance; }
        };
    }
}
