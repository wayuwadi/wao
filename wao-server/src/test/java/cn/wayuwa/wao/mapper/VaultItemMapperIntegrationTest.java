package cn.wayuwa.wao.mapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.VaultGroupEntity;
import cn.wayuwa.wao.domain.VaultItemEntity;
import cn.wayuwa.wao.dto.CreateVaultItemRequest;
import cn.wayuwa.wao.dto.PatchVaultItemRequest;
import cn.wayuwa.wao.dto.VaultItemDto;
import cn.wayuwa.wao.service.VaultService;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;

/**
 * 真实 H2（MySQL 模式）下验证 V9 → V23 → V45 → V215 → V264 迁移与长网址写入、读出及超限 400 校验。
 */
@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:vaultitemsite;DB_CLOSE_DELAY=-1;MODE=MySQL")
@AutoConfigureMockMvc
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class VaultItemMapperIntegrationTest {

    private static final String OWNER = "wg";
    private static final String GROUP_ID = "vg-site-test";

    @Autowired private JdbcTemplate jdbc;
    @Autowired private VaultGroupMapper groupMapper;
    @Autowired private VaultItemMapper itemMapper;
    @Autowired private VaultService vaultService;
    @Autowired private MockMvc mockMvc;
    @Autowired private ObjectMapper objectMapper;

    @BeforeAll
    void applyVaultMigrations() throws Exception {
        executeMigration("V9__vault_schema.sql");
        executeMigration("V23__vault_group_owner.sql");
        // V45 的历史数据回填使用了 MySQL 专有 UPDATE ... JOIN 语法；H2 下仅补齐其新增列，再执行真实 V215 与 V264。
        jdbc.execute("ALTER TABLE vault_group ADD COLUMN is_default TINYINT(1) NOT NULL DEFAULT 0");
        executeMigration("V215__vault_credential_capacity.sql");
        executeMigration("V264__vault_item_widen_site.sql");

        VaultGroupEntity group = new VaultGroupEntity();
        group.setId(GROUP_ID);
        group.setName("测试分组");
        group.setOwnerMemberId(OWNER);
        group.setIsDefault(true);
        group.setOrd(0);
        groupMapper.insert(group);
    }

    private void executeMigration(String fileName) throws Exception {
        Path migration = Path.of("src/main/resources/db/migration", fileName);
        if (!Files.exists(migration)) {
            migration = Path.of("wao-server/src/main/resources/db/migration", fileName);
        }
        String sql = Files.readString(migration);
        for (String statement : sql.split(";")) {
            String trimmed = statement.replaceAll("(?m)^--.*$", "").trim();
            if (!trimmed.isEmpty()) {
                jdbc.execute(trimmed);
            }
        }
    }

    @Test
    void supportsShortAndLongQueryStringUrlsAfterV264Migration() {
        String shortUrl = "https://github.com/wayuwadi/wao";
        String url320 = "https://sso.example.com/login?redirect=" + "a".repeat(281);
        String url550 = "https://console.example.com/auth/callback?code=" + "b".repeat(503);
        String url1024 = "https://idp.example.com/oauth2/authorize?client_id=wao&state=" + "c".repeat(963);
        String url2048 = "https://idp.example.com/oauth2/authorize?token=" + "d".repeat(2001);

        assertThat(url320.length()).isEqualTo(320);
        assertThat(url550.length()).isEqualTo(550);
        assertThat(url1024.length()).isEqualTo(1024);
        assertThat(url2048.length()).isEqualTo(VaultService.MAX_SITE_LENGTH);

        for (String site : new String[]{shortUrl, url320, url550, url1024, url2048}) {
            VaultItemDto created = vaultService.createItem(
                    new CreateVaultItemRequest(GROUP_ID, "条目-" + site.length(), null, "alice", "  " + site + "  ", "", null),
                    OWNER);
            VaultItemEntity stored = itemMapper.selectById(created.id());
            assertThat(stored).isNotNull();
            assertThat(stored.getSite()).isEqualTo(site);
        }
    }

    @Test
    void patchItemSupportsLongUrlAndRejectsOverLimitWith400() throws Exception {
        VaultItemDto created = vaultService.createItem(
                new CreateVaultItemRequest(GROUP_ID, "待更新条目", null, "alice", "https://short.example", "", null),
                OWNER);

        String longUpdatedSite = "https://portal.example.com/sso?ticket=" + "e".repeat(1200);
        VaultItemDto updated = vaultService.updateItem(created.id(),
                new PatchVaultItemRequest(null, null, null, " " + longUpdatedSite + " ", null, null, null),
                OWNER);
        assertThat(updated.site()).isEqualTo(longUpdatedSite);
        assertThat(itemMapper.selectById(created.id()).getSite()).isEqualTo(longUpdatedSite);

        String overLimitSite = "https://portal.example.com/sso?ticket=" + "f".repeat(VaultService.MAX_SITE_LENGTH);
        assertThatThrownBy(() -> vaultService.createItem(
                new CreateVaultItemRequest(GROUP_ID, "超长条目", null, "alice", overLimitSite, "", null),
                OWNER))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("2048");

        mockMvc.perform(post("/api/vault/items")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                new CreateVaultItemRequest(GROUP_ID, "超长条目", null, "alice", overLimitSite, "", null))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(40000))
                .andExpect(jsonPath("$.message").value("网址长度不能超过 2048 个字符"));

        mockMvc.perform(patch("/api/vault/items/{id}", created.id())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(
                                new PatchVaultItemRequest(null, null, null, overLimitSite, null, null, null))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(40000))
                .andExpect(jsonPath("$.message").value("网址长度不能超过 2048 个字符"));
    }
}
