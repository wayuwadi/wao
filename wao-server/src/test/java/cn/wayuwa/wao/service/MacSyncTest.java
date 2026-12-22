package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.controller.MacController;
import cn.wayuwa.wao.dto.TaskDto;
import cn.wayuwa.wao.dto.KbDto;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.DrawingFileDto;
import cn.wayuwa.wao.dto.DrawingFileSummaryDto;
import cn.wayuwa.wao.dto.FolderDto;
import cn.wayuwa.wao.dto.CreateFolderRequest;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.util.*;
import org.junit.jupiter.api.*;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.transaction.support.TransactionTemplate;

class MacSyncTest {
    private final TaskService tasks = mock(TaskService.class);
    private final String device = "a".repeat(32);
    private final TaskDto task = new TaskDto("t1","任务","p","待办","P2","m",List.of(),null,"",null,"正文",
            List.of(),List.of(),List.of(),List.of(),List.of(),List.of(),List.of(),List.of(),List.of()).withEditVersion("1");
    private MacSync sync;
    private JdbcTemplate jdbc;
    private TransactionTemplate tx;

    @BeforeEach void setup() {
        var ds = new DriverManagerDataSource("jdbc:h2:mem:"+UUID.randomUUID()+";MODE=MySQL;DB_CLOSE_DELAY=-1","sa","");
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V220__mac_sync.sql"),new ClassPathResource("db/migration/V221__mac_backup_parts.sql")).execute(ds);
        jdbc = new JdbcTemplate(ds);
        tx = new TransactionTemplate(new DataSourceTransactionManager(ds));
        sync = new MacSync(null,null,tasks,null,jdbc,new ObjectMapper(),null);
        when(tasks.list("m")).thenReturn(List.of(task));
        when(tasks.create(any(),eq("m"))).thenReturn(task);
    }

    @Test void blankLibraryAndLegacyOfflineDirectory() {
        var knowledge = mock(KnowledgeService.class);
        sync = new MacSync(knowledge, null, tasks, null, jdbc, new ObjectMapper(), null);
        String id = "local-" + device;
        when(knowledge.createKb(any())).thenReturn(new KbDto("kb1", "资料", null, null, null, false,
                "", List.of(), null, "仅自己", false));
        var blank = new MacSync.Item("kb", id, "资料", "", null, null, null, null, null, false, null);
        var receipt = sync.write("a", "m", device, new MacSync.Change("1".repeat(32), blank, null, false));
        assertThat(receipt.folder()).isNull();
        verify(knowledge, never()).createFolder(any(), any());

        when(knowledge.getKb("kb1")).thenReturn(new KbDto("kb1", "资料", null, null, null, false,
                "", List.of(new FolderDto("f1", "文档", List.of())), null, "仅自己", false));
        var legacy = new MacSync.Item("kb", id, "资料", "", null, null, "f-" + id, null, null, false, null);
        var change = new MacSync.Change("2".repeat(32), legacy, null, false);
        assertThat(sync.write("a", "m", device, change).folder()).isEqualTo("f1");
        assertThat(sync.write("a", "m", device, change).folder()).isEqualTo("f1");
        verify(knowledge).createFolder("kb1", new CreateFolderRequest("文档"));
    }

    @Test void mergeOnlyUncontestedFields() {
        assertThat(MacSync.merge("初稿","远端","初稿")).isNull();
        assertThat(MacSync.merge("初稿","初稿","本机")).isEqualTo("本机");
        assertThatThrownBy(()->MacSync.merge("初稿","对方","本机")).isInstanceOf(ConflictException.class);
    }

    @Test void detectRevocationWithoutNotification() {
        var page = sync.pull("m","task",Map.of("revoked","v1"));
        assertThat(page.removed()).containsExactly("revoked");
        assertThat(page.items().get(0).shared()).isTrue();
        assertThat(page.web()).containsOnly(entry("t1", task));
        assertThat(sync.pull("m","task",Map.of("t1",page.items().get(0).version())).web()).isEmpty();
        assertThat(sync.pull("other","task",Map.of("t1","v1")).web()).isEmpty();
        assertThat(sync.pull("m","task",Map.of("t1",page.items().get(0).version())).items()).isEmpty();
    }

    @Test void fingerprintsTrackChangesAndExposeInStatus() {
        var initial = sync.fingerprints("m");
        assertThat(initial).containsKey("task");
        assertThat(sync.fingerprints("m")).isEqualTo(initial);

        var updated = new TaskDto("t1","任务已修改","p","待办","P2","m",List.of(),null,"",null,"正文",
                List.of(),List.of(),List.of(),List.of(),List.of(),List.of(),List.of(),List.of(),List.of()).withEditVersion("2");
        when(tasks.list("m")).thenReturn(List.of(updated));
        var afterEdit = sync.fingerprints("m");
        assertThat(afterEdit.get("task")).isNotEqualTo(initial.get("task"));

        when(tasks.list("m")).thenReturn(List.of());
        var afterDelete = sync.fingerprints("m");
        assertThat(afterDelete.get("task")).isNotEqualTo(afterEdit.get("task"));

        var members = mock(CurrentMember.class);
        var http = new MockHttpServletRequest();
        var controller = new MacController(members, sync, jdbc);
        when(members.id(http)).thenReturn("m");
        when(members.accountId(http)).thenReturn("a");
        org.springframework.test.util.ReflectionTestUtils.setField(controller, "syncMembers", "m");
        @SuppressWarnings("unchecked")
        var body = (Map<String, Object>) controller.status(
                new MacController.Request("a", "m", device, null, null, null, null, null), http).data();
        assertThat(body).containsKey("fingerprints");
        assertThat(body.get("fingerprints")).isEqualTo(afterDelete);
    }

    @Test void idempotentAcrossLostReplies() {
        var item = sync.pull("m","task",Map.of()).items().get(0);
        var c = new MacSync.Change("1".repeat(32),item,null,false);
        var saved = tx.execute(s->sync.write("a","m",device,c));
        assertThat((Object)tx.execute(s->sync.write("a","m",device,c))).isEqualTo(saved);
        verify(tasks,times(1)).create(any(),eq("m"));
        assertThatThrownBy(()->tx.execute(s->sync.write("a","m",device,new MacSync.Change(c.operation(),item,null,true))))
                .isInstanceOf(ConflictException.class);
    }

    @Test void backupsAreSessionBoundAndVerified() {
        var members = mock(CurrentMember.class);
        var http = new MockHttpServletRequest();
        var controller = new MacController(members,sync,jdbc);
        byte[] bytes = new byte[4096];
        var upload = new MacController.Request("a","m",device,null,null,null,MacSync.hash(bytes),bytes);
        assertThatThrownBy(()->controller.backups(upload,http)).isInstanceOf(UnauthorizedException.class);
        when(members.id(http)).thenReturn("m");
        when(members.accountId(http)).thenReturn("a");
        assertThatThrownBy(()->controller.backups(upload,http)).isInstanceOf(cn.wayuwa.wao.common.ForbiddenException.class);
        org.springframework.test.util.ReflectionTestUtils.setField(controller,"backupMembers","m");
        controller.backups(upload,http);
        var get = new MacController.Request("a","m",device,null,null,null,MacSync.hash(bytes),null);
        assertThat((byte[])controller.backups(get,http).data()).isEqualTo(bytes);
        when(members.id(http)).thenReturn("other");
        assertThatThrownBy(()->controller.backups(get,http)).isInstanceOf(UnauthorizedException.class);
    }

    @Test void pairAccessDoesNotExtendToTheOrganization() {
        var access = new KnowledgeAccessService(null,null);
        var kb = new cn.wayuwa.wao.domain.KbEntity();
        kb.setOwnerId("first");
        kb.setPerm("双人:second");
        assertThat(access.visible(kb,"first")).isTrue();
        assertThat(access.visible(kb,"second")).isTrue();
        assertThat(access.visible(kb,"third")).isFalse();
        kb.setPerm("仅自己");
        assertThat(access.visible(kb,"second")).isFalse();
    }

    @Test void publishOnlyCompleteBackupsAndRestoreOnAnotherDevice() {
        var members = mock(CurrentMember.class);
        var http = new MockHttpServletRequest();
        var c = new MacController(members,sync,jdbc);
        when(members.id(http)).thenReturn("m");
        when(members.accountId(http)).thenReturn("a");
        org.springframework.test.util.ReflectionTestUtils.setField(c,"backupMembers","m,other");
        byte[] file=new byte[1024*1024+4096];
        file[file.length-1]=13;
        String digest=MacSync.hash(file);
        var first=new MacController.Piece("a","m",device,digest,0,Arrays.copyOf(file,1024*1024));
        var last=new MacController.Piece("a","m",device,digest,1,Arrays.copyOfRange(file,1024*1024,file.length));
        var get=new MacController.Piece("a","m","c".repeat(32),digest,1,null);
        c.piece("put",first,http);
        assertThatThrownBy(()->c.piece("finish",last,http)).isInstanceOf(cn.wayuwa.wao.common.BadRequestException.class);
        assertThatThrownBy(()->c.piece("get",get,http)).isInstanceOf(cn.wayuwa.wao.common.NotFoundException.class);
        c.piece("put",last,http);
        c.piece("put",last,http);
        assertThat(c.piece("finish",last,http).data().toString()).isEqualTo(digest);
        assertThat((byte[])c.piece("get",get,http).data()).isEqualTo(last.data());
        when(members.id(http)).thenReturn("other");
        when(members.accountId(http)).thenReturn("b");
        var other=new MacController.Piece("b","other",device,digest,1,null);
        assertThatThrownBy(()->c.piece("get",other,http)).isInstanceOf(cn.wayuwa.wao.common.NotFoundException.class);
    }

    @Test void spreadsheetDocsAreIncludedInDocFingerprintsAndPull() {
        var knowledge = mock(KnowledgeService.class);
        sync = new MacSync(knowledge, null, tasks, null, jdbc, new ObjectMapper(), null);
        when(knowledge.listKbs()).thenReturn(List.of(
                new KbDto("kb1", "资料库", null, null, null, false, "", List.of(new FolderDto("f1", "默认", List.of("sheet1", "draw1"))), "m", "仅自己", false)));
        var sheet = new DocDto("sheet1", "排期表", "m", "2026-12-18T00:00:00Z", "2026-12-18T00:00:00Z",
                false, List.of(), List.of(), null, List.of(), "kb1", "f1", 3, List.of(), true, false, "spreadsheet", null);
        var drawing = new DocDto("draw1", "画板", "m", "2026-12-18T00:00:00Z", "2026-12-18T00:00:00Z",
                false, List.of(), List.of(), null, List.of(), "kb1", "f1", 1, List.of(), true, false, "drawing", "dr1");
        when(knowledge.catalog(false)).thenReturn(List.of(sheet, drawing));

        var fps = sync.fingerprints("m");
        assertThat(fps).containsKey("doc");
        var page = sync.pull("m", "doc", Map.of());
        assertThat(page.items()).hasSize(1);
        assertThat(page.items().get(0).id()).isEqualTo("sheet1");
        assertThat(page.web()).containsKey("sheet1");
        assertThat(page.web()).doesNotContainKey("draw1");
    }

    @Test void drawingPullReturnsCompleteSummaryMetadataInWeb() {
        var drawingFiles = mock(DrawingFileService.class);
        sync = new MacSync(null, drawingFiles, tasks, null, jdbc, new ObjectMapper(), null);
        var created = LocalDateTime.of(2026, 12, 18, 9, 0);
        var updated = LocalDateTime.of(2026, 12, 21, 10, 30);
        when(drawingFiles.list("m")).thenReturn(List.of(
                new DrawingFileSummaryDto("dr1", "SAP 入湖流程", "drawio", 11, created, updated, "kb1", "doc1")));
        when(drawingFiles.get("dr1", "m")).thenReturn(
                new DrawingFileDto("dr1", "SAP 入湖流程", "drawio", DrawingFileService.EMPTY_DRAWIO_SCENE, 11, created, updated, "kb1", "doc1", true));

        var page = sync.pull("m", "drawing", Map.of());
        assertThat(page.items()).hasSize(1);
        assertThat(page.items().get(0).engine()).isEqualTo("drawio");
        assertThat(page.web()).containsKey("dr1");
        @SuppressWarnings("unchecked")
        var meta = (Map<String, Object>) page.web().get("dr1");
        assertThat(meta)
                .containsEntry("id", "dr1")
                .containsEntry("title", "SAP 入湖流程")
                .containsEntry("engine", "drawio")
                .containsEntry("revision", 11)
                .containsEntry("createdAt", created)
                .containsEntry("updatedAt", updated)
                .containsEntry("kbId", "kb1")
                .containsEntry("docId", "doc1")
                .containsEntry("canShare", true);

        // 版本摘要一致时跳过重复拉取
        assertThat(sync.pull("m", "drawing", Map.of("dr1", page.items().get(0).version())).items()).isEmpty();
    }

    @Test void drawingWriteDetectsDrawioEngineOnCreateAndBlocksLegacyOverwriteWith409() {
        var drawingMapper = mock(cn.wayuwa.wao.mapper.DrawingFileMapper.class);
        var realDrawings = new DrawingFileService(drawingMapper, new ObjectMapper());
        sync = new MacSync(null, realDrawings, tasks, null, jdbc, new ObjectMapper(), null);
        var createdFiles = new HashMap<String, cn.wayuwa.wao.domain.DrawingFileEntity>();
        when(drawingMapper.insert(any(cn.wayuwa.wao.domain.DrawingFileEntity.class))).thenAnswer(inv -> {
            var e = inv.<cn.wayuwa.wao.domain.DrawingFileEntity>getArgument(0);
            createdFiles.put(e.getId(), e);
            return 1;
        });
        when(drawingMapper.findOwned(anyString(), eq("m"))).thenAnswer(inv -> createdFiles.get(inv.getArgument(0)));

        // 1. 缺失 engine 字段时从 body 自动识别 wao-drawio
        var autoDetectItem = new MacSync.Item("drawing", "local-1", "自动识别架构图",
                DrawingFileService.EMPTY_DRAWIO_SCENE, null, null, null, null, null, false, null);
        var receipt1 = sync.write("a", "m", device, new MacSync.Change("1".repeat(32), autoDetectItem, null, false));
        assertThat(createdFiles.get(receipt1.id()).getEngine()).isEqualTo("drawio");

        // 2. 显式传入 engine = drawio 且空 body 时由服务端补齐空信封
        var explicitItem = new MacSync.Item("drawing", "local-2", "空白流程图",
                "", null, null, null, null, null, false, null, "drawio");
        var receipt2 = sync.write("a", "m", device, new MacSync.Change("2".repeat(32), explicitItem, null, false));
        assertThat(createdFiles.get(receipt2.id()).getEngine()).isEqualTo("drawio");
        assertThat(createdFiles.get(receipt2.id()).getSceneJson()).isEqualTo(DrawingFileService.EMPTY_DRAWIO_SCENE);

        // 3. 旧客户端用 Excalidraw JSON 覆写 Draw.io 画板时触发 409 Conflict 且不落库
        jdbc.execute("CREATE TABLE IF NOT EXISTS drawing_file(id VARCHAR(32) PRIMARY KEY)");
        jdbc.update("INSERT INTO drawing_file(id) VALUES(?)", receipt1.id());
        var legacyBase = new MacSync.Item("drawing", receipt1.id(), "自动识别架构图",
                null, null, null, null, null, receipt1.version(), false, null);
        var legacyOverwrite = new MacSync.Item("drawing", receipt1.id(), "自动识别架构图",
                DrawingFileService.EMPTY_SCENE, null, null, null, null, null, false, null);
        assertThatThrownBy(() -> sync.write("a", "m", device, new MacSync.Change("3".repeat(32), legacyOverwrite, legacyBase, false)))
                .isInstanceOf(ConflictException.class)
                .hasMessage("该画板为 Draw.io 格式，请升级 WAO 客户端后再编辑");
        verify(drawingMapper, never()).saveScene(any(), any(), any(), anyInt(), any());
    }
}
