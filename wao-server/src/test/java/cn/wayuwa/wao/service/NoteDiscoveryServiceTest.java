package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.domain.AiAssistantRunEntity;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.mapper.AiAssistantRunMapper;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import cn.wayuwa.wao.mapper.NoteDiscoveryMapper;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.util.ReflectionTestUtils;

/** 验证 NoteDiscoveryService 批量查库收敛、最小列投影与 500 条分块。 */
class NoteDiscoveryServiceTest {

    private NoteDiscoveryMapper db;
    private DocMapper docs;
    private AiAssistantRunMapper runs;
    private LocalNoteAiService local;
    private VaultCryptoService crypto;
    private MockEnvironment env;
    private ObjectMapper json;
    private NoteDiscoveryService service;

    @BeforeEach
    void setup() {
        db = mock(NoteDiscoveryMapper.class);
        docs = mock(DocMapper.class);
        runs = mock(AiAssistantRunMapper.class);
        local = mock(LocalNoteAiService.class);
        crypto = mock(VaultCryptoService.class);
        json = new ObjectMapper();
        when(local.enabled()).thenReturn(true);
        when(local.ready()).thenReturn(true);
        when(local.capabilityId()).thenReturn("cap-1");
        env = new MockEnvironment().withProperty("wao.ai.discoveries.enabled", "true");
        var ds = new DriverManagerDataSource("jdbc:h2:mem:" + UUID.randomUUID(), "sa", "");
        service = new NoteDiscoveryService(
                db, docs, runs, local, mock(LocalCodexModelService.class),
                mock(MemberPreferenceMapper.class), new NoteDiscoveryIndexService(json),
                new NoteDiscoveryValidator(json), json, crypto, env,
                new DataSourceTransactionManager(ds));
    }

    private static DocEntity doc(String id, int rev, String markdown, String title) {
        DocEntity d = new DocEntity();
        d.setId(id);
        d.setRev(rev);
        d.setTitle(title);
        d.setContentMarkdown(markdown);
        d.setCreatedAt(LocalDateTime.of(2026, 12, 1, 10, 0));
        return d;
    }

    @Test
    @SuppressWarnings("unchecked")
    void artifactBatchesSourceDocsWithFingerprintProjectionAndSkipsDocsForLegacy() {
        DocEntity d1 = doc("d1", 1, "小记一内容", "标题一");
        DocEntity d2 = doc("d2", 2, "小记二内容", "标题二");
        when(db.one(anyString(), any(Object[].class))).thenAnswer(inv -> {
            String sql = inv.getArgument(0);
            if (sql.contains("FROM note_mining_artifact")) {
                return Map.of("id", "art-1", "origin", "AUTO", "kind", "PATTERN",
                        "headline", "跨小记线索", "content_text", "观察内容",
                        "rationale_text", "价值原因", "validity", "VALID");
            }
            return null;
        });
        when(db.rows(anyString(), any(Object[].class))).thenReturn(List.of(
                Map.of("doc_id", "d1", "doc_rev", 1, "doc_title", "标题一", "excerpt", "摘录一",
                        "body_fingerprint", NoteDiscoveryIndexService.hash("小记一内容")),
                Map.of("doc_id", "d2", "doc_rev", 2, "doc_title", "标题二", "excerpt", "摘录二",
                        "body_fingerprint", NoteDiscoveryIndexService.hash("小记二内容"))));
        when(db.eligible("m1", "d1")).thenReturn(true);
        when(db.eligible("m1", "d2")).thenReturn(true);
        when(docs.selectList(any())).thenReturn(List.of(d1, d2));

        Map<String, Object> item = service.item("m1", "art-1");

        assertThat(item.get("restricted")).isEqualTo(false);
        assertThat((List<?>) item.get("evidence")).hasSize(2);
        verify(docs, never()).selectById(any());
        ArgumentCaptor<QueryWrapper<DocEntity>> captor = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(docs, times(1)).selectList(captor.capture());
        assertThat(captor.getValue().getSqlSelect())
                .isEqualTo("id,rev,content_markdown,content_json,blocks_json");

        // LEGACY 产物不需要校验正文指纹，应完全跳过 docs 查库
        when(db.one(anyString(), any(Object[].class))).thenAnswer(inv -> {
            String sql = inv.getArgument(0);
            if (sql.contains("FROM note_mining_artifact")) {
                return Map.of("id", "art-legacy", "origin", "LEGACY", "kind", "PATTERN",
                        "headline", "旧发现", "content_text", "旧内容",
                        "rationale_text", "旧原因", "validity", "VALID");
            }
            return null;
        });
        Map<String, Object> legacy = service.item("m1", "art-legacy");
        assertThat(legacy.get("restricted")).isEqualTo(false);
        verify(docs, times(1)).selectList(any());
    }

    @Test
    @SuppressWarnings("unchecked")
    void tickBatchesRunStatusLookupWithMinimalProjectionWithoutLobs() {
        when(db.rows(anyString(), any(Object[].class))).thenAnswer(inv -> {
            String sql = inv.getArgument(0);
            if (sql.contains("note_discovery_ai_attempt")) {
                return List.of(
                        Map.of("id", "att-1", "ai_run_id", "run-1", "member_id", "m1"),
                        Map.of("id", "att-2", "ai_run_id", "run-2", "member_id", "m1"));
            }
            return List.of();
        });
        when(db.one(anyString(), any(Object[].class))).thenAnswer(inv -> {
            String sql = inv.getArgument(0);
            if (sql.contains("note_discovery_ai_attempt")) {
                return Map.of("id", inv.getArgument(1), "status", "RUNNING");
            }
            return null;
        });
        AiAssistantRunEntity r1 = new AiAssistantRunEntity();
        r1.setId("run-1");
        r1.setStatus("succeeded");
        AiAssistantRunEntity r2 = new AiAssistantRunEntity();
        r2.setId("run-2");
        r2.setStatus("failed");
        when(runs.selectList(any())).thenReturn(List.of(r1, r2));

        service.tick();

        verify(runs, never()).selectById(any());
        ArgumentCaptor<QueryWrapper<AiAssistantRunEntity>> captor = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(runs, times(1)).selectList(captor.capture());
        assertThat(captor.getValue().getSqlSelect()).isEqualTo("id,status");
    }

    @Test
    @SuppressWarnings("unchecked")
    void freshChunksOver500MaterialsAndFailsFastOnIneligibleDoc() {
        Map<String, Object> schedule = Map.of("member_id", "m1", "enabled", true, "enable_generation", 1L);
        Map<String, Object> job = Map.of("member_id", "m1", "enable_generation", 1L,
                "pipeline_version", NoteDiscoveryService.PIPELINE,
                "prompt_version", NoteDiscoveryValidator.PROMPT_VERSION);
        when(db.one(anyString(), any(Object[].class))).thenReturn(schedule);
        when(db.eligible(anyString(), anyString())).thenReturn(true);

        List<NoteDiscoveryValidator.Material> materials = new ArrayList<>();
        Map<String, DocEntity> allDocs = new HashMap<>();
        for (int i = 0; i < 1005; i++) {
            String id = "d" + i;
            String body = "fact-" + i;
            allDocs.put(id, doc(id, 1, body, "t" + i));
            materials.add(new NoteDiscoveryValidator.Material(
                    id, 1, "t" + i, body, NoteDiscoveryIndexService.hash(body), "USER", "2026-12-01"));
        }
        when(docs.selectList(any())).thenAnswer(inv -> {
            QueryWrapper<DocEntity> qw = inv.getArgument(0);
            qw.getSqlSegment();
            List<DocEntity> matched = new ArrayList<>();
            for (Object val : qw.getParamNameValuePairs().values()) {
                if (val instanceof String s && allDocs.containsKey(s)) matched.add(allDocs.get(s));
            }
            return matched;
        });

        Boolean result = ReflectionTestUtils.invokeMethod(service, "fresh", job, materials);

        assertThat(result).isTrue();
        verify(docs, never()).selectById(any());
        ArgumentCaptor<QueryWrapper<DocEntity>> captor = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(docs, times(3)).selectList(captor.capture());
        assertThat(captor.getAllValues()).allSatisfy(qw ->
                assertThat(qw.getSqlSelect()).isEqualTo("id,rev,content_markdown,content_json,blocks_json"));
    }

    @Test
    @SuppressWarnings("unchecked")
    void retrieveReusesLoadedSeedsAndBatchesRemainingCandidates() {
        DocEntity seed = doc("d-seed", 1, "客户名称反复核对问题", "种子");
        DocEntity candidate = doc("d-cand", 1, "客户名称本周再次核对", "候选");
        DocEntity counter = doc("d-counter", 1, "客户名称问题已解决", "反证");
        Map<String, DocEntity> byId = Map.of("d-seed", seed, "d-cand", candidate, "d-counter", counter);

        when(db.eligible(anyString(), anyString())).thenReturn(true);
        when(db.rows(anyString(), any(Object[].class))).thenAnswer(inv -> {
            String sql = inv.getArgument(0);
            if (sql.contains("COUNT(*) AS score")) {
                return List.of(Map.of("doc_id", "d-seed", "score", 5), Map.of("doc_id", "d-cand", "score", 4));
            }
            if (sql.contains("REGEXP")) {
                return List.of(Map.of("doc_id", "d-counter"));
            }
            return List.of();
        });
        when(db.one(anyString(), any(Object[].class))).thenReturn(Map.of("provenance", "USER"));
        when(docs.selectList(any())).thenAnswer(inv -> {
            QueryWrapper<DocEntity> qw = inv.getArgument(0);
            qw.getSqlSegment();
            List<DocEntity> matched = new ArrayList<>();
            for (Object val : qw.getParamNameValuePairs().values()) {
                if (val instanceof String s && byId.containsKey(s)) matched.add(byId.get(s));
            }
            return matched;
        });

        List<NoteDiscoveryValidator.Material> materials = ReflectionTestUtils.invokeMethod(
                service, "retrieve", "m1", List.of(Map.of("doc_id", "d-seed")));

        assertThat(materials).extracting(NoteDiscoveryValidator.Material::docId)
                .containsExactly("d-seed", "d-counter", "d-cand");
        verify(docs, never()).selectById(any());
        // 1 次加载 seeds，1 次加载缺失的 d-cand + d-counter（不重复查 d-seed）
        ArgumentCaptor<QueryWrapper<DocEntity>> captor = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(docs, times(2)).selectList(captor.capture());
        assertThat(captor.getAllValues()).allSatisfy(qw ->
                assertThat(qw.getSqlSelect()).isEqualTo("id,rev,title,created_at,content_markdown,content_json,blocks_json"));
        assertThat(captor.getAllValues().get(1).getParamNameValuePairs().values())
                .doesNotContain("d-seed")
                .contains("d-cand", "d-counter");
    }

    @Test
    void currentMergesLatestJobQueryIntoSingleCall() {
        when(db.one(anyString(), any(Object[].class))).thenAnswer(inv -> {
            String sql = inv.getArgument(0);
            if (sql.contains("note_discovery_schedule")) {
                return Map.of("enabled", true, "enable_generation", 1L, "change_seq", 3L);
            }
            if (sql.contains("note_mining_job")) {
                return Map.of("result_type", "NO_FINDING", "status", "SUCCEEDED", "source_count", 6L);
            }
            if (sql.contains("AS eligible")) {
                return Map.of("eligible", 10L, "indexed", 9L);
            }
            return null;
        });

        Map<String, Object> out = service.current("m1");

        assertThat(out.get("lastOutcome")).isEqualTo("NO_FINDING");
        assertThat(((Map<?, ?>) out.get("coverage")).get("analyzed")).isEqualTo(6L);
        long jobQueries = org.mockito.Mockito.mockingDetails(db).getInvocations().stream()
                .filter(i -> i.getMethod().getName().equals("one")
                        && i.getArgument(0, String.class).contains("note_mining_job"))
                .count();
        assertThat(jobQueries).isEqualTo(1);
    }

    @Test
    @SuppressWarnings("unchecked")
    void progressLoadsRunWithProgressProjectionSkippingPromptAndWebContext() throws Exception {
        DocEntity d = doc("d1", 1, "正文事实", "标题");
        var material = new NoteDiscoveryValidator.Material(
                "d1", 1, "标题", "正文事实", NoteDiscoveryIndexService.hash("正文事实"), "USER", "2026-12-01");
        when(crypto.decrypt(any(byte[].class), any(byte[].class)))
                .thenReturn(json.writeValueAsString(Map.of("materials", List.of(material), "existing", List.of())));
        Map<String, Object> schedule = new HashMap<>(Map.of(
                "member_id", "m1", "enabled", true, "enable_generation", 1L,
                "active_job_id", "j1", "lease_epoch", 1L));
        Map<String, Object> job = new HashMap<>(Map.of(
                "id", "j1", "member_id", "m1", "enable_generation", 1L,
                "status", "GENERATING", "phase", "GENERATING", "ai_run_id", "run-9",
                "execution_scope", "cap-1", "pipeline_version", NoteDiscoveryService.PIPELINE,
                "prompt_version", NoteDiscoveryValidator.PROMPT_VERSION));
        job.put("input_cipher", new byte[] {1});
        job.put("input_nonce", new byte[] {2});
        job.put("input_seq", 1L);
        job.put("attempt_count", 1L);

        when(db.one(anyString(), any(Object[].class))).thenAnswer(inv -> {
            String sql = inv.getArgument(0);
            if (sql.contains("note_mining_job")) return job;
            if (sql.contains("note_discovery_schedule")) return schedule;
            return null;
        });
        when(db.eligible("m1", "d1")).thenReturn(true);
        when(docs.selectList(any())).thenReturn(List.of(d));
        AiAssistantRunEntity run = new AiAssistantRunEntity();
        run.setId("run-9");
        run.setMemberId("m1");
        run.setAiCapabilityId("cap-1");
        run.setStatus("provider_running");
        when(runs.selectList(any())).thenReturn(List.of(run));

        ReflectionTestUtils.invokeMethod(service, "progress", schedule, "tok-1");

        verify(runs, never()).selectById(any());
        verify(docs, never()).selectById(any());
        ArgumentCaptor<QueryWrapper<AiAssistantRunEntity>> runCaptor = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(runs, times(1)).selectList(runCaptor.capture());
        assertThat(runCaptor.getValue().getSqlSelect())
                .isEqualTo("id,member_id,ai_capability_id,status,response_text");
    }

    @Test
    @SuppressWarnings("unchecked")
    void indexMemberBatchesBackfillAndPendingDocsWithIndexProjection() {
        Map<String, Object> schedule = new HashMap<>(Map.of(
                "member_id", "m1", "backfill_high_water_json", "{\"time\":\"2026-12-31 00:00:00\"}",
                "backfill_cursor_json", "{\"phase\":\"RECENT\",\"time\":\"2026-12-31 00:00:00\",\"id\":\"~\"}",
                "index_complete", false));
        when(db.lock("m1")).thenReturn(schedule);
        when(db.one(anyString(), any(Object[].class))).thenAnswer(inv -> {
            String sql = inv.getArgument(0);
            if (sql.contains("note_discovery_daily_budget")) return Map.of("indexed_docs", 0L);
            return null;
        });
        when(db.rows(anyString(), any(Object[].class))).thenAnswer(inv -> {
            String sql = inv.getArgument(0);
            if (sql.contains("SELECT d.id,d.created_at FROM doc")) {
                return List.of(
                        Map.of("id", "b1", "created_at", "2026-12-30 10:00:00"),
                        Map.of("id", "b2", "created_at", "2026-12-29 10:00:00"));
            }
            if (sql.contains("SELECT doc_id FROM note_discovery_note_state")) {
                return List.of(Map.of("doc_id", "p1"), Map.of("doc_id", "p2"));
            }
            return List.of();
        });
        when(db.eligible(anyString(), anyString())).thenReturn(true);
        DocEntity b1 = doc("b1", 1, "回填正文一", "回填一");
        DocEntity b2 = doc("b2", 1, "回填正文二", "回填二");
        DocEntity p1 = doc("p1", 1, "增量正文一", "增量一");
        DocEntity p2 = doc("p2", 1, "增量正文二", "增量二");
        when(docs.selectList(any())).thenReturn(List.of(b1, b2), List.of(p1, p2));

        ReflectionTestUtils.invokeMethod(service, "indexMember", "m1");

        verify(docs, never()).selectById(any());
        ArgumentCaptor<QueryWrapper<DocEntity>> captor = ArgumentCaptor.forClass(QueryWrapper.class);
        verify(docs, times(2)).selectList(captor.capture());
        assertThat(captor.getAllValues()).allSatisfy(qw ->
                assertThat(qw.getSqlSelect())
                        .isEqualTo("id,rev,title,tags_json,content_markdown,content_json,blocks_json"));
    }
}
