package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.domain.KbEntity;
import cn.wayuwa.wao.domain.KbFolderEntity;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.mapper.KbFolderMapper;
import cn.wayuwa.wao.mapper.KbMapper;
import cn.wayuwa.wao.mapper.VoiceRecordingFolderMapper;
import cn.wayuwa.wao.mapper.VoiceRecordingMapper;
import cn.wayuwa.wao.service.AiAssistantService;
import cn.wayuwa.wao.service.KnowledgeAccessService;
import cn.wayuwa.wao.service.KnowledgeService;
import cn.wayuwa.wao.service.TaskService;
import cn.wayuwa.wao.service.VoiceRecordingService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:voicerec;DB_CLOSE_DELAY=-1;MODE=MySQL")
class VoiceRecordingIntegrationTest {

    @Autowired JdbcTemplate sql;
    @Autowired VoiceRecordingMapper recordingMapper;
    @Autowired VoiceRecordingFolderMapper folderMapper;
    @Autowired ObjectMapper objectMapper;

    private CurrentMember currentMember;
    private AiAssistantService aiAssistant;
    private TaskService taskService;
    private KnowledgeService knowledgeService;
    private KnowledgeAccessService knowledgeAccess;
    private KbMapper kbMapper;
    private KbFolderMapper kbFolderMapper;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        sql.execute("DROP TABLE IF EXISTS voice_recording");
        sql.execute("DROP TABLE IF EXISTS voice_recording_folder");
        sql.execute("""
                CREATE TABLE voice_recording_folder (
                    id VARCHAR(64) PRIMARY KEY,
                    owner_member_id VARCHAR(32) NOT NULL,
                    name VARCHAR(80) NOT NULL,
                    sort_order INT NOT NULL DEFAULT 0,
                    created_at TIMESTAMP NOT NULL,
                    updated_at TIMESTAMP NOT NULL
                )
                """);
        sql.execute("""
                CREATE TABLE voice_recording (
                    id VARCHAR(64) PRIMARY KEY,
                    owner_member_id VARCHAR(32) NOT NULL,
                    folder_id VARCHAR(64) NULL DEFAULT NULL,
                    source VARCHAR(32) NOT NULL DEFAULT 'wetype_mac',
                    external_voice_id VARCHAR(128) NOT NULL,
                    external_version INT NOT NULL DEFAULT 1,
                    title VARCHAR(255) NOT NULL,
                    recorded_at BIGINT NOT NULL,
                    duration_ms BIGINT NOT NULL DEFAULT 0,
                    transcript_text CLOB NOT NULL,
                    raw_html CLOB NULL,
                    share_token VARCHAR(255) NULL DEFAULT NULL,
                    editable_markdown CLOB NULL,
                    user_edited BOOLEAN NOT NULL DEFAULT FALSE,
                    wao_analysis_json CLOB NULL,
                    wao_template_id VARCHAR(64) NULL DEFAULT NULL,
                    archived_doc_id VARCHAR(32) NULL DEFAULT NULL,
                    created_at TIMESTAMP NOT NULL,
                    updated_at TIMESTAMP NOT NULL,
                    UNIQUE (owner_member_id, source, external_voice_id)
                )
                """);

        currentMember = mock(CurrentMember.class);
        aiAssistant = mock(AiAssistantService.class);
        taskService = mock(TaskService.class);
        knowledgeService = mock(KnowledgeService.class);
        knowledgeAccess = mock(KnowledgeAccessService.class);
        kbMapper = mock(KbMapper.class);
        kbFolderMapper = mock(KbFolderMapper.class);

        VoiceRecordingService service = new VoiceRecordingService(
                recordingMapper, folderMapper, aiAssistant, taskService,
                knowledgeService, knowledgeAccess, kbMapper, kbFolderMapper, objectMapper);
        mvc = MockMvcBuilders.standaloneSetup(new VoiceRecordingController(service, currentMember))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void syncIdempotencyAndUserEditedProtection() throws Exception {
        when(currentMember.id(any())).thenReturn("m1");

        // 1. First sync -> created
        String v1Body = """
                {
                  "source": "wetype_mac",
                  "externalVoiceId": "voice-1001",
                  "externalVersion": 1,
                  "title": "需求评审初稿",
                  "recordedAt": 1735450000000,
                  "durationMs": 125000,
                  "transcriptText": "第一版转写原文：讨论履约状态机与对账流程。",
                  "rawHtml": "<html><body><h1>v1 recap</h1></body></html>",
                  "shareToken": "tok-1"
                }
                """;
        String createdResp = mvc.perform(put("/api/voice-recordings/sync")
                        .contentType("application/json").content(v1Body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("created"))
                .andExpect(jsonPath("$.data.externalVersion").value(1))
                .andExpect(jsonPath("$.data.userEditedProtected").value(false))
                .andExpect(jsonPath("$.data.title").value("需求评审初稿"))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String id = objectMapper.readTree(createdResp).path("data").path("id").asText();

        // 2. Replay same version -> unchanged
        mvc.perform(put("/api/voice-recordings/sync")
                        .contentType("application/json").content(v1Body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(id))
                .andExpect(jsonPath("$.data.status").value("unchanged"))
                .andExpect(jsonPath("$.data.userEditedProtected").value(false));

        // 3. Higher version before user edits -> updates title + transcript + rawHtml
        String v2Body = """
                {
                  "source": "wetype_mac",
                  "externalVoiceId": "voice-1001",
                  "externalVersion": 2,
                  "title": "需求评审 v2",
                  "recordedAt": 1735450500000,
                  "durationMs": 240000,
                  "transcriptText": "第二版转写原文：补充了异常退款边界。",
                  "rawHtml": "<html><body><h1>v2 recap</h1></body></html>"
                }
                """;
        mvc.perform(put("/api/voice-recordings/sync")
                        .contentType("application/json").content(v2Body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("updated"))
                .andExpect(jsonPath("$.data.externalVersion").value(2))
                .andExpect(jsonPath("$.data.userEditedProtected").value(false))
                .andExpect(jsonPath("$.data.title").value("需求评审 v2"));

        // 4. User manually edits title & editableMarkdown -> userEdited=true
        mvc.perform(patch("/api/voice-recordings/" + id)
                        .contentType("application/json")
                        .content("""
                                {
                                  "title": "我的手改最终标题",
                                  "editableMarkdown": "# 我的手改文档\\n\\n绝对不能被继续录音覆盖"
                                }
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.userEdited").value(true))
                .andExpect(jsonPath("$.data.title").value("我的手改最终标题"));

        // 5. Higher version v3 arrives -> refreshes transcript/rawHtml/version, PROTECTS title & editableMarkdown
        String v3Body = """
                {
                  "source": "wetype_mac",
                  "externalVoiceId": "voice-1001",
                  "externalVersion": 3,
                  "title": "输入法自动生成的 v3 标题",
                  "recordedAt": 1735451000000,
                  "durationMs": 360000,
                  "transcriptText": "第三版转写原文：继续录音补充了上线排期。",
                  "rawHtml": "<html><body><h1>v3 recap</h1></body></html>"
                }
                """;
        mvc.perform(put("/api/voice-recordings/sync")
                        .contentType("application/json").content(v3Body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.status").value("updated"))
                .andExpect(jsonPath("$.data.externalVersion").value(3))
                .andExpect(jsonPath("$.data.userEditedProtected").value(true))
                .andExpect(jsonPath("$.data.title").value("我的手改最终标题"));

        mvc.perform(get("/api/voice-recordings/" + id))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.title").value("我的手改最终标题"))
                .andExpect(jsonPath("$.data.editableMarkdown").value("# 我的手改文档\n\n绝对不能被继续录音覆盖"))
                .andExpect(jsonPath("$.data.transcriptText").value("第三版转写原文：继续录音补充了上线排期。"))
                .andExpect(jsonPath("$.data.rawHtml").value("<html><body><h1>v3 recap</h1></body></html>"));
    }

    @Test
    void crossMemberIsolationAndFolderLosslessDelete() throws Exception {
        // Member 1 creates folder and recording
        when(currentMember.id(any())).thenReturn("m1");
        String folderResp = mvc.perform(post("/api/voice-recordings/folders")
                        .contentType("application/json")
                        .content("""
                                {"name": "需求评审"}
                                """))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String folderId = objectMapper.readTree(folderResp).path("data").path("id").asText();

        String recResp = mvc.perform(post("/api/voice-recordings")
                        .contentType("application/json")
                        .content("""
                                {
                                  "title": "仅本人私密会议",
                                  "transcriptText": "这是敏感的个人口述内容：核心架构方案"
                                }
                                """))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String recId = objectMapper.readTree(recResp).path("data").path("id").asText();

        // Moving folder alone MUST NOT set userEdited = true
        mvc.perform(patch("/api/voice-recordings/" + recId)
                        .contentType("application/json")
                        .content("""
                                {"folderId": "%s"}
                                """.formatted(folderId)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.folderId").value(folderId))
                .andExpect(jsonPath("$.data.userEdited").value(false));

        // Keyword search hits transcriptText
        mvc.perform(get("/api/voice-recordings").param("keyword", "核心架构方案"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].id").value(recId));

        // Member 2 CANNOT read, update, delete, or attach Member 1's folderId
        when(currentMember.id(any())).thenReturn("m2");
        mvc.perform(get("/api/voice-recordings"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(0));
        mvc.perform(get("/api/voice-recordings/" + recId))
                .andExpect(status().isNotFound());
        mvc.perform(patch("/api/voice-recordings/" + recId)
                        .contentType("application/json").content("""
                                {"title": "恶意篡改"}
                                """))
                .andExpect(status().isNotFound());
        mvc.perform(delete("/api/voice-recordings/" + recId))
                .andExpect(status().isNotFound());
        mvc.perform(delete("/api/voice-recordings/folders/" + folderId))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/voice-recordings")
                        .contentType("application/json")
                        .content("""
                                {
                                  "title": "尝试挂载他人文件夹",
                                  "transcriptText": "测试文本",
                                  "folderId": "%s"
                                }
                                """.formatted(folderId)))
                .andExpect(status().isNotFound());

        // Member 1 deletes folder -> recording returns to uncategorized losslessly
        when(currentMember.id(any())).thenReturn("m1");
        mvc.perform(delete("/api/voice-recordings/folders/" + folderId))
                .andExpect(status().isOk());

        mvc.perform(get("/api/voice-recordings/" + recId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.folderId").isEmpty())
                .andExpect(jsonPath("$.data.title").value("仅本人私密会议"));

        mvc.perform(get("/api/voice-recordings/folders"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalCount").value(1))
                .andExpect(jsonPath("$.data.uncategorizedCount").value(1));
    }

    @Test
    void analyzeFailurePreservesDataAndTodoConversionAndArchiveWork() throws Exception {
        when(currentMember.id(any())).thenReturn("m1");
        String recResp = mvc.perform(post("/api/voice-recordings")
                        .contentType("application/json")
                        .content("""
                                {
                                  "title": "AI 录音闭环评审",
                                  "transcriptText": "我们要实现要点卡、步骤条、角色分工、指标对比和行动项转待办。"
                                }
                                """))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        String recId = objectMapper.readTree(recResp).path("data").path("id").asText();

        // 1. Valid AI analysis succeeds
        String aiJson = """
                ```json
                {
                  "category": "需求评审纪要",
                  "summary": "明确五类信息卡与行动项转待办闭环",
                  "sections": [
                    {
                      "id": "sec-1",
                      "type": "keypoints",
                      "title": "核心结论",
                      "items": [{"id": "kp-1", "text": "五类模块卡片原生渲染"}]
                    },
                    {
                      "id": "sec-2",
                      "type": "actions",
                      "title": "行动项",
                      "actions": [{"id": "act-1", "text": "补齐服务端单测与归档校验", "done": false}]
                    }
                  ]
                }
                ```
                """;
        when(aiAssistant.completeStructuredAnalysis(eq("m1"), anyString(), anyString())).thenReturn(aiJson);

        mvc.perform(post("/api/voice-recordings/" + recId + "/analyze")
                        .contentType("application/json")
                        .content("""
                                {"templateId": "review"}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.applied").value(true))
                .andExpect(jsonPath("$.data.recording.waoTemplateId").value("review"));

        // 2. Subsequent AI failure MUST NOT wipe existing analysis or transcript
        when(aiAssistant.completeStructuredAnalysis(eq("m1"), anyString(), anyString()))
                .thenThrow(new BadRequestException("上游模型暂时不可用"));
        mvc.perform(post("/api/voice-recordings/" + recId + "/analyze")
                        .contentType("application/json")
                        .content("""
                                {"templateId": "retro"}
                                """))
                .andExpect(status().isBadRequest());

        String afterFail = mvc.perform(get("/api/voice-recordings/" + recId))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        JsonNode afterFailData = objectMapper.readTree(afterFail).path("data");
        assertThat(afterFailData.path("waoAnalysisJson").asText()).contains("五类模块卡片原生渲染");
        assertThat(afterFailData.path("transcriptText").asText()).contains("行动项转待办");

        // 3. Action-to-todo conversion creates task once and prevents duplicate creation
        TaskDto mockTask = mock(TaskDto.class);
        when(mockTask.id()).thenReturn("t_voice_001");
        when(mockTask.title()).thenReturn("补齐服务端单测与归档校验");
        when(taskService.create(any(), eq("m1"))).thenReturn(mockTask);

        mvc.perform(post("/api/voice-recordings/" + recId + "/actions/act-1/todo")
                        .contentType("application/json").content("{}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.taskId").value("t_voice_001"))
                .andExpect(jsonPath("$.data.alreadyConverted").value(false));

        // Second click -> alreadyConverted=true, TaskService.create NOT called again
        mvc.perform(post("/api/voice-recordings/" + recId + "/actions/act-1/todo")
                        .contentType("application/json").content("{}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.taskId").value("t_voice_001"))
                .andExpect(jsonPath("$.data.alreadyConverted").value(true));
        verify(taskService, times(1)).create(any(), eq("m1"));

        // 4. Archive checks KB write permission & writes archivedDocId
        KbEntity deniedKb = new KbEntity();
        deniedKb.setId("kb-denied");
        when(kbMapper.selectById("kb-denied")).thenReturn(deniedKb);
        when(knowledgeAccess.canEdit(deniedKb, "m1")).thenReturn(false);

        mvc.perform(post("/api/voice-recordings/" + recId + "/archive")
                        .contentType("application/json")
                        .content("""
                                {"kbId": "kb-denied", "mode": "analysis"}
                                """))
                .andExpect(status().isForbidden());

        KbEntity allowedKb = new KbEntity();
        allowedKb.setId("kb-work");
        KbFolderEntity kbFolder = new KbFolderEntity();
        kbFolder.setId("f-work");
        kbFolder.setKbId("kb-work");
        when(kbMapper.selectById("kb-work")).thenReturn(allowedKb);
        when(knowledgeAccess.canEdit(allowedKb, "m1")).thenReturn(true);
        when(kbFolderMapper.selectById("f-work")).thenReturn(kbFolder);

        DocDto mockDoc = mock(DocDto.class);
        when(mockDoc.id()).thenReturn("d_archived_01");
        when(mockDoc.title()).thenReturn("AI 录音闭环评审");
        when(knowledgeService.createDoc(any(), eq("m1"))).thenReturn(mockDoc);

        mvc.perform(post("/api/voice-recordings/" + recId + "/archive")
                        .contentType("application/json")
                        .content("""
                                {"kbId": "kb-work", "folderId": "f-work", "mode": "analysis"}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.docId").value("d_archived_01"))
                .andExpect(jsonPath("$.data.recording.archivedDocId").value("d_archived_01"));
    }

    @Test
    void analyzeEndToEndWithRealAiAssistantModelFallbackAndApiFallback(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path tempDir) throws Exception {
        var runMapper = mock(cn.wayuwa.wao.mapper.AiAssistantRunMapper.class);
        var runnerMapper = mock(cn.wayuwa.wao.mapper.AiRunnerNodeMapper.class);
        var aiRunService = mock(cn.wayuwa.wao.service.AiRunService.class);
        var accountService = mock(cn.wayuwa.wao.service.AiAccountService.class);
        var deepSeekApi = mock(cn.wayuwa.wao.service.DeepSeekApiClient.class);
        var conversationService = mock(cn.wayuwa.wao.service.AiAssistantConversationService.class);
        var assetService = mock(cn.wayuwa.wao.service.AiAssistantAssetService.class);
        var runnerScripts = mock(cn.wayuwa.wao.service.RunnerScriptService.class);
        var ideaResearch = mock(cn.wayuwa.wao.service.IdeaResearchService.class);
        var referenceImages = mock(cn.wayuwa.wao.service.ReferenceImageService.class);
        var localNotes = mock(cn.wayuwa.wao.service.LocalNoteAiService.class);
        when(deepSeekApi.allows(anyString(), any())).thenReturn(true);
        when(localNotes.enabled()).thenReturn(true);
        when(localNotes.capabilityId()).thenReturn("local-notes-e2e");

        var realModels = new cn.wayuwa.wao.service.LocalCodexModelService(
                new org.springframework.mock.env.MockEnvironment()
                        .withProperty("wao.ai.local-notes.enabled", "true")
                        .withProperty("wao.ai.local-notes.directory", tempDir.toString()),
                objectMapper) {
            @Override
            protected List<Model> readModels() {
                return List.of(new Model("gpt-5.4-fast", "GPT-5.4 Fast", List.of("low", "high")));
            }
        };

        var realAiAssistant = new AiAssistantService(
                runMapper, runnerMapper, aiRunService, accountService, deepSeekApi,
                conversationService, assetService, runnerScripts, ideaResearch, referenceImages,
                java.time.Duration.ofMinutes(60), java.time.Duration.ofMinutes(30));
        org.springframework.test.util.ReflectionTestUtils.setField(realAiAssistant, "localNotes", localNotes);
        org.springframework.test.util.ReflectionTestUtils.setField(realAiAssistant, "localModels", realModels);

        VoiceRecordingService realVoiceService = new VoiceRecordingService(
                recordingMapper, folderMapper, realAiAssistant, taskService,
                knowledgeService, knowledgeAccess, kbMapper, kbFolderMapper, objectMapper);

        var created = realVoiceService.createRecording("m1",
                new cn.wayuwa.wao.dto.VoiceRecordingDtos.CreateVoiceRecordingRequest(
                        "模型容错端到端测试",
                        "今天对齐了录音纪要定制分析的模型容错与自动回退方案，决定本周落地。",
                        null, null, null, "wetype_mac", "voice-e2e-1", 1, 1735450000000L, 60000L));

        // 1. 本机目录不含 gpt-6-astra 且不支持 medium 时，运行时自动回退 gpt-5.4-fast + low 并完成定制分析
        String codexOutput = """
                {
                  "category": "需求评审纪要",
                  "summary": "明确录音纪要模型自动回退方案",
                  "sections": [
                    {
                      "id": "sec-1",
                      "type": "keypoints",
                      "title": "核心结论",
                      "items": [{"id": "kp-1", "text": "运行时自动刷新并回退目录可用模型"}]
                    },
                    {
                      "id": "sec-2",
                      "type": "actions",
                      "title": "行动项",
                      "actions": [{"id": "act-1", "text": "验证录音纪要定制分析闭环", "done": false}]
                    }
                  ]
                }
                """;
        var queuedCaptor = org.mockito.ArgumentCaptor.forClass(cn.wayuwa.wao.domain.AiAssistantRunEntity.class);
        when(runMapper.selectById(anyString())).thenAnswer(inv -> {
            var done = new cn.wayuwa.wao.domain.AiAssistantRunEntity();
            done.setId(inv.getArgument(0));
            done.setMemberId("m1");
            done.setStatus("succeeded");
            done.setResponseText(codexOutput);
            return done;
        });

        var localResult = realVoiceService.analyze("m1", created.id(),
                new cn.wayuwa.wao.dto.VoiceRecordingDtos.AnalyzeVoiceRecordingRequest("review", null, true));
        assertThat(localResult.applied()).isTrue();
        assertThat(localResult.analysisJson()).contains("运行时自动刷新并回退目录可用模型");
        assertThat(localResult.recording().waoAnalysisJson()).contains("验证录音纪要定制分析闭环");
        verify(runMapper).insertReadOnlyQueued(queuedCaptor.capture());
        assertThat(queuedCaptor.getValue().getRequestedModel()).isEqualTo("gpt-5.4-fast");
        assertThat(queuedCaptor.getValue().getReasoningEffort()).isEqualTo("low");

        // 2. 本机目录为空时，自动回落至可用模型 API 账号并返回定制分析结果
        var emptyModels = new cn.wayuwa.wao.service.LocalCodexModelService(
                new org.springframework.mock.env.MockEnvironment()
                        .withProperty("wao.ai.local-notes.enabled", "true")
                        .withProperty("wao.ai.local-notes.directory", tempDir.resolve("empty").toString()),
                objectMapper) {
            @Override
            protected List<Model> readModels() {
                return List.of();
            }
        };
        org.springframework.test.util.ReflectionTestUtils.setField(realAiAssistant, "localModels", emptyModels);
        var apiAccount = new cn.wayuwa.wao.dto.AiRunAccountDto(
                "aa-gw-e2e", "model_gateway", "醒市网关", "api_key", null,
                "gw-token", cn.wayuwa.wao.service.DeepSeekApiClient.MODEL_GATEWAY_BASE_URL,
                "deepseek-v4-flash", "chat_completions");
        when(accountService.defaultDocumentPolishAccount()).thenReturn(apiAccount);
        String apiOutput = """
                {
                  "category": "复盘诊断卡",
                  "summary": "本机不可用时由模型 API 兜底生成",
                  "sections": [
                    {
                      "id": "sec-1",
                      "type": "keypoints",
                      "title": "核心结论",
                      "items": [{"id": "kp-1", "text": "API 账号兜底链路端到端畅通"}]
                    },
                    {
                      "id": "sec-2",
                      "type": "actions",
                      "title": "行动项",
                      "actions": [{"id": "act-1", "text": "保持显式保存校验严格", "done": false}]
                    }
                  ]
                }
                """;
        when(deepSeekApi.complete(eq("model_gateway"), eq(cn.wayuwa.wao.service.DeepSeekApiClient.MODEL_GATEWAY_BASE_URL),
                eq("gw-token"), eq("deepseek-v4-flash"), anyString(), anyString(),
                eq(cn.wayuwa.wao.service.DeepSeekPurpose.POLISH))).thenReturn(apiOutput);

        var apiResult = realVoiceService.analyze("m1", created.id(),
                new cn.wayuwa.wao.dto.VoiceRecordingDtos.AnalyzeVoiceRecordingRequest("retro", null, true));
        assertThat(apiResult.applied()).isTrue();
        assertThat(apiResult.templateId()).isEqualTo("retro");
        assertThat(apiResult.analysisJson()).contains("API 账号兜底链路端到端畅通");
    }
}
