package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.domain.MemberWeReadBindingEntity;
import cn.wayuwa.wao.domain.VoiceRecordingEntity;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.mapper.MemberWeReadBindingMapper;
import cn.wayuwa.wao.mapper.VoiceRecordingMapper;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.KnowledgeAccessService;
import cn.wayuwa.wao.service.KnowledgeService;
import cn.wayuwa.wao.service.WeReadGatewayClient;
import cn.wayuwa.wao.service.WeReadService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:weread;DB_CLOSE_DELAY=-1;MODE=MySQL")
class WeReadIntegrationTest {

    @Autowired JdbcTemplate sql;
    @Autowired MemberWeReadBindingMapper bindingMapper;
    @Autowired VaultCryptoService vaultCrypto;
    @Autowired ObjectMapper objectMapper;

    private CurrentMember currentMember;
    private DocMapper docMapper;
    private KnowledgeAccessService knowledgeAccess;
    private VoiceRecordingMapper voiceRecordingMapper;
    private ConversationMapper conversationMapper;
    private ConversationService conversationService;

    private HttpServer mockGateway;
    private List<RecordedRequest> recordedRequests;
    private AtomicBoolean failGateway;
    private AtomicInteger importStatus;
    private MutableClock testClock;
    private MockMvc mvc;

    record RecordedRequest(String authHeader, JsonNode body) {}

    static final class MutableClock extends Clock {
        private final AtomicReference<Instant> current;

        MutableClock(Instant initial) {
            this.current = new AtomicReference<>(initial);
        }

        void advanceSeconds(long seconds) {
            current.updateAndGet(t -> t.plusSeconds(seconds));
        }

        @Override
        public ZoneId getZone() { return ZoneOffset.UTC; }

        @Override
        public Clock withZone(ZoneId zone) { return this; }

        @Override
        public Instant instant() { return current.get(); }
    }

    @BeforeEach
    void setUp() throws Exception {
        sql.execute("DROP TABLE IF EXISTS member_weread_binding");
        sql.execute("DROP TABLE IF EXISTS member");
        sql.execute("""
                CREATE TABLE member (
                    id VARCHAR(32) PRIMARY KEY,
                    name VARCHAR(64) NOT NULL,
                    initial VARCHAR(8) NOT NULL,
                    color VARCHAR(32) NOT NULL,
                    role VARCHAR(32) NOT NULL,
                    directory_visible TINYINT(1) NOT NULL DEFAULT 1
                )
                """);
        sql.execute("""
                CREATE TABLE member_weread_binding (
                    member_id VARCHAR(32) PRIMARY KEY,
                    api_key_cipher VARBINARY(1024) NOT NULL,
                    api_key_nonce VARBINARY(12) NOT NULL,
                    key_hint VARCHAR(16) NOT NULL,
                    share_reading_enabled TINYINT(1) NOT NULL DEFAULT 1,
                    summary_cache_json MEDIUMTEXT NULL,
                    summary_synced_at DATETIME(6) NULL,
                    updated_at DATETIME(6) NOT NULL,
                    CONSTRAINT fk_member_weread_binding_member FOREIGN KEY (member_id) REFERENCES member(id) ON DELETE CASCADE
                )
                """);
        ensureTestMember("m1", "娃哥");
        ensureTestMember("m2", "娃弟");
        ensureTestMember("m3", "陌生人");

        recordedRequests = new CopyOnWriteArrayList<>();
        failGateway = new AtomicBoolean(false);
        importStatus = new AtomicInteger(1);
        testClock = new MutableClock(Instant.parse("2026-12-29T12:00:00Z"));

        mockGateway = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        mockGateway.createContext("/api/agent/gateway", exchange -> {
            String auth = exchange.getRequestHeaders().getFirst("Authorization");
            String rawBody = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
            JsonNode reqJson = objectMapper.readTree(rawBody);
            recordedRequests.add(new RecordedRequest(auth, reqJson));

            if (failGateway.get()) {
                byte[] err = "{\"errcode\":-1,\"errmsg\":\"upstream rate limit for Bearer wrk-secret-should-not-leak\"}"
                        .getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(429, err.length);
                exchange.getResponseBody().write(err);
                exchange.close();
                return;
            }

            String apiName = reqJson.path("api_name").asText("");
            String resp = buildMockGatewayResponse(apiName, reqJson);
            byte[] bytes = resp.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        mockGateway.start();

        String gatewayUrl = "http://127.0.0.1:" + mockGateway.getAddress().getPort() + "/api/agent/gateway";
        WeReadGatewayClient gatewayClient = new WeReadGatewayClient(gatewayUrl, HttpClient.newHttpClient(), objectMapper);

        currentMember = mock(CurrentMember.class);
        docMapper = mock(DocMapper.class);
        knowledgeAccess = mock(KnowledgeAccessService.class);
        voiceRecordingMapper = mock(VoiceRecordingMapper.class);
        conversationMapper = mock(ConversationMapper.class);
        conversationService = mock(ConversationService.class);

        WeReadService service = new WeReadService(
                bindingMapper, vaultCrypto, gatewayClient, docMapper, knowledgeAccess,
                voiceRecordingMapper, conversationMapper, conversationService, objectMapper, testClock);
        mvc = MockMvcBuilders.standaloneSetup(new WeReadController(service, currentMember))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @AfterEach
    void tearDown() {
        if (mockGateway != null) {
            mockGateway.stop(0);
        }
    }

    private void ensureTestMember(String id, String name) {
        Integer cnt = sql.queryForObject("SELECT COUNT(*) FROM member WHERE id = ?", Integer.class, id);
        if (cnt == null || cnt == 0) {
            sql.update(
                    "INSERT INTO member(id, name, initial, color, role, directory_visible) VALUES(?, ?, ?, ?, ?, ?)",
                    id, name, name.substring(0, 1), "#4358d6", "成员", 1);
        }
    }

    private String buildMockGatewayResponse(String apiName, JsonNode req) {
        long nowSec = testClock.instant().getEpochSecond();
        return switch (apiName) {
            case "/user" -> """
                    {"errcode":0,"userVid":10086,"name":"娃哥","avatar":"","signature":""}
                    """;
            case "/readdata/detail" -> """
                    {
                      "errcode": 0,
                      "baseTime": 1798387200,
                      "totalReadTime": 23040,
                      "readDays": 6,
                      "compare": 0.39,
                      "readTimes": {
                        "1798387200": 3600,
                        "1798473600": 4200,
                        "1798560000": 5400
                      }
                    }
                    """;
            case "/shelf/sync" -> """
                    {
                      "errcode": 0,
                      "books": [
                        {"bookId":"b-secret","title":"私密日记","author":"仅自己","cover":"","category":"随笔","readUpdateTime":%d,"finishReading":0,"isTop":0,"secret":1,"readerLink":"https://weread.qq.com/web/reader/secret"},
                        {"bookId":"b-public-1","title":"纳瓦尔宝典","author":"埃里克·乔根森","cover":"http://img/1.jpg","category":"个人成长","readUpdateTime":%d,"finishReading":0,"isTop":1,"secret":0,"readerLink":"http://weread.qq.com/web/reader/nav","deepLink":"weread://book/b-public-1"},
                        {"bookId":"b-public-2","title":"设计心理学","author":"唐·诺曼","cover":"//cdn.weread.qq.com/2.jpg","category":"设计","readUpdateTime":%d,"finishReading":0,"isTop":0,"secret":0,"readerLink":"https://weread.qq.com/web/reader/design"},
                        {"bookId":"b-public-3","title":"原则","author":"瑞·达利欧","cover":"","category":"管理","readUpdateTime":%d,"finishReading":0,"isTop":0,"secret":0,"readerLink":""},
                        {"bookId":"b-public-4","title":"置身事内","author":"兰小欢","cover":"","category":"经济","readUpdateTime":%d,"finishReading":0,"isTop":0,"secret":0,"readerLink":""},
                        {"bookId":"b-old-6","title":"很久以前的书","author":"旧作者","cover":"","category":"历史","readUpdateTime":%d,"finishReading":1,"isTop":0,"secret":0,"readerLink":""}
                      ],
                      "albums": [
                        {"albumInfo":{"albumId":"a1","name":"纳瓦尔宝典（有声书）","author":"微信听书主播","cover":"http://cdn.weread.qq.com/album-1.jpg","readerLink":"http://weread.qq.com/web/audio/a1","deepLink":"weread://audio/a1"},"albumInfoExtra":{"secret":0,"readUpdateTime":1798559000}},
                        {"albumInfo":{"albumId":"a2","name":"私密有声专栏","anchor":"主讲人","cover":"//cdn.weread.qq.com/album-2.jpg","readerLink":"https://weread.qq.com/web/audio/a2"},"albumInfoExtra":{"secret":1,"readUpdateTime":1798558000}}
                      ],
                      "mp": {"name":"文章收藏","count":12}
                    }
                    """.formatted(
                            nowSec - 60,
                            nowSec - 300,
                            nowSec - 1200,
                            nowSec - 3600,
                            nowSec - 7200,
                            nowSec - 20L * 86400L);
            case "/user/notebooks" -> """
                    {
                      "errcode": 0,
                      "totalBookCount": 2,
                      "hasMore": 0,
                      "books": [
                        {"bookId":"b-public-1","noteCount":10,"reviewCount":5,"bookmarkCount":3,"readingProgress":68,"sort":1798560000},
                        {"bookId":"b-secret","noteCount":2,"reviewCount":1,"bookmarkCount":0,"readingProgress":25,"sort":1798550000}
                      ]
                    }
                    """;
            case "/book/getprogress" -> {
                String bid = req.path("bookId").asText("");
                int prog = "b-public-1".equals(bid) ? 68 : ("b-secret".equals(bid) ? 25 : 42);
                yield """
                        {"errcode":0,"book":{"bookId":"%s","progress":%d,"readingTime":18720,"updateTime":%d}}
                        """.formatted(bid, prog, nowSec - 120);
            }
            case "/book/bookmarklist" -> """
                    {
                      "errcode": 0,
                      "book": {"bookId":"b-public-1","title":"纳瓦尔宝典","author":"埃里克·乔根森","cover":"https://img/1.jpg"},
                      "chapters": [
                        {"chapterUid":10,"chapterIdx":1,"title":"第一部分 · 积累财富"}
                      ],
                      "updated": [
                        {"bookmarkId":"bm-1","bookId":"b-public-1","chapterUid":10,"markText":"追求财富，而不是金钱或地位。","createTime":1798500000}
                      ]
                    }
                    """;
            case "/review/list/mine" -> """
                    {
                      "errcode": 0,
                      "hasMore": 0,
                      "synckey": 100,
                      "reviews": [
                        {
                          "review": {
                            "reviewId": "rev-1",
                            "chapterUid": 10,
                            "chapterName": "第一部分 · 积累财富",
                            "abstract": "让自己产品化",
                            "content": "把重复动作沉淀成工具资产。",
                            "createTime": 1798510000
                          }
                        }
                      ]
                    }
                    """;
            case "/file/import" -> """
                    {"errcode":0,"status":%d,"bookId":"cb-9988"}
                    """.formatted(importStatus.get());
            default -> "{\"errcode\":0}";
        };
    }

    @Test
    void bindingEncryptionNoLeakAndPhysicalDelete() throws Exception {
        when(currentMember.id(any())).thenReturn("m1");
        String rawKey = "wrk-test-super-secret-9f2a";

        // 1. Initially unbound, default shareReadingEnabled=true
        mvc.perform(get("/api/weread/binding"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.bound").value(false))
                .andExpect(jsonPath("$.data.shareReadingEnabled").value(true));

        // 2. Bind -> validates /user with flat skill_version=1.0.7, encrypts at rest, never returns plaintext key
        String resp = mvc.perform(put("/api/weread/binding")
                        .contentType("application/json")
                        .content("""
                                {"apiKey":"%s"}
                                """.formatted(rawKey)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.bound").value(true))
                .andExpect(jsonPath("$.data.keyHint").value("wrk-***9f2a"))
                .andExpect(jsonPath("$.data.shareReadingEnabled").value(true))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(resp).doesNotContain(rawKey);

        // Verify flat payload + skill_version + Bearer header
        assertThat(recordedRequests).hasSize(1);
        RecordedRequest userReq = recordedRequests.get(0);
        assertThat(userReq.authHeader()).isEqualTo("Bearer " + rawKey);
        assertThat(userReq.body().path("api_name").asText()).isEqualTo("/user");
        assertThat(userReq.body().path("skill_version").asText()).isEqualTo("1.0.7");
        assertThat(userReq.body().has("params")).isFalse();

        // Verify AES-256-GCM ciphertext in DB (not plaintext!)
        MemberWeReadBindingEntity stored = bindingMapper.selectById("m1");
        assertThat(stored).isNotNull();
        assertThat(stored.getApiKeyNonce()).hasSize(12);
        assertThat(new String(stored.getApiKeyCipher(), StandardCharsets.UTF_8)).doesNotContain(rawKey);
        assertThat(vaultCrypto.decrypt(stored.getApiKeyCipher(), stored.getApiKeyNonce())).isEqualTo(rawKey);

        // 3. Toggle shareReadingEnabled without passing apiKey
        mvc.perform(put("/api/weread/binding")
                        .contentType("application/json")
                        .content("""
                                {"shareReadingEnabled":false}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.bound").value(true))
                .andExpect(jsonPath("$.data.shareReadingEnabled").value(false));

        // 4. Populate notes cache then DELETE binding -> physically removes DB row & clears cache
        mvc.perform(get("/api/weread/books/b-public-1/notes"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.chapters[0].items.length()").value(2));

        mvc.perform(delete("/api/weread/binding"))
                .andExpect(status().isOk());

        assertThat(bindingMapper.selectById("m1")).isNull();
        Integer rowCount = sql.queryForObject(
                "SELECT COUNT(*) FROM member_weread_binding WHERE member_id = 'm1'", Integer.class);
        assertThat(rowCount).isEqualTo(0);

        mvc.perform(get("/api/weread/books/b-public-1/notes"))
                .andExpect(status().isNotFound());
    }

    @Test
    void overviewShelfFormulaProgressLimitCacheCooldownAndDegradation() throws Exception {
        when(currentMember.id(any())).thenReturn("m1");
        mvc.perform(put("/api/weread/binding")
                        .contentType("application/json")
                        .content("""
                                {"apiKey":"wrk-overview-key-1234"}
                                """))
                .andExpect(status().isOk());
        recordedRequests.clear();

        // 1. Fresh overview fetch: 6 ebooks + 2 albums + 1 mp = 9; progress called ONLY for top 5 ebooks
        mvc.perform(get("/api/weread/overview"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.stale").value(false))
                .andExpect(jsonPath("$.data.shelfTotalCount").value(9))
                .andExpect(jsonPath("$.data.ebookCount").value(6))
                .andExpect(jsonPath("$.data.albumCount").value(2))
                .andExpect(jsonPath("$.data.mpCount").value(1))
                .andExpect(jsonPath("$.data.weeklyDurationSec").value(23040))
                .andExpect(jsonPath("$.data.weeklyActiveDays").value(6))
                .andExpect(jsonPath("$.data.dailyBars.length()").value(7))
                .andExpect(jsonPath("$.data.topBooks.length()").value(3))
                .andExpect(jsonPath("$.data.books[1].totalNoteCount").value(18))
                .andExpect(jsonPath("$.data.albums.length()").value(2))
                .andExpect(jsonPath("$.data.albums[0].albumId").value("a1"))
                .andExpect(jsonPath("$.data.albums[0].title").value("纳瓦尔宝典（有声书）"))
                .andExpect(jsonPath("$.data.albums[0].author").value("微信听书主播"))
                .andExpect(jsonPath("$.data.albums[0].cover").value("https://cdn.weread.qq.com/album-1.jpg"))
                .andExpect(jsonPath("$.data.albums[0].readerLink").value("https://weread.qq.com/web/audio/a1"))
                .andExpect(jsonPath("$.data.albums[0].deepLink").value("weread://audio/a1"))
                .andExpect(jsonPath("$.data.albums[0].secret").value(0))
                .andExpect(jsonPath("$.data.albums[1].albumId").value("a2"))
                .andExpect(jsonPath("$.data.albums[1].author").value("主讲人"))
                .andExpect(jsonPath("$.data.albums[1].cover").value("https://cdn.weread.qq.com/album-2.jpg"))
                .andExpect(jsonPath("$.data.albums[1].secret").value(1));

        List<String> progressBookIds = recordedRequests.stream()
                .filter(r -> "/book/getprogress".equals(r.body().path("api_name").asText()))
                .map(r -> r.body().path("bookId").asText())
                .toList();
        assertThat(progressBookIds).hasSize(5);
        assertThat(progressBookIds).doesNotContain("b-old-6", "a1", "a2");
        assertThat(recordedRequests).allSatisfy(r -> {
            assertThat(r.body().path("skill_version").asText()).isEqualTo("1.0.7");
            assertThat(r.body().has("params")).isFalse();
        });

        // 2. Within 10 minutes cache TTL -> 0 upstream calls
        int countAfterFirst = recordedRequests.size();
        testClock.advanceSeconds(300);
        mvc.perform(get("/api/weread/overview"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.stale").value(false))
                .andExpect(jsonPath("$.data.shelfTotalCount").value(9));
        assertThat(recordedRequests).hasSize(countAfterFirst);

        // 3. Manual refresh=true -> calls upstream; immediate second refresh within 30s hits cooldown (no upstream call)
        mvc.perform(get("/api/weread/overview?refresh=true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.stale").value(false));
        int countAfterManual = recordedRequests.size();
        assertThat(countAfterManual).isGreaterThan(countAfterFirst);

        testClock.advanceSeconds(10);
        mvc.perform(get("/api/weread/overview?refresh=true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.cooldownRemainingSec").value(20));
        assertThat(recordedRequests).hasSize(countAfterManual);

        // 4. Advance past 30s cooldown & simulate upstream 429 failure -> graceful stale snapshot, sanitized error
        testClock.advanceSeconds(25);
        failGateway.set(true);
        String degradedResp = mvc.perform(get("/api/weread/overview?refresh=true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.stale").value(true))
                .andExpect(jsonPath("$.data.error").isNotEmpty())
                .andExpect(jsonPath("$.data.shelfTotalCount").value(9))
                .andReturn().getResponse().getContentAsString(StandardCharsets.UTF_8);
        assertThat(degradedResp).doesNotContain("wrk-secret-should-not-leak");
        assertThat(degradedResp).doesNotContain("wrk-overview-key-1234");
    }

    @Test
    void peerReadingFiltersSecretBooksAndShareQuoteBlocksSecretWith403() throws Exception {
        // m1 binds WeRead and loads overview (b-secret is newest, b-public-1 is second newest)
        when(currentMember.id(any())).thenReturn("m1");
        mvc.perform(put("/api/weread/binding")
                        .contentType("application/json")
                        .content("""
                                {"apiKey":"wrk-peer-key-7788"}
                                """))
                .andExpect(status().isOk());
        mvc.perform(get("/api/weread/overview")).andExpect(status().isOk());

        // m2 shares a direct chat with m1 -> MUST see b-public-1 (NOT b-secret!)
        when(currentMember.id(any())).thenReturn("m2");
        when(conversationMapper.directPeers("m2")).thenReturn(List.of("m1"));
        mvc.perform(get("/api/weread/peer/m1/reading"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.visible").value(true))
                .andExpect(jsonPath("$.data.book.title").value("纳瓦尔宝典"))
                .andExpect(jsonPath("$.data.book.progress").value(68));

        // m3 has NO direct chat with m1 -> visible=false
        when(currentMember.id(any())).thenReturn("m3");
        when(conversationMapper.directPeers("m3")).thenReturn(List.of());
        mvc.perform(get("/api/weread/peer/m1/reading"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.visible").value(false));

        // m1 tries to share quote from secret book -> HTTP 403 Forbidden!
        when(currentMember.id(any())).thenReturn("m1");
        mvc.perform(post("/api/weread/share-quote")
                        .contentType("application/json")
                        .content("""
                                {
                                  "roomId": "room-dm-1",
                                  "bookId": "b-secret",
                                  "bookTitle": "私密日记",
                                  "quote": "绝不能外泄的私密句子"
                                }
                                """))
                .andExpect(status().isForbidden());

        // m1 shares quote from public book -> succeeds and writes meta_json kind=weread_quote
        when(conversationService.sendWithMeta(any(), any(), any(), any())).thenReturn(42L);
        mvc.perform(post("/api/weread/share-quote")
                        .contentType("application/json")
                        .content("""
                                {
                                  "roomId": "room-dm-1",
                                  "bookId": "b-public-1",
                                  "bookTitle": "纳瓦尔宝典",
                                  "chapterTitle": "第一部分 · 积累财富",
                                  "quote": "追求财富，而不是金钱或地位。",
                                  "thought": "非常契合我们的减法理念"
                                }
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.ok").value(true))
                .andExpect(jsonPath("$.data.roomId").value("room-dm-1"))
                .andExpect(jsonPath("$.data.seq").value(42));
    }

    @Test
    void importFileChecksPermissionsAndValidatesOfficialFileImportContract() throws Exception {
        when(currentMember.id(any())).thenReturn("m1");
        mvc.perform(put("/api/weread/binding")
                        .contentType("application/json")
                        .content("""
                                {"apiKey":"wrk-import-key-5566"}
                                """))
                .andExpect(status().isOk());
        recordedRequests.clear();

        // 1. Unauthorized doc -> 403
        DocEntity otherDoc = new DocEntity();
        otherDoc.setId("doc-other");
        otherDoc.setKbId("kb-private");
        otherDoc.setAuthorId("m2");
        otherDoc.setTitle("他人私有文档");
        otherDoc.setContentMarkdown("秘密内容");
        when(docMapper.selectById("doc-other")).thenReturn(otherDoc);
        when(knowledgeAccess.documentVisible(otherDoc, "m1")).thenReturn(false);

        mvc.perform(post("/api/weread/import-file")
                        .contentType("application/json")
                        .content("""
                                {"sourceType":"doc","sourceId":"doc-other"}
                                """))
                .andExpect(status().isForbidden());

        // 2. Unauthorized voice recording -> 403
        VoiceRecordingEntity otherRec = new VoiceRecordingEntity();
        otherRec.setId("vr-other");
        otherRec.setOwnerMemberId("m2");
        otherRec.setTitle("他人录音");
        otherRec.setTranscriptText("他人转写");
        when(voiceRecordingMapper.selectById("vr-other")).thenReturn(otherRec);

        mvc.perform(post("/api/weread/import-file")
                        .contentType("application/json")
                        .content("""
                                {"sourceType":"voice_recording","sourceId":"vr-other"}
                                """))
                .andExpect(status().isForbidden());

        // 3. Own note -> flat /file/import payload with skill_version=1.0.7, status=1 succeeds
        DocEntity myNote = new DocEntity();
        myNote.setId("note-1");
        myNote.setKbId(KnowledgeService.NOTES_KB_ID);
        myNote.setAuthorId("m1");
        myNote.setTitle("产品思考小记");
        myNote.setContentMarkdown("这是一篇值得在手机微信读书里细读的小记。");
        when(docMapper.selectById("note-1")).thenReturn(myNote);

        importStatus.set(1);
        mvc.perform(post("/api/weread/import-file")
                        .contentType("application/json")
                        .content("""
                                {"sourceType":"note","sourceId":"note-1"}
                                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.ok").value(true))
                .andExpect(jsonPath("$.data.title").value("产品思考小记"));

        RecordedRequest importReq = recordedRequests.get(recordedRequests.size() - 1);
        assertThat(importReq.body().path("api_name").asText()).isEqualTo("/file/import");
        assertThat(importReq.body().path("fileName").asText()).isEqualTo("产品思考小记.md");
        assertThat(importReq.body().path("format").asText()).isEqualTo("markdown");
        assertThat(importReq.body().path("content").asText()).contains("这是一篇值得在手机微信读书里细读的小记。");
        assertThat(importReq.body().path("skill_version").asText()).isEqualTo("1.0.7");
        assertThat(importReq.body().has("params")).isFalse();

        // 4. Gateway status=2 -> rejected
        importStatus.set(2);
        mvc.perform(post("/api/weread/import-file")
                        .contentType("application/json")
                        .content("""
                                {"sourceType":"note","sourceId":"note-1"}
                                """))
                .andExpect(status().isBadRequest());
    }

    @Test
    void normalizesHttpCoversAndReaderLinksWithoutDroppingWereadScheme() throws Exception {
        when(currentMember.id(any())).thenReturn("m1");
        mvc.perform(put("/api/weread/binding")
                        .contentType("application/json")
                        .content("{\"apiKey\":\"wrk-normalize-key-1234\"}"))
                .andExpect(status().isOk());

        mvc.perform(get("/api/weread/overview"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.books[1].cover").value("https://img/1.jpg"))
                .andExpect(jsonPath("$.data.books[1].readerLink").value("https://weread.qq.com/web/reader/nav"))
                .andExpect(jsonPath("$.data.books[1].deepLink").value("weread://book/b-public-1"))
                .andExpect(jsonPath("$.data.books[2].cover").value("https://cdn.weread.qq.com/2.jpg"));

        assertThat(WeReadService.normalizeCoverUrl("http://cdn.weread.qq.com/a.jpg")).isEqualTo("https://cdn.weread.qq.com/a.jpg");
        assertThat(WeReadService.normalizeCoverUrl("//cdn.weread.qq.com/a.jpg")).isEqualTo("https://cdn.weread.qq.com/a.jpg");
        assertThat(WeReadService.normalizeCoverUrl("javascript:alert(1)")).isEmpty();
        assertThat(WeReadService.normalizeReaderUrl("weread://book/123")).isEqualTo("weread://book/123");
        assertThat(WeReadService.normalizeReaderUrl("http://weread.qq.com/web/reader/123")).isEqualTo("https://weread.qq.com/web/reader/123");
        assertThat(WeReadService.normalizeReaderUrl("javascript:alert(1)")).isEmpty();
    }
}
