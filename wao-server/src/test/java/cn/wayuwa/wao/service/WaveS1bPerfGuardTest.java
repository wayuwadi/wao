package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.AuthInterceptor;
import cn.wayuwa.wao.auth.AuthProperties;
import cn.wayuwa.wao.auth.AuthSessionManager;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.AutoEvolveController;
import cn.wayuwa.wao.controller.DigitalMemberController;
import cn.wayuwa.wao.controller.DocController;
import cn.wayuwa.wao.controller.DrawingMemberLibraryController;
import cn.wayuwa.wao.controller.HostedPageController;
import cn.wayuwa.wao.controller.KbController;
import cn.wayuwa.wao.controller.PetRepositoryController;
import cn.wayuwa.wao.controller.ProjectController;
import cn.wayuwa.wao.controller.ReferenceImageController;
import cn.wayuwa.wao.controller.TaskController;
import cn.wayuwa.wao.controller.TaskTemplateController;
import cn.wayuwa.wao.controller.TianrenVisualController;
import cn.wayuwa.wao.controller.VaultCliController;
import cn.wayuwa.wao.controller.WorkspaceMcpTokenController;
import cn.wayuwa.wao.domain.HostedPageEntity;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveCurrentResponse;
import cn.wayuwa.wao.dto.AutoEvolveDtos.AutoEvolveRunDto;
import cn.wayuwa.wao.dto.AutoEvolveDtos.QuotaHintDto;
import cn.wayuwa.wao.dto.DocLinkDto;
import cn.wayuwa.wao.dto.PatchDocRequest;
import cn.wayuwa.wao.dto.PatchFolderRequest;
import cn.wayuwa.wao.dto.PatchProjectRequest;
import cn.wayuwa.wao.dto.TaskDetail;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.dto.TaskTemplateRequest;
import cn.wayuwa.wao.mapper.TaskMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.awt.Color;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.security.MessageDigest;
import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * Wave S1-b 永久性能防回归护栏：
 * <ul>
 *   <li>OPT-02：/api/tasks、/api/projects 轻量 ETag/304、零陈旧失效、单次 detail_json 解析与可选过滤参数；</li>
 *   <li>OPT-03：/api/docs/catalog、/api/docs、/api/docs/{id}、/api/kbs 轻量 ETag/304、反链零陈旧、noteBodyMode 与归档定向反链；</li>
 *   <li>OPT-05：8 处只读端点解除误打 no-store 并支持 ETag/304，同时 auth / vault / mcp / materials 严守 no-store 红线。</li>
 * </ul>
 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:wave_s1b_perf_guard;MODE=MySQL;DB_CLOSE_DELAY=-1")
class WaveS1bPerfGuardTest {

    @Autowired JdbcTemplate jdbc;
    @Autowired ObjectMapper objectMapper;
    @Autowired TaskService taskService;
    @Autowired ProjectService projectService;
    @Autowired KnowledgeService knowledgeService;
    @Autowired DrawingMemberLibraryService drawingLibraryService;

    @BeforeEach
    void initSchema() {
        for (String table : List.of(
                "task_member_access", "work_item_number", "task", "project",
                "im_message_conversion", "doc_asset_ref", "private_note_asset",
                "doc_link", "doc", "kb_folder", "kb", "member_preference", "member",
                "drawing_member_library")) {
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
                    title VARCHAR(256) NOT NULL DEFAULT '',
                    page_type VARCHAR(32) NOT NULL DEFAULT 'document',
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
                    auto_sync_scope VARCHAR(128) NULL,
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
                CREATE TABLE doc_asset_ref (
                    asset_type VARCHAR(8) NOT NULL,
                    asset_id VARCHAR(64) NOT NULL,
                    doc_id VARCHAR(32) NOT NULL,
                    PRIMARY KEY (asset_type, asset_id, doc_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE private_note_asset (
                    asset_type VARCHAR(8) NOT NULL,
                    asset_id VARCHAR(64) NOT NULL,
                    PRIMARY KEY (asset_type, asset_id)
                )
                """);
        jdbc.execute("""
                CREATE TABLE im_message_conversion (
                    id VARCHAR(64) PRIMARY KEY,
                    room_id VARCHAR(64) NOT NULL,
                    seq BIGINT NOT NULL,
                    kind VARCHAR(32) NOT NULL,
                    target_id VARCHAR(64) NOT NULL,
                    status VARCHAR(32) NOT NULL DEFAULT 'active'
                )
                """);
        jdbc.execute("""
                CREATE TABLE member_preference (
                    member_id VARCHAR(32) NOT NULL,
                    pref_key VARCHAR(64) NOT NULL,
                    pref_value TEXT NOT NULL,
                    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    PRIMARY KEY (member_id, pref_key)
                )
                """);
        jdbc.execute("""
                CREATE TABLE drawing_member_library (
                    member_id VARCHAR(32) PRIMARY KEY,
                    items_json LONGTEXT NOT NULL
                )
                """);

        jdbc.update("INSERT INTO member(id, name, initial, role, color, directory_visible, ord) VALUES ('wg', '娃哥', '哥', '管理员', '#4358D6', 1, 1)");
        jdbc.update("INSERT INTO member(id, name, initial, role, color, directory_visible, ord) VALUES ('wd', '娃弟', '弟', '成员', '#2E7D4F', 1, 2)");
    }

    @Test
    void tasksAndProjectsSupportEtag304ZeroStaleInvalidationAndOptionalQueryParams() throws Exception {
        jdbc.update("""
                INSERT INTO project(id, name, area, status, health, progress, owner_id, start_date, due_date, visibility, updated_label, goal, detail_json, notify_enabled)
                VALUES ('p1735600000001', '性能专项', 'career', '进行中', '良好', 40, 'wg', '2026-12-01', '2027-01-15', '组织内 2 人', '刚刚', '原目标',
                        '{"members":["wg","wd"],"milestones":[],"msDates":[],"trend":[],"blockers":[],"docs":[],"files":[],"activity":[],"icon":"ri-stack-line","taskGroups":[]}', 1)
                """);
        jdbc.update("""
                INSERT INTO task(id, title, project_id, status, pr, owner_id, created_by, created_at, updated_at, description, detail_json, completed_at, sort_order)
                VALUES ('t1735600000001', '进行中任务', 'p1735600000001', '进行中', 'P1', 'wg', 'wg',
                        TIMESTAMP '2026-12-20 10:00:00', TIMESTAMP '2026-12-30 10:00:00', 'desc-1', '{}', NULL, 1)
                """);
        jdbc.update("""
                INSERT INTO task(id, title, project_id, status, pr, owner_id, created_by, created_at, updated_at, description, detail_json, completed_at, sort_order)
                VALUES ('t1735600000002', '已完成旧任务', 'p1735600000001', '已完成', 'P2', 'wg', 'wg',
                        TIMESTAMP '2026-12-10 10:00:00', TIMESTAMP '2026-12-15 10:00:00', 'desc-2', '{}', TIMESTAMP '2026-12-15 10:00:00', 2)
                """);

        CurrentMember current = mock(CurrentMember.class);
        when(current.idOr(any(), anyString())).thenReturn("wg");
        when(current.id(any())).thenReturn("wg");
        MockMvc mvc = MockMvcBuilders.standaloneSetup(
                        new TaskController(taskService, current, mock(ConversationConversionService.class)),
                        new ProjectController(projectService, current, knowledgeService))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        // 1) GET /api/tasks: 200 with ETag + no-cache, private -> matching If-None-Match returns 304
        MvcResult tasksFirst = mvc.perform(get("/api/tasks"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.length()").value(2))
                .andReturn();
        String tasksEtag = tasksFirst.getResponse().getHeader(HttpHeaders.ETAG);

        mvc.perform(get("/api/tasks").header(HttpHeaders.IF_NONE_MATCH, tasksEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().string(HttpHeaders.ETAG, tasksEtag));

        // 2) Optional query params: includeCompleted=false & updatedAfter=... backward compatible + distinct ETags
        MvcResult activeOnly = mvc.perform(get("/api/tasks").param("includeCompleted", "false"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].id").value("t1735600000001"))
                .andReturn();
        String activeEtag = activeOnly.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(activeEtag).isNotBlank().isNotEqualTo(tasksEtag);
        mvc.perform(get("/api/tasks").param("includeCompleted", "false").header(HttpHeaders.IF_NONE_MATCH, activeEtag))
                .andExpect(status().isNotModified());

        MvcResult delta = mvc.perform(get("/api/tasks").param("updatedAfter", "2026-12-25T00:00:00+08:00"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].id").value("t1735600000001"))
                .andReturn();
        String deltaEtag = delta.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(deltaEtag).isNotBlank().isNotEqualTo(tasksEtag).isNotEqualTo(activeEtag);
        mvc.perform(get("/api/tasks").param("updatedAfter", "2026-12-25T00:00:00+08:00")
                        .header(HttpHeaders.IF_NONE_MATCH, deltaEtag))
                .andExpect(status().isNotModified());

        // 3) Task mutation immediately invalidates /api/tasks ETag (zero stale 304)
        jdbc.update("UPDATE task SET title = '已更新任务标题', updated_at = TIMESTAMP '2026-12-31 12:00:00' WHERE id = 't1735600000001'");
        MvcResult tasksAfterEdit = mvc.perform(get("/api/tasks").header(HttpHeaders.IF_NONE_MATCH, tasksEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].title").value("已更新任务标题"))
                .andReturn();
        assertThat(tasksAfterEdit.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(tasksEtag);

        // 4) GET /api/projects: 200 -> 304 -> project update invalidates -> task update invalidates
        MvcResult projFirst = mvc.perform(get("/api/projects"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.data.length()").value(1))
                .andReturn();
        String projEtag = projFirst.getResponse().getHeader(HttpHeaders.ETAG);

        mvc.perform(get("/api/projects").header(HttpHeaders.IF_NONE_MATCH, projEtag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().string(HttpHeaders.ETAG, projEtag));

        projectService.update("p1735600000001",
                new PatchProjectRequest(null, null, null, "新目标", null, null, null, null, null, null), "wg");
        MvcResult projAfterProjectEdit = mvc.perform(get("/api/projects").header(HttpHeaders.IF_NONE_MATCH, projEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].goal").value("新目标"))
                .andReturn();
        String projEtag2 = projAfterProjectEdit.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(projEtag2).isNotEqualTo(projEtag);

        // Project activity depends on project tasks; completing a task must invalidate /api/projects ETag immediately
        jdbc.update("UPDATE task SET status = '已完成', completed_at = TIMESTAMP '2026-12-31 13:00:00', updated_at = TIMESTAMP '2026-12-31 13:00:00' WHERE id = 't1735600000001'");
        MvcResult projAfterTaskEdit = mvc.perform(get("/api/projects").header(HttpHeaders.IF_NONE_MATCH, projEtag2))
                .andExpect(status().isOk())
                .andReturn();
        assertThat(projAfterTaskEdit.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(projEtag2);
    }

    @Test
    void docsCatalogDocsSingleDocAndKbsSupportEtag304BacklinkInvalidationNoteBodyModeAndArchivedDocLink() throws Exception {
        jdbc.update("INSERT INTO kb(id, name, perm, owner_id, ord, notes) VALUES ('kb1', '团队知识库', '成员可编辑', 'wg', 1, 0)");
        jdbc.update("INSERT INTO kb(id, name, perm, owner_id, ord, notes) VALUES ('kb-notes', '小记', '仅自己', 'wg', 2, 1)");
        jdbc.update("INSERT INTO kb_folder(id, kb_id, name, ord) VALUES ('f1', 'kb1', '默认目录', 1)");
        jdbc.update("INSERT INTO kb_folder(id, kb_id, name, ord) VALUES ('kb-notes-f', 'kb-notes', '小记', 1)");

        String longNoteMd = "# 今日复盘\n\n" + "这是一段非常详细的复盘小记内容用于验证摘录与纯 Markdown 裁剪模式。".repeat(12);
        String richJson = "{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\",\"content\":[{\"type\":\"text\",\"text\":\"Tiptap AST 节点\"}]}]}";
        jdbc.update("""
                INSERT INTO doc(id, kb_id, folder_id, title, author_id, blocks_json, content_json, content_markdown, content_version, links_json, tags_json, ord, created_at, updated_at, rev)
                VALUES ('d-target', 'kb1', 'f1', '目标文档', 'wg', '[{"p":"目标正文"}]', NULL, '目标正文', 1, '[]', '[]', 1,
                        TIMESTAMP '2026-12-20 10:00:00', TIMESTAMP '2026-12-20 10:00:00', 1)
                """);
        jdbc.update("""
                INSERT INTO doc(id, kb_id, folder_id, title, author_id, blocks_json, content_json, content_markdown, content_version, links_json, tags_json, ord, created_at, updated_at, rev)
                VALUES ('d-source', 'kb1', 'f1', '来源文档', 'wg', '[{"p":"引用说明"}]', NULL, '引用说明', 1, '[]', '[]', 2,
                        TIMESTAMP '2026-12-21 10:00:00', TIMESTAMP '2026-12-21 10:00:00', 1)
                """);
        jdbc.update("""
                INSERT INTO doc(id, kb_id, folder_id, title, author_id, blocks_json, content_json, content_markdown, content_version, links_json, tags_json, ord, created_at, updated_at, rev)
                VALUES ('n-1', 'kb-notes', 'kb-notes-f', '复盘小记', 'wg', '[]', ?, ?, 1, '[]', '["复盘"]', 1,
                        TIMESTAMP '2026-12-30 10:00:00', TIMESTAMP '2026-12-30 10:00:00', 1)
                """, richJson, longNoteMd);
        jdbc.update("""
                INSERT INTO doc(id, kb_id, folder_id, title, author_id, blocks_json, content_markdown, content_version, links_json, tags_json, ord, created_at, updated_at, rev, archived_at, archived_by)
                VALUES ('d-arch', 'kb1', 'f1', '已归档文档', 'wg', '[{"p":"历史结论"}]', '历史结论', 1, '[]', '[]', 3,
                        TIMESTAMP '2026-12-01 10:00:00', TIMESTAMP '2026-12-01 10:00:00', 1, TIMESTAMP '2026-12-10 10:00:00', 'wg')
                """);
        jdbc.update("INSERT INTO doc_link(source_doc_id, target_doc_id) VALUES ('d-source', 'd-arch')");

        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenReturn("wg");
        MockMvc mvc = MockMvcBuilders.standaloneSetup(
                        new DocController(knowledgeService, mock(DocPresenceService.class), current, mock(NoteAiWorkflowService.class)),
                        new KbController(knowledgeService, current))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        KnowledgeAccessService.asMember("wg", () -> {
            try {
                // 1) GET /api/kbs: 200 -> 304 -> folder rename invalidates
                MvcResult kbsFirst = mvc.perform(get("/api/kbs"))
                        .andExpect(status().isOk())
                        .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                        .andExpect(header().exists(HttpHeaders.ETAG))
                        .andReturn();
                String kbsEtag = kbsFirst.getResponse().getHeader(HttpHeaders.ETAG);
                mvc.perform(get("/api/kbs").header(HttpHeaders.IF_NONE_MATCH, kbsEtag))
                        .andExpect(status().isNotModified());

                knowledgeService.renameFolder("kb1", "f1", new PatchFolderRequest("重命名目录"));
                MvcResult kbsAfterRename = mvc.perform(get("/api/kbs").header(HttpHeaders.IF_NONE_MATCH, kbsEtag))
                        .andExpect(status().isOk())
                        .andReturn();
                assertThat(kbsAfterRename.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(kbsEtag);

                // 2) GET /api/docs/catalog: default full + noteBodyMode=markdown/excerpt + updatedAfter + 304
                MvcResult catFull = mvc.perform(get("/api/docs/catalog"))
                        .andExpect(status().isOk())
                        .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                        .andExpect(header().exists(HttpHeaders.ETAG))
                        .andReturn();
                var fullNote = findDataItemById(catFull, "n-1");
                assertThat(fullNote.path("bodyLoaded").asBoolean()).isTrue();
                assertThat(fullNote.path("content").path("document").path("type").asText()).isEqualTo("doc");
                String catFullEtag = catFull.getResponse().getHeader(HttpHeaders.ETAG);
                mvc.perform(get("/api/docs/catalog").header(HttpHeaders.IF_NONE_MATCH, catFullEtag))
                        .andExpect(status().isNotModified());

                MvcResult catMd = mvc.perform(get("/api/docs/catalog").param("noteBodyMode", "markdown"))
                        .andExpect(status().isOk())
                        .andReturn();
                var mdNote = findDataItemById(catMd, "n-1");
                assertThat(mdNote.path("bodyLoaded").asBoolean()).isFalse();
                assertThat(mdNote.path("content").path("document").isNull()).isTrue();
                assertThat(mdNote.path("content").path("markdown").asText()).isEqualTo(longNoteMd);
                String catMdEtag = catMd.getResponse().getHeader(HttpHeaders.ETAG);
                assertThat(catMdEtag).isNotEqualTo(catFullEtag);
                mvc.perform(get("/api/docs/catalog").param("noteBodyMode", "markdown")
                                .header(HttpHeaders.IF_NONE_MATCH, catMdEtag))
                        .andExpect(status().isNotModified());

                MvcResult catExcerpt = mvc.perform(get("/api/docs/catalog").param("noteBodyMode", "excerpt"))
                        .andExpect(status().isOk())
                        .andReturn();
                var excerptNote = findDataItemById(catExcerpt, "n-1");
                assertThat(excerptNote.path("bodyLoaded").asBoolean()).isFalse();
                String catExcerptEtag = catExcerpt.getResponse().getHeader(HttpHeaders.ETAG);
                assertThat(catExcerptEtag).isNotEqualTo(catFullEtag).isNotEqualTo(catMdEtag);
                String excerptText = excerptNote.path("content").path("markdown").asText();
                assertThat(excerptText).isNotBlank();
                assertThat(excerptText.length()).isLessThan(longNoteMd.length()).isLessThanOrEqualTo(201);

                MvcResult catDelta = mvc.perform(get("/api/docs/catalog")
                                .param("updatedAfter", "2026-12-25T00:00:00+08:00"))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.data.length()").value(1))
                        .andExpect(jsonPath("$.data[0].id").value("n-1"))
                        .andReturn();
                assertThat(catDelta.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(catFullEtag);

                // 3) GET /api/docs & GET /api/docs/{id}: 200 -> 304 -> adding a [[wikilink]] backlink invalidates both immediately
                MvcResult docsListFirst = mvc.perform(get("/api/docs"))
                        .andExpect(status().isOk())
                        .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                        .andExpect(header().exists(HttpHeaders.ETAG))
                        .andReturn();
                String docsListEtag = docsListFirst.getResponse().getHeader(HttpHeaders.ETAG);
                mvc.perform(get("/api/docs").header(HttpHeaders.IF_NONE_MATCH, docsListEtag))
                        .andExpect(status().isNotModified());

                MvcResult singleFirst = mvc.perform(get("/api/docs/d-target"))
                        .andExpect(status().isOk())
                        .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                        .andExpect(header().exists(HttpHeaders.ETAG))
                        .andExpect(jsonPath("$.data.backlinks.length()").value(0))
                        .andReturn();
                String singleEtag = singleFirst.getResponse().getHeader(HttpHeaders.ETAG);
                mvc.perform(get("/api/docs/d-target").header(HttpHeaders.IF_NONE_MATCH, singleEtag))
                        .andExpect(status().isNotModified());

                // Add [[wikilink]] from d-source -> d-target (while retaining d-source -> d-arch)
                var updatedSource = knowledgeService.updateDoc("d-source", new PatchDocRequest(
                        null, null, null, List.of(new DocLinkDto("doc", "d-target"), new DocLinkDto("doc", "d-arch")), null, 1));

                MvcResult singleAfterBacklink = mvc.perform(get("/api/docs/d-target")
                                .header(HttpHeaders.IF_NONE_MATCH, singleEtag))
                        .andExpect(status().isOk())
                        .andExpect(jsonPath("$.data.backlinks.length()").value(1))
                        .andExpect(jsonPath("$.data.backlinks[0].id").value("d-source"))
                        .andReturn();
                String singleEtag2 = singleAfterBacklink.getResponse().getHeader(HttpHeaders.ETAG);
                assertThat(singleEtag2).isNotEqualTo(singleEtag);

                MvcResult docsListAfterBacklink = mvc.perform(get("/api/docs")
                                .header(HttpHeaders.IF_NONE_MATCH, docsListEtag))
                        .andExpect(status().isOk())
                        .andReturn();
                assertThat(docsListAfterBacklink.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(docsListEtag);

                // Editing the backlink source doc must also invalidate d-target's ETag
                knowledgeService.updateDoc("d-source", new PatchDocRequest(
                        "来源文档-已改名", null, null, List.of(new DocLinkDto("doc", "d-target"), new DocLinkDto("doc", "d-arch")), null, updatedSource.rev()));
                MvcResult singleAfterSourceEdit = mvc.perform(get("/api/docs/d-target")
                                .header(HttpHeaders.IF_NONE_MATCH, singleEtag2))
                        .andExpect(status().isOk())
                        .andReturn();
                assertThat(singleAfterSourceEdit.getResponse().getHeader(HttpHeaders.ETAG)).isNotEqualTo(singleEtag2);

                // 4) Archived docs resolve backlinks via doc_link without scanning full table
                var archived = knowledgeService.listArchivedDocs("kb1");
                assertThat(archived).singleElement().satisfies(doc -> {
                    assertThat(doc.id()).isEqualTo("d-arch");
                    assertThat(doc.backlinks()).extracting(b -> b.id()).containsExactly("d-source");
                });
                return null;
            } catch (Exception ex) {
                throw new RuntimeException(ex);
            }
        });
    }

    @Test
    void taskServiceSingleParseEditVersionMatchesLegacyAlgorithmByteForByte() throws Exception {
        ObjectMapper spyMapper = spy(new ObjectMapper());
        TaskMapper taskMapper = mock(TaskMapper.class);
        WorkItemNumberService numbers = mock(WorkItemNumberService.class);
        when(numbers.attach(any())).thenAnswer(inv -> inv.getArgument(0));
        TaskService isolated = new TaskService(taskMapper, spyMapper, mock(FeishuCommentNotifier.class),
                mock(FeishuTaskNotifier.class), mock(MemberService.class), mock(ProjectService.class), numbers);

        String detailJson = """
                {"parts":["wg"],"steps":[{"id":"s1","text":"第一步","done":false}],"subs":[{"id":"sub1","text":"子项","done":true}],
                 "files":[],"docs":["d1"],"linkTasks":[],"comments":[],"custom":[],"activity":[],"images":[],"groupId":"g1",
                 "startAt":"2026-12-30T09:00","endAt":"2026-12-30T10:00","pdcaCycles":[],"workItemType":"requirement"}
                """;
        TaskEntity entity = new TaskEntity();
        entity.setId("t-single-parse");
        entity.setTitle("单次解析校验");
        entity.setProjectId("p1");
        entity.setStatus("进行中");
        entity.setPr("P1");
        entity.setOwnerId("wg");
        entity.setStartDate("2026-12-30");
        entity.setDueDate("2026-12-31");
        entity.setWaiting("");
        entity.setDescription("任务说明");
        entity.setDetailJson(detailJson);
        entity.setCreatedAt(LocalDateTime.of(2026, 12, 30, 9, 0));
        when(taskMapper.selectById("t-single-parse")).thenReturn(entity);

        TaskDto dto = isolated.get("t-single-parse");

        // Must parse detail_json exactly ONCE (previously parsed twice: rawDto + editVersion)
        verify(spyMapper, times(1)).readValue(eq(detailJson), eq(TaskDetail.class));

        // Legacy algorithm byte-exact verification
        ObjectMapper clean = new ObjectMapper();
        TaskDetail parsed = clean.readValue(detailJson, TaskDetail.class);
        byte[] legacySnapshot = clean.writeValueAsBytes(Arrays.asList(
                entity.getTitle(), entity.getProjectId(), entity.getStatus(), entity.getPr(), entity.getOwnerId(),
                entity.getStartDate(), entity.getDueDate(), entity.getWaiting(), entity.getDescription(), parsed));
        String legacyHash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(legacySnapshot));
        assertThat(dto.editVersion()).isEqualTo(legacyHash);
        assertThat(isolated.editVersion(entity, parsed)).isEqualTo(legacyHash);
    }

    @Test
    void eightFixedReadEndpointsDropNoStoreAndSupport304WhileSensitiveEndpointsKeepNoStore() throws Exception {
        byte[] pngBytes = samplePngBytes();
        CurrentMember current = mock(CurrentMember.class);
        when(current.id(any())).thenReturn("wg");
        when(current.accountId(any())).thenReturn("acc-wg");

        // 1) DrawingMemberLibraryController: GET private, no-cache + ETag/304; PATCH keeps no-store
        MockMvc drawingMvc = MockMvcBuilders.standaloneSetup(new DrawingMemberLibraryController(current, drawingLibraryService))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        MvcResult drawFirst = drawingMvc.perform(get("/api/drawings/library"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String drawEtag = drawFirst.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(drawFirst.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).doesNotContain("no-store");
        drawingMvc.perform(get("/api/drawings/library").header(HttpHeaders.IF_NONE_MATCH, drawEtag))
                .andExpect(status().isNotModified());
        drawingMvc.perform(patch("/api/drawings/library").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"upsert\":[{\"id\":\"s1\",\"status\":\"published\",\"elements\":[{\"id\":\"e1\",\"type\":\"rectangle\"}]}],\"remove\":[]}"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"));

        // 2) DigitalMemberController: private, no-cache + ETag/304 before scaling + ImagePreviewCache reuse
        DigitalMemberService digitalService = mock(DigitalMemberService.class);
        when(digitalService.rawMeta("wg", "da1")).thenReturn(new DigitalMemberService.RawMeta("image/png", "a".repeat(64)));
        when(digitalService.raw("wg", "da1")).thenReturn(new ReferenceImageService.Content("image/png", pngBytes));
        ImagePreviewCache previewCache = new ImagePreviewCache();
        MockMvc digitalMvc = MockMvcBuilders.standaloneSetup(new DigitalMemberController(digitalService, current, previewCache))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        MvcResult digPreviewFirst = digitalMvc.perform(get("/api/digital-assets/da1/raw").param("preview", "true"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String digPreviewEtag = digPreviewFirst.getResponse().getHeader(HttpHeaders.ETAG);
        verify(digitalService, times(1)).raw("wg", "da1");
        // Second preview without If-None-Match hits ImagePreviewCache without re-reading BLOB
        digitalMvc.perform(get("/api/digital-assets/da1/raw").param("preview", "true"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.ETAG, digPreviewEtag));
        verify(digitalService, times(1)).raw("wg", "da1");
        // Matching If-None-Match returns 304 before touching raw BLOB or scaling
        digitalMvc.perform(get("/api/digital-assets/da1/raw").param("preview", "true")
                        .header(HttpHeaders.IF_NONE_MATCH, digPreviewEtag))
                .andExpect(status().isNotModified());
        verify(digitalService, times(1)).raw("wg", "da1");

        // 3) ReferenceImageController: private, no-cache + ETag/304
        ReferenceImageService refService = mock(ReferenceImageService.class);
        when(refService.rawHash("wg", "r1")).thenReturn("b".repeat(64));
        when(refService.raw("wg", "r1")).thenReturn(new ReferenceImageService.Content("image/png", pngBytes));
        MockMvc refMvc = MockMvcBuilders.standaloneSetup(new ReferenceImageController(refService, current))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        MvcResult refFirst = refMvc.perform(get("/api/reference-images/r1/raw"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String refEtag = refFirst.getResponse().getHeader(HttpHeaders.ETAG);
        refMvc.perform(get("/api/reference-images/r1/raw").header(HttpHeaders.IF_NONE_MATCH, refEtag))
                .andExpect(status().isNotModified());
        verify(refService, times(1)).raw("wg", "r1");

        // 4) TianrenVisualController: private, no-cache + ETag/304
        TianrenVisualService visualService = mock(TianrenVisualService.class);
        when(visualService.rawHash("wg", "rd1", "att1")).thenReturn("c".repeat(64));
        when(visualService.raw("wg", "rd1", "att1")).thenReturn(pngBytes);
        MockMvc tianrenMvc = MockMvcBuilders.standaloneSetup(
                        new TianrenVisualController(current, mock(TianrenSettingsService.class), visualService))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        MvcResult trFirst = tianrenMvc.perform(get("/api/tianren/readings/rd1/visual/images/att1/raw"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        String trEtag = trFirst.getResponse().getHeader(HttpHeaders.ETAG);
        tianrenMvc.perform(get("/api/tianren/readings/rd1/visual/images/att1/raw").header(HttpHeaders.IF_NONE_MATCH, trEtag))
                .andExpect(status().isNotModified());
        verify(visualService, times(1)).raw("wg", "rd1", "att1");

        // 5) PetRepositoryController: public sprite -> max-age=3600, public + ETag/304; private -> no-cache, private + ETag/304
        PetRepositoryService petService = mock(PetRepositoryService.class);
        String petSha = "d".repeat(64);
        when(petService.binarySha256("pet1", null)).thenReturn(petSha);
        when(petService.binary(eq("pet1"), eq(null), eq(true), any())).thenReturn(
                new PetRepositoryService.Binary(pngBytes, "image/png", "pet1.zip", petSha));
        when(petService.binarySha256("pet1", "wg")).thenReturn(petSha);
        when(petService.binary(eq("pet1"), eq("wg"), eq(true), any())).thenReturn(
                new PetRepositoryService.Binary(pngBytes, "image/png", "pet1.zip", petSha));
        MockMvc petMvc = MockMvcBuilders.standaloneSetup(
                        new PetRepositoryController(petService, current, mock(WorkspaceMcpTokenService.class)))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        MvcResult pubPet = petMvc.perform(get("/api/public/pets/pet1/sprite"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "max-age=3600, public"))
                .andExpect(header().string("X-Pet-Sha256", petSha))
                .andExpect(header().string(HttpHeaders.ETAG, "\"" + petSha + "\""))
                .andReturn();
        petMvc.perform(get("/api/public/pets/pet1/sprite").header(HttpHeaders.IF_NONE_MATCH, pubPet.getResponse().getHeader(HttpHeaders.ETAG)))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "max-age=3600, public"));
        MvcResult privPet = petMvc.perform(get("/api/pets/pet1/sprite"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().string(HttpHeaders.ETAG, "\"" + petSha + "\""))
                .andReturn();
        petMvc.perform(get("/api/pets/pet1/sprite").header(HttpHeaders.IF_NONE_MATCH, privPet.getResponse().getHeader(HttpHeaders.ETAG)))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"));

        // 6) TaskTemplateController: GET private, no-cache + ETag/304; write keeps private, no-store
        TaskTemplateService templateService = mock(TaskTemplateService.class);
        when(templateService.list("wg")).thenReturn(List.of(new TaskTemplateService.Template(
                "0123456789abcdef0123456789abcdef", new TaskTemplateRequest("周报模板", "每周复盘", "内容", List.of()))));
        MockMvc tplMvc = MockMvcBuilders.standaloneSetup(
                        new TaskTemplateController(templateService, mock(TaskTemplateCreationService.class), current))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        MvcResult tplFirst = tplMvc.perform(get("/api/task-templates"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        tplMvc.perform(get("/api/task-templates").header(HttpHeaders.IF_NONE_MATCH, tplFirst.getResponse().getHeader(HttpHeaders.ETAG)))
                .andExpect(status().isNotModified());
        when(templateService.save(anyString(), eq("wg"), any())).thenReturn(
                new TaskTemplateService.Template("0123456789abcdef0123456789abcdef", new TaskTemplateRequest("周报", "每周复盘", "", List.of())));
        tplMvc.perform(put("/api/task-templates/0123456789abcdef0123456789abcdef")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"accountId\":\"acc-wg\",\"content\":{\"name\":\"周报\",\"title\":\"每周复盘\",\"description\":\"\",\"steps\":[]}}"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "private, no-store"));

        // 7) AutoEvolveController: GET /current & /runs -> no-cache, private + ETag/304; POST /runs -> no-store
        AutoEvolveService autoEvolveService = mock(AutoEvolveService.class);
        when(autoEvolveService.getCurrent("wg")).thenReturn(
                new AutoEvolveCurrentResponse(null, List.of(), new QuotaHintDto(70, 80, null, null, null, null, 15, "稳态"), true));
        when(autoEvolveService.listRuns("wg", null)).thenReturn(List.of());
        when(autoEvolveService.startRun(eq("wg"), any())).thenReturn(new AutoEvolveRunDto(
                "ae-1", "wg", "RUNNING", "all", null, true, null, 5, 0, 15,
                null, null, List.of(), List.of(), null, null, null, null, true, null));
        MockMvc aeMvc = MockMvcBuilders.standaloneSetup(new AutoEvolveController(autoEvolveService, current))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        MvcResult aeCur = aeMvc.perform(get("/api/auto-evolve/current"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        aeMvc.perform(get("/api/auto-evolve/current").header(HttpHeaders.IF_NONE_MATCH, aeCur.getResponse().getHeader(HttpHeaders.ETAG)))
                .andExpect(status().isNotModified());
        MvcResult aeRuns = aeMvc.perform(get("/api/auto-evolve/runs"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache, private"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        aeMvc.perform(get("/api/auto-evolve/runs").header(HttpHeaders.IF_NONE_MATCH, aeRuns.getResponse().getHeader(HttpHeaders.ETAG)))
                .andExpect(status().isNotModified());
        aeMvc.perform(post("/api/auto-evolve/runs").contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"));

        // 8) HostedPageController: GET /api/pages/{slug}/icon -> no-cache + ETag/304; HTML page stays no-store
        HostedPageService hostedPageService = mock(HostedPageService.class);
        HostedPageEntity page = new HostedPageEntity();
        page.setIconContentType("image/png");
        page.setIconContent(pngBytes);
        when(hostedPageService.publicPage("demo")).thenReturn(page);
        when(hostedPageService.render(page)).thenReturn("<html>demo</html>".getBytes());
        MockMvc pageMvc = MockMvcBuilders.standaloneSetup(
                        new HostedPageController(hostedPageService, current, mock(ProjectService.class), mock(WorkspaceMcpTokenService.class)))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        MvcResult iconFirst = pageMvc.perform(get("/api/pages/demo/icon"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache"))
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andReturn();
        pageMvc.perform(get("/api/pages/demo/icon").header(HttpHeaders.IF_NONE_MATCH, iconFirst.getResponse().getHeader(HttpHeaders.ETAG)))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-cache"));
        pageMvc.perform(get("/api/pages/demo"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"));

        // Security redlines: sensitive endpoints MUST strictly keep Cache-Control: no-store
        // (a) AuthInterceptor /api/materials/*
        AuthInterceptor interceptor = new AuthInterceptor(new AuthProperties(false, true), mock(AuthSessionManager.class));
        MockHttpServletRequest matReq = new MockHttpServletRequest("GET", "/api/materials/secret-1");
        MockHttpServletResponse matRes = new MockHttpServletResponse();
        interceptor.preHandle(matReq, matRes, new Object());
        assertThat(matRes.getHeader(HttpHeaders.CACHE_CONTROL)).isEqualTo("no-store");

        // (b) VaultCliController /api/vault/cli/save-access
        WorkspaceMcpTokenService tokenService = mock(WorkspaceMcpTokenService.class);
        when(tokenService.authenticate("vault-tok")).thenReturn(new WorkspaceMcpTokenService.AuthenticatedToken(
                "tok-1", "wg", false, false, new WorkspaceCapabilityPolicy(List.of("vault_save"), null, null)));
        MockMvc vaultMvc = MockMvcBuilders.standaloneSetup(
                        new VaultCliController(tokenService, mock(VaultService.class)))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        vaultMvc.perform(get("/api/vault/cli/save-access").header(HttpHeaders.AUTHORIZATION, "Bearer vault-tok"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"));

        // (c) WorkspaceMcpTokenController /api/workspace-mcp/tokens
        MockMvc mcpMvc = MockMvcBuilders.standaloneSetup(new WorkspaceMcpTokenController(tokenService, current))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        mcpMvc.perform(get("/api/workspace-mcp/tokens"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"));

        // (d) PetRepositoryController /api/pets/cli-access
        when(tokenService.authenticate("pet-tok")).thenReturn(new WorkspaceMcpTokenService.AuthenticatedToken(
                "tok-2", "wg", true, false, new WorkspaceCapabilityPolicy(List.of("upload_pet"), null, null)));
        MockMvc petAuthMvc = MockMvcBuilders.standaloneSetup(new PetRepositoryController(petService, current, tokenService))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        petAuthMvc.perform(get("/api/pets/cli-access").param("operation", "upload_pet")
                        .header(HttpHeaders.AUTHORIZATION, "Bearer pet-tok"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "no-store"));
        verify(petService, never()).binary(eq("nope"), any(), eq(false), any());
    }

    private com.fasterxml.jackson.databind.JsonNode findDataItemById(MvcResult result, String id) throws Exception {
        String body = result.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
        var root = objectMapper.readTree(body);
        for (var item : root.path("data")) {
            if (id.equals(item.path("id").asText())) return item;
        }
        throw new AssertionError("Missing item " + id + " in response: " + body);
    }

    private static byte[] samplePngBytes() throws Exception {
        BufferedImage img = new BufferedImage(16, 16, BufferedImage.TYPE_INT_RGB);
        var g = img.createGraphics();
        g.setColor(Color.BLUE);
        g.fillRect(0, 0, 16, 16);
        g.dispose();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        ImageIO.write(img, "png", out);
        return out.toByteArray();
    }
}
