package cn.wayuwa.wao.service;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.dto.CreateDrawingFileRequest;
import cn.wayuwa.wao.dto.DrawingFileDto;
import cn.wayuwa.wao.dto.DrawingFileSummaryDto;
import cn.wayuwa.wao.dto.RenameDrawingFileRequest;
import cn.wayuwa.wao.dto.SaveDrawingFileRequest;
import cn.wayuwa.wao.mapper.AccountMapper;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.service.WorkspaceMcpTokenService.AuthenticatedToken;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.Instant;
import java.time.LocalDateTime;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.core.JdbcTemplate;

class WorkspaceMcpDrawingsTest {
    private static final ObjectMapper JSON = new ObjectMapper().findAndRegisterModules();
    private static final List<String> DRAWINGS_SCOPE = List.of(
            "get_workspace_info", "list_drawings", "get_drawing", "create_drawing", "update_drawing", "share_drawing");

    private DrawingFileService drawings;
    private DrawingPublicShareService shares;
    private ProjectService projects;
    private KnowledgeService knowledge;
    private WorkspaceMcpTools tools;

    @BeforeEach
    void setUp() {
        drawings = mock(DrawingFileService.class);
        shares = mock(DrawingPublicShareService.class);
        projects = mock(ProjectService.class);
        knowledge = mock(KnowledgeService.class);
        WorkspaceMcpDrawings drawingOps = new WorkspaceMcpDrawings(drawings, shares, projects, knowledge, JSON);
        WorkspaceMcpOperations ops = new WorkspaceMcpOperations(
                projects, mock(TaskService.class), knowledge, mock(NoteTagService.class),
                mock(MemberService.class), mock(TaskHierarchyService.class), mock(SubtaskMoveService.class),
                mock(TodoDayService.class), mock(TodoOperationService.class),
                mock(AccountMapper.class), mock(DocMapper.class), mock(JdbcTemplate.class), JSON, drawingOps);
        tools = new WorkspaceMcpTools(projects, mock(TaskService.class), knowledge, JSON, ops);
    }

    private AuthenticatedToken drawingsToken(List<String> perms) {
        WorkspaceCapabilityPolicy policy = new WorkspaceCapabilityPolicy(perms, null, null);
        return new AuthenticatedToken("tok-drw", "wg", policy.canWrite(), false, policy);
    }

    @Test
    void legacyTokenDoesNotAutoReceiveDrawingsCapabilities() {
        AuthenticatedToken legacyReadWrite = new AuthenticatedToken("tok-legacy", "wg", true, false, null);
        for (String op : List.of("list_drawings", "get_drawing", "create_drawing", "update_drawing", "share_drawing")) {
            assertFalse(legacyReadWrite.permits(op), "旧令牌不应自动获得 " + op);
        }
        JsonNode listed = tools.list(legacyReadWrite).path("tools");
        for (JsonNode tool : listed) {
            assertFalse(tool.path("name").asText().contains("drawing"));
        }
    }

    @Test
    void drawingsScopeAuthorizesExactToolsAndEnforcesReadOnly() {
        AuthenticatedToken readOnly = drawingsToken(List.of("list_drawings", "get_drawing"));
        assertFalse(readOnly.canWrite());
        assertEquals(2, tools.list(readOnly).path("tools").size());
        assertThrows(BadRequestException.class, () -> tools.call("create_drawing",
                JSON.createObjectNode().put("title", "私密图"), readOnly));

        AuthenticatedToken full = drawingsToken(DRAWINGS_SCOPE);
        assertTrue(full.canWrite());
        assertEquals(DRAWINGS_SCOPE.size(), tools.list(full).path("tools").size());
    }

    @Test
    void listDrawingsNeverReadsFullSceneAndAvoidsNPlusOne() {
        LocalDateTime t1 = LocalDateTime.of(2026, 12, 31, 10, 0);
        LocalDateTime t2 = LocalDateTime.of(2026, 12, 31, 11, 0);
        when(drawings.list("wg")).thenReturn(List.of(
                new DrawingFileSummaryDto("dr1", "架构蓝图", "excalidraw", 3, t1, t2, "kb1", "doc1"),
                new DrawingFileSummaryDto("dr2", "架构草图二", "excalidraw", 1, t1, t1, "kb1", "doc2"),
                new DrawingFileSummaryDto("dr3", "个人随手画", "excalidraw", 2, t1, t2, null, null)));
        when(knowledge.projectIdForKb("kb1")).thenReturn("proj-1");

        AuthenticatedToken token = drawingsToken(DRAWINGS_SCOPE);
        Object result = tools.call("list_drawings",
                JSON.createObjectNode().put("keyword", "架构").put("project_id", "proj-1").put("limit", 10), token);
        JsonNode node = JSON.valueToTree(result);
        assertEquals(2, node.path("total").asInt());
        assertEquals("dr1", node.path("items").get(0).path("id").asText());
        assertEquals("/drawings?drawing=dr1", node.path("items").get(0).path("url").asText());
        assertTrue(node.path("items").get(0).path("scene").isMissingNode());

        verify(drawings, never()).get(anyString(), anyString());
        verify(knowledge, times(1)).projectIdForKb("kb1");
        verify(projects).requireAccess("proj-1", "wg");
    }

    @Test
    void getDrawingOmitsSceneByDefaultAndIncludesSceneWhenRequested() throws Exception {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 12, 0);
        when(drawings.getSummary("dr1", "wg"))
                .thenReturn(new DrawingFileSummaryDto("dr1", "产品路线图", "excalidraw", 4, now, now, null, null));
        when(drawings.get("dr1", "wg"))
                .thenReturn(new DrawingFileDto("dr1", "产品路线图", "excalidraw",
                        "{\"type\":\"excalidraw\",\"version\":2,\"elements\":[{\"id\":\"e1\",\"type\":\"rectangle\"}],\"appState\":{\"viewBackgroundColor\":\"#fff\"},\"files\":{}}",
                        4, now, now, null, null, true));

        AuthenticatedToken token = drawingsToken(DRAWINGS_SCOPE);
        JsonNode metaOnly = JSON.valueToTree(tools.call("get_drawing",
                JSON.createObjectNode().put("drawing_id", "dr1"), token));
        assertEquals("dr1", metaOnly.path("id").asText());
        assertEquals(4, metaOnly.path("revision").asInt());
        assertEquals("/drawings?drawing=dr1", metaOnly.path("url").asText());
        assertTrue(metaOnly.path("scene").isMissingNode());
        verify(drawings, times(1)).getSummary("dr1", "wg");
        verify(drawings, never()).get("dr1", "wg");

        JsonNode withScene = JSON.valueToTree(tools.call("get_drawing",
                JSON.createObjectNode().put("drawing_id", "dr1").put("include_scene", true), token));
        assertTrue(withScene.path("scene").isObject());
        assertEquals(1, withScene.path("scene").path("elements").size());
        assertTrue(withScene.path("scene").path("appState").isObject());
        assertTrue(withScene.path("scene").path("files").isObject());
    }

    @Test
    void createDrawingIsStrictlyPrivateAndPreservesWaoHtmlAndManagedZone() throws Exception {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 13, 0);
        when(drawings.create(any(CreateDrawingFileRequest.class), eq("wg")))
                .thenReturn(new DrawingFileDto("dr_new", "看板", "excalidraw", DrawingFileService.EMPTY_SCENE, 1, now, now, null, null, true));

        ObjectNode scene = JSON.createObjectNode();
        ArrayNode elements = scene.putArray("elements");
        ObjectNode htmlCard = elements.addObject();
        htmlCard.put("id", "emb-1");
        htmlCard.put("type", "embeddable");
        htmlCard.put("link", "file:///Users/demo/report.html#section1");
        ObjectNode customData = htmlCard.putObject("customData");
        customData.putObject("waoHtml").put("name", "日报\u0007.html").put("source", "<h1>OK</h1>").put("extra", "drop");
        customData.putObject("waoManagedZone").put("zoneId", "kpi-zone").put("owner", "sync_wao_board");
        scene.putObject("appState").put("viewBackgroundColor", "#ffffff");
        scene.putObject("files");

        ObjectNode args = JSON.createObjectNode().put("title", "看板");
        args.set("scene", scene);

        JsonNode created = JSON.valueToTree(tools.call("create_drawing", args, drawingsToken(DRAWINGS_SCOPE)));
        assertEquals("dr_new", created.path("id").asText());
        assertEquals("/drawings?drawing=dr_new", created.path("url").asText());
        assertTrue(created.path("shareUrl").isMissingNode());
        assertTrue(created.path("token").isMissingNode());
        verifyNoInteractions(shares);

        ArgumentCaptor<CreateDrawingFileRequest> captor = ArgumentCaptor.forClass(CreateDrawingFileRequest.class);
        verify(drawings).create(captor.capture(), eq("wg"));
        JsonNode persisted = JSON.readTree(captor.getValue().sceneJson());
        assertEquals("excalidraw", persisted.path("type").asText());
        JsonNode savedCard = persisted.path("elements").get(0);
        assertEquals("https://wao-html.invalid/page#section1", savedCard.path("link").asText());
        assertEquals("日报.html", savedCard.path("customData").path("waoHtml").path("name").asText());
        assertEquals("<h1>OK</h1>", savedCard.path("customData").path("waoHtml").path("source").asText());
        assertTrue(savedCard.path("customData").path("waoHtml").path("extra").isMissingNode());
        assertEquals("kpi-zone", savedCard.path("customData").path("waoManagedZone").path("zoneId").asText());
    }

    @Test
    void createDrawingRejectsUnsafeEmbeddableOrExcessiveWaoHtml() {
        AuthenticatedToken token = drawingsToken(DRAWINGS_SCOPE);

        // javascript: link rejected
        ObjectNode badLinkScene = JSON.createObjectNode();
        badLinkScene.putArray("elements").addObject()
                .put("id", "e1").put("type", "embeddable").put("link", "javascript:alert(1)");
        ObjectNode badLinkArgs = JSON.createObjectNode().put("title", "非法链接");
        badLinkArgs.set("scene", badLinkScene);
        assertThrows(BadRequestException.class, () -> tools.call("create_drawing", badLinkArgs, token));

        // > 20 waoHtml cards rejected
        ObjectNode tooManyScene = JSON.createObjectNode();
        ArrayNode els = tooManyScene.putArray("elements");
        for (int i = 0; i < 21; i++) {
            ObjectNode el = els.addObject().put("id", "h" + i).put("type", "embeddable")
                    .put("link", "https://wao-html.invalid/page");
            el.putObject("customData").putObject("waoHtml").put("name", "a.html").put("source", "<p>x</p>");
        }
        ObjectNode tooManyArgs = JSON.createObjectNode().put("title", "超限卡片");
        tooManyArgs.set("scene", tooManyScene);
        assertThrows(BadRequestException.class, () -> tools.call("create_drawing", tooManyArgs, token));
    }

    @Test
    void updateDrawingEnforcesExpectedRevisionAndReturns409Conflict() {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 14, 0);
        when(drawings.get("dr1", "wg")).thenReturn(
                new DrawingFileDto("dr1", "旧标题", "excalidraw", DrawingFileService.EMPTY_SCENE, 5, now, now, null, null, true));

        ObjectNode scene = JSON.createObjectNode();
        scene.putArray("elements");
        scene.putObject("appState");
        scene.putObject("files");

        ObjectNode staleArgs = JSON.createObjectNode().put("drawing_id", "dr1").put("expected_revision", 4);
        staleArgs.set("scene", scene);
        ConflictException conflict = assertThrows(ConflictException.class,
                () -> tools.call("update_drawing", staleArgs, drawingsToken(DRAWINGS_SCOPE)));
        assertTrue(conflict.getMessage().contains("409"));
        verify(drawings, never()).save(anyString(), any(), anyString());
        verify(drawings, never()).rename(anyString(), any(), anyString());

        when(drawings.save(eq("dr1"), any(SaveDrawingFileRequest.class), eq("wg"))).thenReturn(
                new DrawingFileDto("dr1", "旧标题", "excalidraw", DrawingFileService.EMPTY_SCENE, 6, now, now, null, null, true));
        when(drawings.rename(eq("dr1"), any(RenameDrawingFileRequest.class), eq("wg"))).thenReturn(
                new DrawingFileSummaryDto("dr1", "新标题", "excalidraw", 6, now, now, null, null));

        ObjectNode freshArgs = JSON.createObjectNode()
                .put("drawing_id", "dr1").put("expected_revision", 5).put("title", "新标题");
        freshArgs.set("scene", scene);
        JsonNode updated = JSON.valueToTree(tools.call("update_drawing", freshArgs, drawingsToken(DRAWINGS_SCOPE)));
        assertEquals(6, updated.path("revision").asInt());
        assertEquals("新标题", updated.path("title").asText());
        assertEquals("/drawings?drawing=dr1", updated.path("url").asText());
        verifyNoInteractions(shares);
    }

    @Test
    void shareDrawingOnlyCreatesPublicShareOnExplicitCall() {
        LocalDateTime now = LocalDateTime.of(2026, 12, 31, 15, 0);
        when(drawings.getSummary("dr1", "wg")).thenReturn(
                new DrawingFileSummaryDto("dr1", "架构图", "excalidraw", 2, now, now, null, null));
        Instant createdAt = Instant.parse("2026-12-31T07:00:00Z");
        Instant expiresAt = Instant.parse("2027-01-07T07:00:00Z");
        String shareToken = "ds_" + "a".repeat(43);
        when(shares.create("wg", "dr1", "7d")).thenReturn(
                new DrawingPublicShareService.Entry("sh1", createdAt, expiresAt, shareToken));

        JsonNode shared = JSON.valueToTree(tools.call("share_drawing",
                JSON.createObjectNode().put("drawing_id", "dr1"), drawingsToken(DRAWINGS_SCOPE)));
        assertEquals("sh1", shared.path("id").asText());
        assertEquals("/s/drawing#" + shareToken, shared.path("shareUrl").asText());
        assertEquals("/drawings?drawing=dr1", shared.path("url").asText());
        verify(shares, times(1)).create("wg", "dr1", "7d");
    }
}
