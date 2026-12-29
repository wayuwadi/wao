package cn.wayuwa.wao.service;

import cn.wayuwa.wao.auth.AuthInterceptor;
import cn.wayuwa.wao.auth.AuthProperties;
import cn.wayuwa.wao.auth.AuthSessionManager;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.DrawingPublicShareController;
import cn.wayuwa.wao.controller.NotePrivacyResponseAdvice;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:drawing_share_http;MODE=MySQL;DB_CLOSE_DELAY=-1")
class DrawingPublicShareHttpTest {
    private static final String MANAGE = "/api/drawings/personal/public-shares";
    private static final String LINKED = "/api/drawings/linked/public-shares";
    private static final String PUBLIC = "/api/share/drawings/current";
    private static final String TOKEN_HEADER = "X-Drawing-Share-Token";
    private static final String SESSION = "X-Test-Session";
    private static final String SCENE = """
            {
              "elements": [
                {"id":"shape","type":"rectangle","link":"https://example.test","customData":{"secret":"private","waoFlow":"private"}},
                {"id":"database","type":"rectangle","customData":{"secret":"private","waoFlow":"database"}},
                {"id":"deleted","type":"rectangle","isDeleted":true},
                {"id":"embed","type":"embeddable","link":"https://example.test"},
                {"id":"picture","type":"image","fileId":"inline"},
                {"id":"remote","type":"image","fileId":"external"}
              ],
              "appState":{"viewBackgroundColor":"#ffffff","selectedElementIds":{"shape":true}},
              "files":{
                "inline":{"dataURL":"data:image/png;base64,AAAA","created":7},
                "external":{"dataURL":"https://example.test/file.png"},
                "unused":{"dataURL":"data:image/png;base64,BBBB"}
              }
            }
            """;

    @Autowired private JdbcTemplate db;
    @Autowired private DrawingPublicShareService service;
    @Autowired private DrawingFileService drawingFileService;
    @Autowired private ObjectMapper json;
    private MockMvc mvc;

    @BeforeEach void setup() {
        db.execute("DROP TABLE IF EXISTS drawing_public_share");
        db.execute("DROP TABLE IF EXISTS drawing_file");
        db.execute("DROP TABLE IF EXISTS doc");
        db.execute("DROP TABLE IF EXISTS kb");
        db.execute("""
                CREATE TABLE kb(id VARCHAR(32) PRIMARY KEY, name VARCHAR(255), icon VARCHAR(255), color VARCHAR(40),
                  project_id VARCHAR(32), auto BOOLEAN, description TEXT, group_id VARCHAR(32), perm VARCHAR(40),
                  owner_id VARCHAR(32), ord INT, notes BOOLEAN, deleted_at TIMESTAMP, deleted_by VARCHAR(32), directory_json TEXT)
                """);
        db.execute("CREATE TABLE doc(id VARCHAR(32) PRIMARY KEY, kb_id VARCHAR(32), title VARCHAR(255), deleted_at TIMESTAMP)");
        db.execute("""
                CREATE TABLE drawing_file (
                  id VARCHAR(32) PRIMARY KEY, owner_member_id VARCHAR(32) NOT NULL,
                  knowledge_doc_id VARCHAR(32), title VARCHAR(128) NOT NULL,
                  engine VARCHAR(16) NOT NULL DEFAULT 'excalidraw', revision INT NOT NULL,
                  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                  updated_at TIMESTAMP NOT NULL, scene_json LONGTEXT NOT NULL, deleted_at TIMESTAMP
                )
                """);
        db.execute("""
                CREATE TABLE drawing_public_share (
                  id CHAR(32) PRIMARY KEY, drawing_id VARCHAR(32) NOT NULL, owner_member_id VARCHAR(32) NOT NULL,
                  token_hash CHAR(64) UNIQUE NOT NULL, created_at TIMESTAMP NOT NULL, expires_at TIMESTAMP,
                  revoked_at TIMESTAMP, token_ciphertext VARBINARY(96), token_nonce BINARY(12),
                  FOREIGN KEY (drawing_id) REFERENCES drawing_file(id) ON DELETE CASCADE
                )
                """);
        db.update("INSERT INTO drawing_file(id,owner_member_id,knowledge_doc_id,title,engine,revision,updated_at,scene_json,deleted_at) VALUES ('personal','owner',NULL,'Old title','excalidraw',1,CURRENT_TIMESTAMP,?,NULL)", SCENE);
        db.update("INSERT INTO drawing_file(id,owner_member_id,knowledge_doc_id,title,engine,revision,updated_at,scene_json,deleted_at) VALUES ('linked','owner','doc','Knowledge','excalidraw',1,CURRENT_TIMESTAMP,?,NULL)", SCENE);
        db.update("INSERT INTO kb(id,owner_id,perm) VALUES ('kb','library-owner','成员可编辑')");
        db.update("INSERT INTO doc(id,kb_id,title) VALUES ('doc','kb','Library title')");
        var sessions = mock(AuthSessionManager.class);
        var member = mock(CurrentMember.class);
        when(sessions.currentAccountId(any())).thenAnswer(call -> ((HttpServletRequest) call.getArgument(0)).getHeader(SESSION));
        when(member.id(any())).thenAnswer(call -> ((HttpServletRequest) call.getArgument(0)).getHeader(SESSION));
        mvc = MockMvcBuilders.standaloneSetup(new DrawingPublicShareController(member, service))
                .setControllerAdvice(new GlobalExceptionHandler(), new NotePrivacyResponseAdvice())
                .addInterceptors(new AuthInterceptor(new AuthProperties(true, true), sessions))
                .build();
    }

    @Test void previewIsBoundedAndSanitizedWhileOriginalStillRequiresALiveLink() throws Exception {
        var token = create("7d").path("token").asText();
        var image = new java.awt.image.BufferedImage(640, 480, java.awt.image.BufferedImage.TYPE_INT_RGB);
        var out = new java.io.ByteArrayOutputStream();
        javax.imageio.ImageIO.write(image, "bmp", out);
        String big = "data:image/bmp;base64," + java.util.Base64.getEncoder().encodeToString(out.toByteArray());
        db.update("UPDATE drawing_file SET scene_json=? WHERE id='personal'", SCENE.replace("data:image/png;base64,AAAA", big));
        var preview = mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token).param("preview", "true"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "private, no-store"))
                .andExpect(jsonPath("$.data.partial").value(true))
                .andExpect(jsonPath("$.data.scene.elements.length()").value(3))
                .andExpect(jsonPath("$.data.scene.elements[0].link").doesNotExist())
                .andExpect(jsonPath("$.data.scene.files.inline").doesNotExist())
                .andReturn().getResponse().getContentAsString();
        assertThat(preview).contains("data:image/").doesNotContain("unused", "private", "example.test").hasSizeLessThan(160000);
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token).param("preview", "true").param("knownRevision", "1"))
                .andExpect(jsonPath("$.data.scene").doesNotExist());
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token))
                .andExpect(jsonPath("$.data.partial").value(false))
                .andExpect(jsonPath("$.data.scene.files.inline.dataURL").value(big));
        db.update("UPDATE drawing_public_share SET revoked_at=CURRENT_TIMESTAMP");
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token).param("preview", "true")).andExpect(status().isNotFound());
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token)).andExpect(status().isNotFound());
    }

    @Test void sameLinkReadsLatestCommittedContentAndSkipsUnchangedScene() throws Exception {
        var created = create("7d");
        var token = created.path("token").asText();
        assertThat(token).matches("ds_[A-Za-z0-9_-]{43}");
        assertThat(db.queryForObject("SELECT token_hash FROM drawing_public_share", String.class))
                .hasSize(64).isNotEqualTo(token);
        assertThat(db.queryForObject("SELECT token_ciphertext FROM drawing_public_share", byte[].class))
                .isNotEqualTo(token.getBytes(java.nio.charset.StandardCharsets.UTF_8));

        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "private, no-store"))
                .andExpect(header().string("Referrer-Policy", "no-referrer"))
                .andExpect(jsonPath("$.data.title").value("Old title"))
                .andExpect(jsonPath("$.data.engine").value("excalidraw"))
                .andExpect(jsonPath("$.data.scene.elements.length()").value(3))
                .andExpect(jsonPath("$.data.scene.elements[0].link").doesNotExist())
                .andExpect(jsonPath("$.data.scene.elements[0].customData").doesNotExist())
                .andExpect(jsonPath("$.data.scene.elements[1].customData.waoFlow").value("database"))
                .andExpect(jsonPath("$.data.scene.elements[1].customData.secret").doesNotExist())
                .andExpect(jsonPath("$.data.scene.files.inline.dataURL").value("data:image/png;base64,AAAA"))
                .andExpect(jsonPath("$.data.scene.files.unused").doesNotExist());
        db.update("UPDATE drawing_file SET title='Renamed' WHERE id='personal'");
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token).param("knownRevision", "1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.title").value("Renamed"))
                .andExpect(jsonPath("$.data.scene").doesNotExist());
        db.update("UPDATE drawing_file SET revision=2,scene_json=? WHERE id='personal'", SCENE.replace("shape", "new"));
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token).param("knownRevision", "1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.revision").value(2))
                .andExpect(jsonPath("$.data.scene.elements[0].id").value("new"));
    }

    @Test void managementIsOwnerOnlyAndExpiryRevocationAndDeletionInvalidateLinks() throws Exception {
        mvc.perform(get(MANAGE)).andExpect(status().isUnauthorized());
        mvc.perform(post(MANAGE).header(SESSION, "other").contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isNotFound());
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, "personal")).andExpect(status().isNotFound());

        var limited = create("1h");
        var permanent = create("permanent");
        var limitedToken = limited.path("token").asText();
        var permanentToken = permanent.path("token").asText();
        assertThat(permanent.path("expiresAt").isNull()).isTrue();
        var limitedId = limited.path("id").asText();
        var permanentId = permanent.path("id").asText();
        mvc.perform(delete(MANAGE + "/" + permanentId).header(SESSION, "other")).andExpect(status().isNotFound());
        db.update("UPDATE drawing_public_share SET expires_at = TIMESTAMP '2000-01-01 00:00:00' WHERE id=?", limitedId);
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, limitedToken).param("knownRevision", "1"))
                .andExpect(status().isNotFound()).andExpect(header().string("Cache-Control", "private, no-store"));
        mvc.perform(get(MANAGE).header(SESSION, "owner")).andExpect(status().isOk())
                .andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].token").value(permanentToken))
                .andExpect(header().string("Cache-Control", "private, no-store"));
        mvc.perform(get(MANAGE).header(SESSION, "other")).andExpect(status().isNotFound());
        mvc.perform(delete(MANAGE + "/" + permanentId).header(SESSION, "owner")).andExpect(status().isOk());
        assertThat(db.queryForObject("SELECT token_ciphertext FROM drawing_public_share WHERE id=?", byte[].class,
                permanentId)).isNull();
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, permanentToken)).andExpect(status().isNotFound());

        var afterRevoke = create("permanent");
        db.update("DELETE FROM drawing_file WHERE id='personal'");
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, afterRevoke.path("token").asText())).andExpect(status().isNotFound());
        assertThat(db.queryForObject("SELECT COUNT(*) FROM drawing_public_share", Integer.class)).isZero();
    }

    @Test void linkedDrawingOwnerCanShareCurrentCanvasWhileKnowledgeAccessRemainsValid() throws Exception {
        for (String other : new String[]{"other", "library-owner"}) {
            mvc.perform(post(LINKED).header(SESSION, other).contentType(MediaType.APPLICATION_JSON).content("{}"))
                    .andExpect(status().isNotFound());
            mvc.perform(get(LINKED).header(SESSION, other)).andExpect(status().isNotFound());
        }

        var link = create(LINKED, "permanent");
        String token = link.path("token").asText();
        mvc.perform(get(LINKED).header(SESSION, "owner")).andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].token").value(token));
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token)).andExpect(status().isOk())
                .andExpect(jsonPath("$.data.title").value("Library title"))
                .andExpect(jsonPath("$.data.scene.elements[0].link").doesNotExist());

        db.update("UPDATE doc SET title='Renamed library drawing' WHERE id='doc'");
        db.update("UPDATE drawing_file SET revision=2, scene_json=? WHERE id='linked'", SCENE.replace("shape", "new"));
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token).param("knownRevision", "1"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.title").value("Renamed library drawing"))
                .andExpect(jsonPath("$.data.scene.elements[0].id").value("new"));

        db.update("UPDATE kb SET perm='仅自己' WHERE id='kb'");
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token)).andExpect(status().isNotFound());
        mvc.perform(get(LINKED).header(SESSION, "owner")).andExpect(status().isNotFound());
        db.update("UPDATE kb SET owner_id='owner', deleted_at=CURRENT_TIMESTAMP WHERE id='kb'");
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token)).andExpect(status().isNotFound());
        db.update("UPDATE kb SET deleted_at=NULL WHERE id='kb'");
        db.update("UPDATE doc SET deleted_at=CURRENT_TIMESTAMP WHERE id='doc'");
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token)).andExpect(status().isNotFound());
        mvc.perform(get(LINKED).header(SESSION, "owner")).andExpect(status().isNotFound());
        db.update("UPDATE doc SET deleted_at=NULL WHERE id='doc'");
        mvc.perform(delete(LINKED + "/" + link.path("id").asText()).header(SESSION, "owner"))
                .andExpect(status().isOk());
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token)).andExpect(status().isNotFound());
    }

    @Test void onlyValidTextDisplayStylesSurviveSharing() throws Exception {
        db.update("UPDATE drawing_file SET scene_json=? WHERE id='personal'", """
                {"elements":[
                  {"type":"text","text":"库存预警","originalText":"库存预警","customData":{"private":"secret","waoTextStyle":{
                    "background":"#243a70","keepTextColor":true,"source":"库存预警","runs":[{"start":0,"end":2,"bold":true,"fontSize":800},
                    {"start":2,"end":4,"color":"#ffffff","italic":true,"fontSize":80,"private":"secret"},
                    {"start":4,"end":200,"color":"url(example)"}]}}},
                  {"type":"text","text":"新标题","originalText":"新标题","customData":{"waoTextStyle":{
                    "background":"#fff0a8","source":"private old text","runs":[{"start":0,"end":3,"color":"#ffffff"}]}}}
                ]}
                """);
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, create("7d").path("token").asText()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.scene.elements[0].customData.private").doesNotExist())
                .andExpect(jsonPath("$.data.scene.elements[0].customData.waoTextStyle.background").value("#243a70"))
                .andExpect(jsonPath("$.data.scene.elements[0].customData.waoTextStyle.keepTextColor").value(true))
                .andExpect(jsonPath("$.data.scene.elements[0].customData.waoTextStyle.runs.length()").value(2))
                .andExpect(jsonPath("$.data.scene.elements[0].customData.waoTextStyle.runs[0].bold").value(true))
                .andExpect(jsonPath("$.data.scene.elements[0].customData.waoTextStyle.runs[0].fontSize").doesNotExist())
                .andExpect(jsonPath("$.data.scene.elements[0].customData.waoTextStyle.runs[1].italic").value(true))
                .andExpect(jsonPath("$.data.scene.elements[0].customData.waoTextStyle.runs[1].fontSize").value(80))
                .andExpect(jsonPath("$.data.scene.elements[0].customData.waoTextStyle.runs[1].private").doesNotExist())
                .andExpect(jsonPath("$.data.scene.elements[1].customData.waoTextStyle.source").doesNotExist())
                .andExpect(jsonPath("$.data.scene.elements[1].customData.waoTextStyle.runs").doesNotExist());
    }

    @Test void embeddedLocalHtmlSurvivesSharingWhileExternalEmbedsAndPrivateDataStayStripped() throws Exception {
        db.update("UPDATE drawing_file SET scene_json=? WHERE id='personal'", """
                {"elements":[
                  {"id":"html-card","type":"embeddable","x":100,"y":120,"width":720,"height":480,
                   "link":"https://wao-html.invalid/page#C01",
                   "customData":{"privateNote":"drop-me","waoHtml":{"name":"维修时序图.html","source":"<section id=\\"C01\\">维修链路</section>","secret":"drop-me"}}},
                  {"id":"legacy-file","type":"embeddable","x":860,"y":120,"width":400,"height":300,
                   "link":"file:///Users/owner/private/flow.html#step2",
                   "customData":{"waoHtml":{"name":"flow.html","source":"<p>step2</p>"}}},
                  {"id":"external-with-html","type":"embeddable","link":"https://evil.test/page",
                   "customData":{"waoHtml":{"name":"x.html","source":"<p>bad</p>"}}},
                  {"id":"empty-html","type":"embeddable","link":"https://wao-html.invalid/page",
                   "customData":{"waoHtml":{"name":"empty.html","source":"   "}}},
                  {"id":"raw-iframe","type":"iframe","customData":{"generationData":{"status":"done","html":"<p>magic</p>"}}}
                ],"appState":{"viewBackgroundColor":"#ffffff"},"files":{}}
                """);
        var created = create("7d");
        String token = created.path("token").asText();

        String body = mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token).param("preview", "true"))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "private, no-store"))
                .andExpect(header().string("Referrer-Policy", "no-referrer"))
                .andExpect(jsonPath("$.data.scene.elements.length()").value(2))
                .andExpect(jsonPath("$.data.scene.elements[0].id").value("html-card"))
                .andExpect(jsonPath("$.data.scene.elements[0].type").value("embeddable"))
                .andExpect(jsonPath("$.data.scene.elements[0].link").value("https://wao-html.invalid/page#C01"))
                .andExpect(jsonPath("$.data.scene.elements[0].customData.waoHtml.name").value("维修时序图.html"))
                .andExpect(jsonPath("$.data.scene.elements[0].customData.waoHtml.source").value("<section id=\"C01\">维修链路</section>"))
                .andExpect(jsonPath("$.data.scene.elements[0].customData.waoHtml.secret").doesNotExist())
                .andExpect(jsonPath("$.data.scene.elements[0].customData.privateNote").doesNotExist())
                .andExpect(jsonPath("$.data.scene.elements[1].id").value("legacy-file"))
                .andExpect(jsonPath("$.data.scene.elements[1].link").value("https://wao-html.invalid/page#step2"))
                .andExpect(jsonPath("$.data.scene.elements[1].customData.waoHtml.name").value("flow.html"))
                .andReturn().getResponse().getContentAsString();
        assertThat(body).doesNotContain("Users/owner/private", "evil.test", "drop-me", "raw-iframe", "magic");

        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, "ds_" + "z".repeat(43))).andExpect(status().isNotFound());
        mvc.perform(delete(MANAGE + "/" + created.path("id").asText()).header(SESSION, "owner")).andExpect(status().isOk());
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token)).andExpect(status().isNotFound());
    }

    @Test void digestOnlyLinksStillOpenAndCanBeRevokedWithoutReturningAnAddress() throws Exception {
        var created = create("permanent");
        var id = created.path("id").asText();
        db.update("UPDATE drawing_public_share SET token_ciphertext=NULL, token_nonce=NULL WHERE id=?", id);
        mvc.perform(get(MANAGE).header(SESSION, "owner")).andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].id").value(id))
                .andExpect(jsonPath("$.data[0].token").doesNotExist());
        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, created.path("token").asText())).andExpect(status().isOk());
        mvc.perform(delete(MANAGE + "/" + id).header(SESSION, "owner")).andExpect(status().isOk());
    }

    @Test void drawioPublicShareStripsXmlAndSkipsDownsamplingWhileCopyRetainsFullSceneAndEngine() throws Exception {
        String drawioXml = "<mxfile host=\"wao\" compressed=\"false\"><diagram id=\"p1\" name=\"架构\"><mxGraphModel><root><mxCell id=\"0\"/><mxCell id=\"1\" parent=\"0\"/><mxCell id=\"n1\" value=\"核心订单服务\" vertex=\"1\" parent=\"1\"/></root></mxGraphModel></diagram></mxfile>";
        String drawioScene = json.writeValueAsString(java.util.Map.of(
                "type", "wao-drawio",
                "version", 1,
                "xml", drawioXml,
                "previewSvg", "<svg xmlns=\"http://www.w3.org/2000/svg\" version=\"1.1\"><rect width=\"100\" height=\"40\"/><text>核心订单服务</text></svg>",
                "previewPng", "data:image/png;base64,iVBORw0KGgo=",
                "stats", java.util.Map.of("nodeCount", 1, "edgeCount", 0, "pageCount", 1),
                "extractedText", java.util.List.of("核心订单服务", "内部备注"),
                "appState", java.util.Map.of("viewBackgroundColor", "#f8fafc", "privateZoom", 1.5),
                "elements", java.util.List.of(),
                "files", java.util.Map.of()
        ));
        db.update("INSERT INTO drawing_file(id,owner_member_id,knowledge_doc_id,title,engine,revision,updated_at,scene_json,deleted_at) VALUES ('drawio1','owner',NULL,'系统拓扑','drawio',2,CURRENT_TIMESTAMP,?,NULL)", drawioScene);

        var created = create("/api/drawings/drawio1/public-shares", "7d");
        String token = created.path("token").asText();

        mvc.perform(get(PUBLIC).header(TOKEN_HEADER, token).param("preview", "true"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.title").value("系统拓扑"))
                .andExpect(jsonPath("$.data.engine").value("drawio"))
                .andExpect(jsonPath("$.data.partial").value(false))
                .andExpect(jsonPath("$.data.scene.type").value("wao-drawio"))
                .andExpect(jsonPath("$.data.scene.version").value(1))
                .andExpect(jsonPath("$.data.scene.xml").value(""))
                .andExpect(jsonPath("$.data.scene.previewSvg").value("<svg xmlns=\"http://www.w3.org/2000/svg\" version=\"1.1\"><rect width=\"100\" height=\"40\"/><text>核心订单服务</text></svg>"))
                .andExpect(jsonPath("$.data.scene.previewPng").value("data:image/png;base64,iVBORw0KGgo="))
                .andExpect(jsonPath("$.data.scene.stats.nodeCount").value(1))
                .andExpect(jsonPath("$.data.scene.stats.edgeCount").value(0))
                .andExpect(jsonPath("$.data.scene.stats.pageCount").value(1))
                .andExpect(jsonPath("$.data.scene.appState.viewBackgroundColor").value("#f8fafc"))
                .andExpect(jsonPath("$.data.scene.appState.privateZoom").doesNotExist())
                .andExpect(jsonPath("$.data.scene.extractedText").doesNotExist())
                .andExpect(jsonPath("$.data.scene.elements").isArray())
                .andExpect(jsonPath("$.data.scene.elements").isEmpty())
                .andExpect(jsonPath("$.data.scene.files").isMap());

        // 复制到自己画板库仍完整保留数据库中的 engine 与 xml 源码
        db.execute("CREATE TABLE IF NOT EXISTS drawing_group_assignment(member_id VARCHAR(32), file_id VARCHAR(32), group_id VARCHAR(32), PRIMARY KEY(member_id,file_id))");
        var copied = drawingFileService.copy("drawio1", "owner");
        assertThat(copied.engine()).isEqualTo("drawio");
        assertThat(copied.sceneJson()).isEqualTo(drawioScene);
        assertThat(json.readTree(copied.sceneJson()).path("xml").asText()).isEqualTo(drawioXml);
    }

    private JsonNode create(String validity) throws Exception {
        return create(MANAGE, validity);
    }

    private JsonNode create(String path, String validity) throws Exception {
        String body = mvc.perform(post(path).header(SESSION, "owner")
                .contentType(MediaType.APPLICATION_JSON).content(json.createObjectNode().put("validity", validity).toString()))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "private, no-store"))
                .andReturn().getResponse().getContentAsString();
        return json.readTree(body).path("data");
    }
}
