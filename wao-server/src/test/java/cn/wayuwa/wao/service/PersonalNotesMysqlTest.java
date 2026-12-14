package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.PatchDocRequest;
import javax.sql.DataSource;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.test.web.servlet.MockMvc;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import static org.assertj.core.api.Assertions.*;

/** 仅用于本机全新合成 MySQL 9 测试库，先建立旧版数据，再执行个人小记迁移。 */
@EnabledIfSystemProperty(named="wao.notes.mysql-test", matches="true")
// 使用 MockHttpSession 注入测试身份，保留真实 MVC 登录拦截器和成员解析。
@AutoConfigureMockMvc(addFilters = false)
@SpringBootTest(properties = {
        "spring.datasource.url=jdbc:mysql://127.0.0.1:33786/wao_personal_notes_${random.value}?createDatabaseIfNotExist=true&useSSL=false&allowPublicKeyRetrieval=true&characterEncoding=UTF-8",
        "spring.datasource.driver-class-name=com.mysql.cj.jdbc.Driver",
        "spring.datasource.username=root",
        "wao.auth.protection-enabled=true",
        "spring.flyway.enabled=true",
        "spring.flyway.target=235"
})
class PersonalNotesMysqlTest {
    @Autowired DataSource dataSource;
    @Autowired JdbcTemplate db;
    @Autowired KnowledgeService knowledge;
    @Autowired NoteTagService tags;
    @Autowired NoteAssetPrivacyService assets;

    @Autowired MockMvc http;
    @Autowired ConversationService chats;

    @Test void migrationAndMemberBoundReadsAndWrites() throws Exception {
        db.update("INSERT INTO note_tag(name) VALUES ('无归属')");
        db.update("""
                INSERT INTO doc(id, kb_id, folder_id, author_id, title, tags_json, content_markdown, system_generated)
                VALUES ('note-a','kb-notes','kb-notes-f','wg','甲',JSON_ARRAY('共有','甲标签'),'/api/images/alpha/raw',0),
                       ('note-b','kb-notes','kb-notes-f','wd','乙',JSON_ARRAY('共有','乙标签'),'/api/files/beta/download',1)
                """);
        Flyway.configure().dataSource(dataSource).target("236").load().migrate();
        http.perform(get("/api/docs/catalog").sessionAttr("wao.accountId", "acc-wg"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[?(@.id == 'note-a')]").isNotEmpty())
                .andExpect(jsonPath("$.data[?(@.id == 'note-b')]").isEmpty());
        http.perform(get("/api/docs/note-b").sessionAttr("wao.accountId", "acc-wd"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.title").value("乙"));
        http.perform(patch("/api/docs/note-b").sessionAttr("wao.accountId", "acc-wg")
                .contentType("application/json").content("{\"title\":\"改写\",\"expectedRev\":1}"))
                .andExpect(status().isNotFound());
        http.perform(post("/api/docs/note-b/archive").sessionAttr("wao.accountId", "acc-wg"))
                .andExpect(status().isNotFound());
        // 隔离测试库中的会话副本可阅读，原件继续受限，撤回后附件也不可读。
        db.update("INSERT INTO account_identity(id,account_id,provider,provider_subject) VALUES ('test-wg','acc-wg','test','test-wg')");
        String room = chats.create("wd", new ConversationService.Create(List.of("wg"), "", UUID.randomUUID().toString()));
        byte[] copy = "乙\n\n分享正文".getBytes(StandardCharsets.UTF_8);
        long seq = chats.send("wd", room, new ConversationService.Send(UUID.randomUUID().toString(), "[小记] 乙\n分享正文", null),
                new ConversationService.Upload("wao-note-v1-note-b.txt", "text/plain", copy));
        String url = "/api/conversations/" + room + "/files/" + seq;
        http.perform(get(url).sessionAttr("wao.accountId", "acc-wg")).andExpect(status().isOk()).andExpect(content().bytes(copy));
        http.perform(get(url)).andExpect(status().isUnauthorized());
        http.perform(get("/api/docs/note-b").sessionAttr("wao.accountId", "acc-wg")).andExpect(status().isNotFound());
        chats.change("wd", room, seq, new ConversationService.Change(0, "", true));
        http.perform(get(url).sessionAttr("wao.accountId", "acc-wg")).andExpect(status().isNotFound());
        KnowledgeAccessService.asMember("wg", () -> {
            assertThat(tags.list()).containsExactlyInAnyOrder("共有", "甲标签");
            assertThat(knowledge.listDocCatalog()).filteredOn(d -> "kb-notes".equals(d.kbId()))
                    .extracting(DocDto::id).containsExactly("note-a");
            assertThat(knowledge.getKb("kb-notes").folders()).flatExtracting(f -> f.docs()).containsExactly("note-a");
            assertThat(knowledge.getDocRevision("note-a")).isEqualTo(1);
            assertThatThrownBy(() -> knowledge.getDoc("note-b")).isInstanceOf(NotFoundException.class);
            assertThatThrownBy(() -> knowledge.updateDoc("note-b", new PatchDocRequest("改写", null, null, null, null, 1)))
                    .isInstanceOf(NotFoundException.class);
            assertThat(assets.canRead("images", "alpha")).isTrue();
            assertThat(assets.canRead("files", "beta")).isFalse();
            tags.replace("共有", "新名称");
            assertThat(knowledge.getDoc("note-a").tags()).containsExactly("新名称", "甲标签");
            return null;
        });
        KnowledgeAccessService.asMember("wd", () -> {
            assertThat(tags.list()).containsExactlyInAnyOrder("共有", "乙标签");
            assertThat(knowledge.getDoc("note-b").tags()).containsExactly("共有", "乙标签");
            assertThat(knowledge.getDocRevision("note-b")).isEqualTo(1);
            assertThat(assets.canRead("images", "alpha")).isFalse();
            assertThat(assets.canRead("files", "beta")).isTrue();
            return null;
        });
    }
}
