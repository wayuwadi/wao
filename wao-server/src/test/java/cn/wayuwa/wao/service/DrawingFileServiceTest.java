package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.DrawingFileEntity;
import cn.wayuwa.wao.domain.DrawingFileVersionEntity;
import cn.wayuwa.wao.dto.CreateDrawingFileRequest;
import cn.wayuwa.wao.dto.DrawingTrashRow;
import cn.wayuwa.wao.dto.RenameDrawingFileRequest;
import cn.wayuwa.wao.dto.SaveDrawingFileRequest;
import cn.wayuwa.wao.mapper.DrawingFileMapper;
import cn.wayuwa.wao.mapper.DrawingPublicShareMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class DrawingFileServiceTest {
    @Test
    void retriesReadTheCommittedSceneAfterAnOverlappingSave() throws Exception {
        // MySQL's repeatable-read snapshot would hide the first request's commit
        // after saveScene waits for it and returns zero for the old revision.
        var attributes = new org.springframework.transaction.annotation.AnnotationTransactionAttributeSource();
        for (String method : List.of("save", "restore")) {
            var signature = method.equals("save")
                    ? DrawingFileService.class.getMethod(method, String.class, SaveDrawingFileRequest.class, String.class)
                    : DrawingFileService.class.getMethod(method, String.class, int.class, int.class, String.class);
            assertThat(attributes.getTransactionAttribute(signature, DrawingFileService.class).getIsolationLevel())
                    .isEqualTo(org.springframework.transaction.TransactionDefinition.ISOLATION_READ_COMMITTED);
        }
    }

    @Test void linkedDrawingUsesLibraryPermissionEvenForOriginalCreator() {
        var access = mock(KnowledgeAccessService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "knowledgeAccess", access);
        var drawing = file("linked", OWNER, 1); drawing.setKbId("library"); drawing.setDocId("doc");
        when(mapper.findOwned("linked", OWNER)).thenReturn(drawing);
        when(mapper.findKnowledge("linked")).thenReturn(drawing);
        when(mapper.findOwnedAtRevision("linked", OWNER, 1)).thenReturn(drawing);
        when(mapper.findKnowledgeAtRevision("linked", 1)).thenReturn(drawing);
        when(mapper.listOwned(OWNER)).thenReturn(List.of(drawing));
        assertThatThrownBy(() -> service.get("linked", OWNER)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.get("linked", OWNER, 1)).isInstanceOf(NotFoundException.class);
        assertThat(service.list(OWNER)).isEmpty();
        when(access.visible("library", OTHER)).thenReturn(true);
        assertThat(service.get("linked", OTHER).id()).isEqualTo("linked");
        assertThat(service.get("linked", OTHER, 1).id()).isEqualTo("linked");
        when(access.visible("library", OTHER)).thenReturn(false);
        assertThatThrownBy(() -> service.get("linked", OTHER, 1)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.versions("linked", OTHER)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.restore("linked", 1, 1, OTHER)).isInstanceOf(NotFoundException.class);
        verify(mapper, never()).findVersion("linked", 1, OWNER);
    }

    private static final String OWNER = "wd";
    private static final String OTHER = "wg";
    private static final String SCENE = "{\"type\":\"excalidraw\",\"elements\":[],\"appState\":{},\"files\":{}}";
    private static final String CHANGED_SCENE = "{\"type\":\"excalidraw\",\"elements\":[{\"id\":\"shape\"}],\"appState\":{}}";
    private final DrawingFileMapper mapper = mock(DrawingFileMapper.class);
    private final DrawingFileService service = new DrawingFileService(mapper, new ObjectMapper());

    @Test
    void createsEmptyFileForCurrentMemberOnly() {
        service.create(new CreateDrawingFileRequest("  "), OWNER);

        ArgumentCaptor<DrawingFileEntity> captor = ArgumentCaptor.forClass(DrawingFileEntity.class);
        verify(mapper).insert(captor.capture());
        DrawingFileEntity created = captor.getValue();
        assertThat(created.getOwnerMemberId()).isEqualTo(OWNER);
        assertThat(created.getTitle()).isEqualTo(DrawingFileService.DEFAULT_TITLE);
        assertThat(created.getEngine()).isEqualTo(DrawingFileService.ENGINE_EXCALIDRAW);
        assertThat(created.getSceneJson()).isEqualTo(DrawingFileService.EMPTY_SCENE);
        assertThat(created.getRevision()).isEqualTo(1);
        verify(mapper, never()).insertVersion(any(), anyInt(), any(), any());
    }

    @Test
    void createRequestAcceptsLegacyAndGroupJson() throws Exception {
        ObjectMapper json = new ObjectMapper();
        assertThat(json.readValue("{\"title\":\"旧格式\"}", CreateDrawingFileRequest.class).groupId()).isNull();
        assertThat(json.readValue("{\"title\":\"新格式\",\"groupId\":\"g1\"}", CreateDrawingFileRequest.class).groupId()).isEqualTo("g1");
        var drawioReq = json.readValue("{\"title\":\"架构图\",\"engine\":\"drawio\"}", CreateDrawingFileRequest.class);
        assertThat(drawioReq.engine()).isEqualTo("drawio");
    }

    @Test
    void createRequestValidationAllowsTenMegabytesAndValidatesEnginePattern() throws Exception {
        var factory = jakarta.validation.Validation.buildDefaultValidatorFactory();
        var validator = factory.getValidator();
        try {
            String largePayload = "{\"type\":\"wao-drawio\",\"xml\":\"<mxfile>" + "a".repeat(2_000_000) + "</mxfile>\"}";
            assertThat(validator.validate(new CreateDrawingFileRequest("大图", null, largePayload, null, "drawio"))).isEmpty();
            assertThat(validator.validate(new CreateDrawingFileRequest("非法引擎", null, null, null, "mermaid"))).isNotEmpty();
            assertThat(validator.validate(new CreateDrawingFileRequest("超限", null, "x".repeat(10_000_001), null, "drawio"))).isNotEmpty();
        } finally {
            factory.close();
        }
    }

    @Test
    void createsEmptyAndPopulatedDrawioFilesWithStrictEnvelope() throws Exception {
        var emptyCreated = service.create(new CreateDrawingFileRequest("流程画板", null, null, null, "drawio"), OWNER);
        ArgumentCaptor<DrawingFileEntity> captor = ArgumentCaptor.forClass(DrawingFileEntity.class);
        verify(mapper).insert(captor.capture());
        assertThat(captor.getValue().getEngine()).isEqualTo("drawio");
        assertThat(captor.getValue().getSceneJson()).isEqualTo(DrawingFileService.EMPTY_DRAWIO_SCENE);
        assertThat(emptyCreated.engine()).isEqualTo("drawio");
        assertThat(emptyCreated.sceneJson()).isEqualTo(DrawingFileService.EMPTY_DRAWIO_SCENE);

        var tree = new ObjectMapper().readTree(DrawingFileService.EMPTY_DRAWIO_SCENE);
        assertThat(tree.path("type").asText()).isEqualTo("wao-drawio");
        assertThat(tree.path("version").asInt()).isEqualTo(1);
        assertThat(tree.path("xml").asText()).contains("<mxfile host=\"wao\" compressed=\"false\">");
        assertThat(tree.path("stats").path("pageCount").asInt()).isEqualTo(1);
        assertThat(tree.path("appState").path("viewBackgroundColor").asText()).isEqualTo("#ffffff");
        assertThat(tree.path("elements").isArray()).isTrue();
        assertThat(tree.path("files").isObject()).isTrue();

        String populated = drawioScene(
                "<mxfile host=\"wao\" compressed=\"false\"><diagram id=\"p1\" name=\"Page-1\"><mxGraphModel><root><mxCell id=\"0\"/><mxCell id=\"1\" parent=\"0\"/><mxCell id=\"2\" value=\"网关\" vertex=\"1\" parent=\"1\"/></root></mxGraphModel></diagram></mxfile>",
                "<svg xmlns=\"http://www.w3.org/2000/svg\" version=\"1.1\" direction=\"ltr\"><text>online=true</text><rect width=\"20\" height=\"10\"/></svg>",
                "data:image/png;base64,iVBORw0KGgo=",
                "#f8fafc",
                List.of("网关"));
        var createdWithContent = service.create(new CreateDrawingFileRequest("导入画板", null, populated, "b".repeat(32), "drawio"), OWNER);
        assertThat(createdWithContent.engine()).isEqualTo("drawio");
        assertThat(createdWithContent.sceneJson()).isEqualTo(populated);
        verify(mapper).insertVersion(eq(createdWithContent.id()), eq(1), eq(populated), any());
    }

    @Test
    void rejectsDrawioXxeScriptSvgBadPngAndInvalidExtractedText() throws Exception {
        String validXml = "<mxfile><diagram><mxGraphModel><root/></mxGraphModel></diagram></mxfile>";
        List<String> invalidScenes = List.of(
                drawioScene("<!DOCTYPE foo [<!ENTITY xxe SYSTEM \"file:///etc/passwd\">]><mxfile/>", "", "", "#ffffff", List.of()),
                drawioScene("<!doctype xml><mxGraphModel/>", "", "", "#ffffff", List.of()),
                drawioScene("<!EnTiTy secret \"x\"><mxfile/>", "", "", "#ffffff", List.of()),
                drawioScene("<svg>not drawio</svg>", "", "", "#ffffff", List.of()),
                drawioScene(validXml, "<svg><script>alert(1)</script></svg>", "", "#ffffff", List.of()),
                drawioScene(validXml, "<svg><a href=\"javascript:alert(1)\">x</a></svg>", "", "#ffffff", List.of()),
                drawioScene(validXml, "<svg onload=\"alert(1)\"></svg>", "", "#ffffff", List.of()),
                drawioScene(validXml, "<svg><rect onClick = \"evil()\"/></svg>", "", "#ffffff", List.of()),
                drawioScene(validXml, "<svg>" + "a".repeat(2_000_001) + "</svg>", "", "#ffffff", List.of()),
                drawioScene(validXml, "", "data:image/jpeg;base64,AAAA", "#ffffff", List.of()),
                drawioScene(validXml, "", "data:image/png;base64," + "A".repeat(2_000_000), "#ffffff", List.of()),
                "{\"type\":\"wao-drawio\",\"version\":1,\"xml\":\"<mxfile/>\",\"extractedText\":[123]}",
                "{\"type\":\"wao-drawio\",\"version\":1,\"xml\":\"<mxfile/>\",\"extractedText\":\"not-array\"}"
        );
        for (String bad : invalidScenes) {
            assertThatThrownBy(() -> service.create(new CreateDrawingFileRequest("非法", null, bad, null, "drawio"), OWNER))
                    .as("Expected rejection for: %s", bad.substring(0, Math.min(bad.length(), 120)))
                    .isInstanceOf(BadRequestException.class);
        }
        verify(mapper, never()).insert(any(DrawingFileEntity.class));
    }

    @Test
    void oldExcalidrawClientCannotOverwriteDrawioAndCrossEngineWritesReturn409() throws Exception {
        DrawingFileEntity drawioEntity = drawioFile("dr-dio", OWNER, 2, DrawingFileService.EMPTY_DRAWIO_SCENE);
        when(mapper.findOwned("dr-dio", OWNER)).thenReturn(drawioEntity);

        assertThatThrownBy(() -> service.save("dr-dio", new SaveDrawingFileRequest(CHANGED_SCENE, 2), OWNER))
                .isInstanceOf(ConflictException.class)
                .hasMessage("该画板为 Draw.io 格式，请升级 WAO 客户端后再编辑");
        assertThatThrownBy(() -> service.save("dr-dio", new SaveDrawingFileRequest("{\"elements\":[],\"appState\":{}}", 2), OWNER))
                .isInstanceOf(ConflictException.class)
                .hasMessage("该画板为 Draw.io 格式，请升级 WAO 客户端后再编辑");
        assertThat(drawioEntity.getSceneJson()).isEqualTo(DrawingFileService.EMPTY_DRAWIO_SCENE);

        DrawingFileEntity excalidrawEntity = file("dr-exc", OWNER, 3);
        when(mapper.findOwned("dr-exc", OWNER)).thenReturn(excalidrawEntity);
        assertThatThrownBy(() -> service.save("dr-exc", new SaveDrawingFileRequest(DrawingFileService.EMPTY_DRAWIO_SCENE, 3), OWNER))
                .isInstanceOf(ConflictException.class);
        verify(mapper, never()).saveScene(any(), any(), any(), anyInt(), any());
        verify(mapper, never()).insertVersion(any(), anyInt(), any(), any());
    }

    @Test
    void drawioSameSceneSkipsRedundantVersionsAndRecordsRollingSnapshotsOnRealChange() throws Exception {
        String xmlV1 = "<mxfile host=\"wao\"><diagram id=\"p1\" name=\"Page-1\"><mxGraphModel><root><mxCell id=\"0\"/></root></mxGraphModel></diagram></mxfile>";
        String xmlV2 = "<mxfile host=\"wao\"><diagram id=\"p1\" name=\"Page-1\"><mxGraphModel><root><mxCell id=\"0\"/><mxCell id=\"2\" value=\"变更\"/></root></mxGraphModel></diagram></mxfile>";
        String initial = drawioScene(xmlV1, "<svg/>", "", "#ffffff", List.of("旧索引"));
        String sameContentDifferentText = drawioScene(xmlV1, "<svg/>", "", "#ffffff", List.of("仅元信息变化"));
        String changedContent = drawioScene(xmlV2, "<svg><rect/></svg>", "data:image/png;base64,iVBORw0KGgo=", "#f0f4f8", List.of("变更"));

        DrawingFileEntity current = drawioFile("dr-dio", OWNER, 2, initial);
        DrawingFileEntity updated = drawioFile("dr-dio", OWNER, 3, changedContent);
        when(mapper.findOwned("dr-dio", OWNER)).thenReturn(current, current, updated);
        when(mapper.saveScene(eq("dr-dio"), eq(OWNER), eq(changedContent), eq(2), any(LocalDateTime.class))).thenReturn(1);

        // 无实质变化：不写库、不新增版本
        assertThat(service.save("dr-dio", new SaveDrawingFileRequest(sameContentDifferentText, 2), OWNER).revision()).isEqualTo(2);
        verify(mapper, never()).saveScene(any(), any(), any(), anyInt(), any());

        // 实质变化：保存并记录滚动版本快照
        var saved = service.save("dr-dio", new SaveDrawingFileRequest(changedContent, 2), OWNER);
        assertThat(saved.revision()).isEqualTo(3);
        assertThat(saved.engine()).isEqualTo("drawio");
        verify(mapper).saveScene(eq("dr-dio"), eq(OWNER), eq(changedContent), eq(2), any(LocalDateTime.class));
        verify(mapper).insertVersion(eq("dr-dio"), eq(3), eq(changedContent), any(LocalDateTime.class));
        verify(mapper).pruneVersions("dr-dio");
    }

    @Test
    void copyPreservesDrawioEngineAndCompleteXml() {
        DrawingFileEntity source = drawioFile("dr-dio", OWNER, 4, DrawingFileService.EMPTY_DRAWIO_SCENE);
        when(mapper.findOwned("dr-dio", OWNER)).thenReturn(source);
        var copied = service.copy("dr-dio", OWNER);

        ArgumentCaptor<DrawingFileEntity> captor = ArgumentCaptor.forClass(DrawingFileEntity.class);
        verify(mapper).insert(captor.capture());
        assertThat(captor.getValue().getEngine()).isEqualTo("drawio");
        assertThat(captor.getValue().getSceneJson()).isEqualTo(DrawingFileService.EMPTY_DRAWIO_SCENE);
        assertThat(copied.engine()).isEqualTo("drawio");
        assertThat(copied.sceneJson()).isEqualTo(DrawingFileService.EMPTY_DRAWIO_SCENE);
    }

    @Test
    void createsInitialSceneAndVersionOnlyOnceForTheSameMemberAndRequest() {
        var request = new CreateDrawingFileRequest("照片草图", null, CHANGED_SCENE, "a".repeat(32));
        DrawingFileEntity[] inserted = new DrawingFileEntity[1];
        when(mapper.insert(any(DrawingFileEntity.class))).thenAnswer(invocation -> {
            inserted[0] = invocation.getArgument(0);
            return 1;
        });
        var created = service.create(request, OWNER);
        when(mapper.selectById(created.id())).thenReturn(inserted[0]);
        when(mapper.findOwned(created.id(), OWNER)).thenReturn(inserted[0]);

        assertThat(created.sceneJson()).isEqualTo(CHANGED_SCENE);
        assertThat(service.create(request, OWNER)).isEqualTo(created);
        verify(mapper).insert(any(DrawingFileEntity.class));
        verify(mapper).insertVersion(eq(created.id()), eq(1), eq(CHANGED_SCENE), any());
    }

    @Test
    void createInGroupChecksOwnerBeforeCreatingAndAssignsAtomically() {
        var groups = mock(cn.wayuwa.wao.mapper.DrawingGroupMapper.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "groups", groups);
        when(groups.owned("private", OWNER)).thenReturn(0);
        assertThatThrownBy(() -> service.create(new CreateDrawingFileRequest("草图", "private"), OWNER)).isInstanceOf(NotFoundException.class);
        verify(mapper, never()).insert(any(DrawingFileEntity.class));
        when(groups.owned("g1", OWNER)).thenReturn(1);
        var created = service.create(new CreateDrawingFileRequest("草图", "g1"), OWNER);
        verify(groups).assign(OWNER, created.id(), "g1");
    }

    @Test
    void listAndGetAlwaysCarryOwnerScope() {
        DrawingFileEntity file = file("dr1", OWNER, 3);
        when(mapper.listOwned(OWNER)).thenReturn(List.of(file));
        when(mapper.findOwned("dr1", OWNER)).thenReturn(file);

        assertThat(service.list(OWNER)).singleElement().satisfies(summary -> {
            assertThat(summary.id()).isEqualTo("dr1");
            assertThat(summary.revision()).isEqualTo(3);
        });
        assertThat(service.get("dr1", OWNER).sceneJson()).isEqualTo(SCENE);
        verify(mapper).listOwned(OWNER);
        verify(mapper).findOwned("dr1", OWNER);
    }

    @Test
    void anotherMembersFileLooksMissing() {
        when(mapper.findOwned("dr1", OTHER)).thenReturn(null);

        assertThatThrownBy(() -> service.get("dr1", OTHER))
                .isInstanceOf(NotFoundException.class)
                .hasMessage("草图文件不存在");
        verify(mapper).findOwned("dr1", OTHER);
    }

    @Test
    void savesValidSceneWithOptimisticRevision() {
        DrawingFileEntity before = file("dr1", OWNER, 2);
        DrawingFileEntity after = file("dr1", OWNER, 3);
        when(mapper.findOwned("dr1", OWNER)).thenReturn(before, after);
        after.setSceneJson(CHANGED_SCENE);
        when(mapper.saveScene(eq("dr1"), eq(OWNER), eq(CHANGED_SCENE), eq(2), any(LocalDateTime.class)))
                .thenReturn(1);

        var saved = service.save("dr1", new SaveDrawingFileRequest(CHANGED_SCENE, 2), OWNER);

        assertThat(saved.revision()).isEqualTo(3);
        verify(mapper).saveScene(eq("dr1"), eq(OWNER), eq(CHANGED_SCENE), eq(2), any(LocalDateTime.class));
        verify(mapper).insertVersion(eq("dr1"), eq(3), eq(CHANGED_SCENE), any(LocalDateTime.class));
        verify(mapper).pruneVersions("dr1");
    }

    @Test
    void unchangedOfficialSerializationDoesNotCreateVersion() {
        String officialScene = "{\"type\":\"excalidraw\",\"version\":2,\"source\":\"https://excalidraw.com\","
                + "\"elements\":[],\"appState\":{\"viewBackgroundColor\":\"#ffffff\"}}";
        DrawingFileEntity current = file("dr1", OWNER, 2);
        when(mapper.findOwned("dr1", OWNER)).thenReturn(current);

        assertThat(service.save("dr1", new SaveDrawingFileRequest(officialScene, 2), OWNER).revision())
                .isEqualTo(2);
        verify(mapper, never()).saveScene(any(), any(), any(), anyInt(), any());
        verify(mapper, never()).insertVersion(any(), anyInt(), any(), any());
    }

    @Test
    void staleRevisionNeverOverwritesNewerScene() {
        DrawingFileEntity current = file("dr1", OWNER, 4);
        when(mapper.findOwned("dr1", OWNER)).thenReturn(current);
        when(mapper.saveScene(eq("dr1"), eq(OWNER), eq(CHANGED_SCENE), anyInt(), any(LocalDateTime.class)))
                .thenReturn(0);

        assertThatThrownBy(() -> service.save("dr1", new SaveDrawingFileRequest(CHANGED_SCENE, 2), OWNER))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("草稿已保留");
    }

    @Test
    void sameSceneAlreadySavedByAnotherPageIsIdempotent() {
        DrawingFileEntity before = file("dr1", OWNER, 2);
        DrawingFileEntity latest = file("dr1", OWNER, 3);
        latest.setSceneJson(CHANGED_SCENE);
        when(mapper.findOwned("dr1", OWNER)).thenReturn(before, latest);
        when(mapper.saveScene(eq("dr1"), eq(OWNER), eq(CHANGED_SCENE), eq(2), any(LocalDateTime.class)))
                .thenReturn(0);

        assertThat(service.save("dr1", new SaveDrawingFileRequest(CHANGED_SCENE, 2), OWNER).revision())
                .isEqualTo(3);
        verify(mapper, never()).insertVersion(any(), anyInt(), any(), any());
    }

    @Test
    void listsAndRestoresOwnedVersionsAsNewRevision() {
        DrawingFileEntity current = file("dr1", OWNER, 5);
        DrawingFileEntity restored = file("dr1", OWNER, 6);
        restored.setSceneJson(CHANGED_SCENE);
        DrawingFileVersionEntity version = version("dr1", 3, CHANGED_SCENE);
        when(mapper.findOwned("dr1", OWNER)).thenReturn(current, current, current, restored);
        when(mapper.listVersions("dr1", OWNER)).thenReturn(List.of(version));
        when(mapper.findVersion("dr1", 3, OWNER)).thenReturn(version);
        when(mapper.saveScene(eq("dr1"), eq(OWNER), eq(CHANGED_SCENE), eq(5), any(LocalDateTime.class)))
                .thenReturn(1);

        assertThat(service.versions("dr1", OWNER)).singleElement()
                .satisfies(item -> assertThat(item.revision()).isEqualTo(3));
        assertThat(service.restore("dr1", 3, 5, OWNER).revision()).isEqualTo(6);
        verify(mapper).insertVersion(eq("dr1"), eq(6), eq(CHANGED_SCENE), any(LocalDateTime.class));
        verify(mapper).pruneVersions("dr1");
    }

    @Test
    void anotherMembersHistoricalVersionLooksMissing() {
        when(mapper.findVersion("dr1", 2, OTHER)).thenReturn(null);

        assertThatThrownBy(() -> service.restore("dr1", 2, 4, OTHER))
                .isInstanceOf(NotFoundException.class)
                .hasMessage("草图文件不存在");
    }

    @Test
    void rejectsMalformedOrIncompleteSceneBeforeWriting() {
        when(mapper.findOwned("dr1", OWNER)).thenReturn(file("dr1", OWNER, 1));

        assertThatThrownBy(() -> service.save("dr1", new SaveDrawingFileRequest("{broken", 1), OWNER))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("有效 JSON");
        assertThatThrownBy(() -> service.save(
                "dr1", new SaveDrawingFileRequest("{\"elements\":[]}", 1), OWNER))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("完整");
        verify(mapper, never()).saveScene(any(), any(), any(), anyInt(), any());
    }

    @Test
    void renameAndDeleteCannotTouchAnotherMembersFile() {
        when(mapper.renameOwned(eq("dr1"), eq(OTHER), any(), any())).thenReturn(0);
        assertThatThrownBy(() -> service.rename(
                "dr1", new RenameDrawingFileRequest("别人的草图"), OTHER))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.delete("dr1", OTHER))
                .isInstanceOf(NotFoundException.class);
        verify(mapper, never()).moveToTrash(eq("dr1"), eq(OTHER), any());
    }

    @Test
    void movesPersonalDrawingToTrashAndRevokesPublicLinksAtTheSameTime() {
        var shares = mock(DrawingPublicShareMapper.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "publicShares", shares);
        when(mapper.findOwned("dr1", OWNER)).thenReturn(file("dr1", OWNER, 3));
        when(mapper.moveToTrash(eq("dr1"), eq(OWNER), any())).thenReturn(1);

        service.delete("dr1", OWNER);

        var deletedAt = ArgumentCaptor.forClass(LocalDateTime.class);
        verify(mapper).moveToTrash(eq("dr1"), eq(OWNER), deletedAt.capture());
        verify(shares).revokeForDrawing("dr1", deletedAt.getValue());
    }

    @Test
    void trashListsOwnerMetadataAndExpiresExactlyAfterSevenDays() {
        var deletedAt = LocalDateTime.of(2026, 11, 23, 12, 0);
        when(mapper.listTrash(eq(OWNER), any())).thenReturn(List.of(new DrawingTrashRow("dr1", "临时草图", "临时分组", deletedAt)));
        assertThat(service.listTrash(OWNER)).singleElement().satisfies(entry -> {
            assertThat(entry.type()).isEqualTo("drawing");
            assertThat(entry.parent()).isEqualTo("临时分组");
            assertThat(entry.expiresAt()).isEqualTo("2026-11-30T12:00:00+08:00");
        });
        assertThatThrownBy(() -> service.restoreTrash("dr1", OTHER)).isInstanceOf(NotFoundException.class);
        when(mapper.restoreTrash(eq("dr1"), eq(OWNER), any())).thenReturn(1, 0);
        service.restoreTrash("dr1", OWNER);
        assertThatThrownBy(() -> service.restoreTrash("dr1", OWNER)).isInstanceOf(NotFoundException.class);
        service.purgeExpiredTrash(deletedAt.plusDays(7));
        verify(mapper).purgeTrash(deletedAt);
    }

    private DrawingFileEntity file(String id, String owner, int revision) {
        DrawingFileEntity entity = new DrawingFileEntity();
        entity.setId(id);
        entity.setOwnerMemberId(owner);
        entity.setTitle("架构草图");
        entity.setEngine(DrawingFileService.ENGINE_EXCALIDRAW);
        entity.setSceneJson(SCENE);
        entity.setRevision(revision);
        entity.setCreatedAt(LocalDateTime.of(2026, 8, 12, 9, 0));
        entity.setUpdatedAt(LocalDateTime.of(2026, 8, 12, 10, 0));
        return entity;
    }

    private DrawingFileEntity drawioFile(String id, String owner, int revision, String sceneJson) {
        DrawingFileEntity entity = file(id, owner, revision);
        entity.setEngine(DrawingFileService.ENGINE_DRAWIO);
        entity.setSceneJson(sceneJson);
        return entity;
    }

    private String drawioScene(String xml, String previewSvg, String previewPng, String bg, List<String> extractedText)
            throws Exception {
        return new ObjectMapper().writeValueAsString(java.util.Map.of(
                "type", "wao-drawio",
                "version", 1,
                "xml", xml,
                "previewSvg", previewSvg,
                "previewPng", previewPng,
                "stats", java.util.Map.of("nodeCount", 1, "edgeCount", 0, "pageCount", 1),
                "extractedText", extractedText,
                "appState", java.util.Map.of("viewBackgroundColor", bg),
                "elements", List.of(),
                "files", java.util.Map.of()
        ));
    }

    private DrawingFileVersionEntity version(String fileId, int revision, String sceneJson) {
        DrawingFileVersionEntity entity = new DrawingFileVersionEntity();
        entity.setFileId(fileId);
        entity.setRevision(revision);
        entity.setSceneJson(sceneJson);
        entity.setCreatedAt(LocalDateTime.of(2026, 8, 12, 10, revision));
        return entity;
    }
    @Test
    void knowledgeManagedDrawingCannotBeDeletedIndependently() {
        var entity = new DrawingFileEntity(); entity.setId("dr1");
        when(mapper.findOwned("dr1", OWNER)).thenReturn(entity);
        when(mapper.linkedDocumentCount("dr1")).thenReturn(1);
        assertThatThrownBy(() -> service.delete("dr1", OWNER)).isInstanceOf(BadRequestException.class).hasMessageContaining("知识库");

        verify(mapper, never()).moveToTrash(eq("dr1"), eq(OWNER), any());
    }

    @Test
    void sharedKnowledgeDrawingRenamesDocumentThroughAuthorizedMetadataFlow() {
        var access = mock(KnowledgeAccessService.class);
        var knowledge = mock(KnowledgeService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "knowledgeAccess", access);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "knowledge", knowledge);
        var entity = file("linked", OWNER, 5); entity.setDocId("doc"); entity.setKbId("kb");
        when(mapper.findKnowledge("linked")).thenReturn(entity);
        when(access.visible("kb", OTHER)).thenReturn(true);
        when(mapper.renameOwned(eq("linked"), eq(OWNER), eq("新名称"), any())).thenReturn(1);
        when(knowledge.updateDoc(eq("doc"), any())).thenAnswer(invocation -> {
            assertThat(new KnowledgeAccessService(null, null).actor()).isEqualTo(OTHER);
            var request = (cn.wayuwa.wao.dto.PatchDocRequest) invocation.getArgument(1);
            assertThat(request.title()).isEqualTo("新名称");
            assertThat(request.content()).isNull();
            assertThat(request.blocks()).isNull();
            entity.setTitle(request.title());
            return null;
        });
        assertThat(service.rename("linked", new RenameDrawingFileRequest("新名称"), OTHER).title()).isEqualTo("新名称");
        verify(knowledge).updateDoc(eq("doc"), any());
        when(access.visible("kb", OTHER)).thenReturn(false);
        assertThatThrownBy(() -> service.rename("linked", new RenameDrawingFileRequest("禁止"), OTHER)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.save("linked", new SaveDrawingFileRequest(CHANGED_SCENE, 5), OTHER)).isInstanceOf(NotFoundException.class);
        verify(mapper, never()).saveScene(any(), any(), any(), anyInt(), any());
    }

    @Test
    void copyRequiresReadAccessAndCreatesIndependentPersonalScene() {
        DrawingFileEntity source = file("dr1", OWNER, 4);
        when(mapper.findOwned("dr1", OWNER)).thenReturn(source);
        var groups = mock(cn.wayuwa.wao.mapper.DrawingGroupMapper.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "groups", groups);
        when(groups.groupOf(OWNER, "dr1")).thenReturn("g1");
        var copied = service.copy("dr1", OWNER);
        verify(groups).assign(OWNER, copied.id(), "g1");
        ArgumentCaptor<DrawingFileEntity> captor = ArgumentCaptor.forClass(DrawingFileEntity.class);
        verify(mapper).insert(captor.capture());
        assertThat(captor.getValue().getOwnerMemberId()).isEqualTo(OWNER);
        assertThat(captor.getValue().getSceneJson()).isEqualTo(source.getSceneJson());
        assertThat(copied.title()).endsWith("副本");
        assertThat(copied.id()).isNotEqualTo(source.getId());
        assertThat(copied.docId()).isNull();
        assertThatThrownBy(() -> service.copy("dr1", OTHER)).isInstanceOf(NotFoundException.class);
    }

    @Test
    void deleteGroupIsTransactionalAndProtectsSystemAndForeignGroups() throws Exception {
        var attributes = new org.springframework.transaction.annotation.AnnotationTransactionAttributeSource();
        var signature = DrawingFileService.class.getMethod("deleteGroup", String.class, String.class);
        assertThat(attributes.getTransactionAttribute(signature, DrawingFileService.class)).isNotNull();

        var groups = mock(cn.wayuwa.wao.mapper.DrawingGroupMapper.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "groups", groups);

        // 保护系统/虚拟固定分组
        for (String reserved : List.of("", "   ", "__all__", "__ungrouped__")) {
            assertThatThrownBy(() -> service.deleteGroup(reserved, OWNER))
                    .isInstanceOf(BadRequestException.class)
                    .hasMessageContaining("不可删除");
        }
        verify(groups, never()).unassignGroup(any(), any());
        verify(groups, never()).deleteGroup(any(), any());

        // 不存在或他人分组拦截
        when(groups.owned("missing", OWNER)).thenReturn(0);
        assertThatThrownBy(() -> service.deleteGroup("missing", OWNER))
                .isInstanceOf(NotFoundException.class);
        verify(groups, never()).unassignGroup(OWNER, "missing");
        verify(groups, never()).deleteGroup("missing", OWNER);

        // 正常删除：先解除组内画板关联，再删分组，并清理目录排序中的分组键，严禁删画板本身
        when(groups.owned("g1", OWNER)).thenReturn(1);
        when(groups.deleteGroup("g1", OWNER)).thenReturn(1);
        when(groups.directoryOrder(OWNER))
                .thenReturn(new cn.wayuwa.wao.mapper.DrawingGroupMapper.DirectoryOrder("[\"g:g1\",\"g:g2\",\"f:dr1\"]", 3L));

        service.deleteGroup("g1", OWNER);

        var inOrder = org.mockito.Mockito.inOrder(groups);
        inOrder.verify(groups).owned("g1", OWNER);
        inOrder.verify(groups).unassignGroup(OWNER, "g1");
        inOrder.verify(groups).deleteGroup("g1", OWNER);
        inOrder.verify(groups).directoryOrder(OWNER);
        inOrder.verify(groups).replaceDirectoryOrder(OWNER, "[\"g:g2\",\"f:dr1\"]");
        org.mockito.Mockito.verifyNoInteractions(mapper);
    }

    @Test
    void drawioSameSceneIgnoresVolatileMxfileAttributes() throws Exception {
        String xmlBase = "<mxfile host=\"wao\" compressed=\"false\"><diagram id=\"p1\" name=\"Page-1\"><mxGraphModel><root><mxCell id=\"0\"/><mxCell id=\"1\" parent=\"0\"/><mxCell id=\"2\" value=\"SAP\" vertex=\"1\" parent=\"1\"/></root></mxGraphModel></diagram></mxfile>";
        String xmlVolatile = "<mxfile version=\"33.0.7\" agent=\"Mozilla/5.0\" modified=\"2026-12-22T06:40:00Z\" etag=\"e1\" host=\"tauri.localhost\" compressed=\"false\"><diagram id=\"p1\" name=\"Page-1\"><mxGraphModel><root><mxCell id=\"0\"/><mxCell id=\"1\" parent=\"0\"/><mxCell id=\"2\" value=\"SAP\" vertex=\"1\" parent=\"1\"/></root></mxGraphModel></diagram></mxfile>";
        String xmlRealChange = xmlVolatile.replace("SAP", "MDM");

        String sceneBase = drawioScene(xmlBase, "", "", "#ffffff", List.of("SAP"));
        String sceneVolatile = drawioScene(xmlVolatile, "", "", "#ffffff", List.of("SAP"));
        String sceneRealChange = drawioScene(xmlRealChange, "", "", "#ffffff", List.of("MDM"));

        DrawingFileEntity current = drawioFile("dr-dio-norm", OWNER, 2, sceneBase);
        when(mapper.findOwned("dr-dio-norm", OWNER)).thenReturn(current);

        // 仅 <mxfile> 易变属性变化时视为相同场景，不写库也不递增 revision
        var unchanged = service.save("dr-dio-norm", new SaveDrawingFileRequest(sceneVolatile, 2), OWNER);
        assertThat(unchanged.revision()).isEqualTo(2);
        verify(mapper, never()).saveScene(any(), any(), any(), anyInt(), any());

        // 真实节点文本变化时正常落库并递增 revision
        DrawingFileEntity updated = drawioFile("dr-dio-norm", OWNER, 3, sceneRealChange);
        when(mapper.findOwned("dr-dio-norm", OWNER)).thenReturn(current, updated);
        when(mapper.saveScene(eq("dr-dio-norm"), eq(OWNER), eq(sceneRealChange), eq(2), any(LocalDateTime.class)))
                .thenReturn(1);
        var saved = service.save("dr-dio-norm", new SaveDrawingFileRequest(sceneRealChange, 2), OWNER);
        assertThat(saved.revision()).isEqualTo(3);
        verify(mapper).saveScene(eq("dr-dio-norm"), eq(OWNER), eq(sceneRealChange), eq(2), any(LocalDateTime.class));
    }

}
