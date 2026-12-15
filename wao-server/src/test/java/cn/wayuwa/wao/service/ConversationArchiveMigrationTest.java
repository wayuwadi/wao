package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;

class ConversationArchiveMigrationTest {
    @ParameterizedTest
    @CsvSource({"wg,正常,双人:wd,正常", "wd,已暂停,双人:wg,已暂停", "other,正常,成员可编辑,已暂停"})
    void preservesOwnerHistoryAndSwitchOnlyWhenTargetIsEligible(String owner, String oldState, String perm, String next) {
        var source = new DriverManagerDataSource("jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", "");
        var jdbc = new JdbcTemplate(source);
        jdbc.execute("CREATE TABLE member(id VARCHAR(32))");
        jdbc.execute("INSERT INTO member VALUES ('wg'),('wd'),('other')");
        jdbc.execute("CREATE TABLE system_setting(cfg_key VARCHAR(64) PRIMARY KEY, cfg_value TEXT, updated_at TIMESTAMP)");
        jdbc.execute("INSERT INTO system_setting VALUES ('feishu.chat-sync.kb-id','original',NULL)");
        jdbc.execute("CREATE TABLE kb(id VARCHAR(32), owner_id VARCHAR(32), perm VARCHAR(32), deleted_at TIMESTAMP, notes INT)");
        jdbc.update("INSERT INTO kb VALUES ('original',?,'成员可编辑',NULL,0),('unrelated','wg','仅自己',NULL,0)", owner);
        jdbc.execute("CREATE TABLE automation_job(id VARCHAR(32) PRIMARY KEY,name TEXT,icon TEXT,schedule_label TEXT,status TEXT,description TEXT,source TEXT,target TEXT,steps_json TEXT,handler TEXT,next_fire_at TIMESTAMP)");
        jdbc.update("INSERT INTO automation_job(id,status,next_fire_at) VALUES('feishu-daily-archive',?,'2026-12-16 00:00:00')", oldState);
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V237__conversation_daily_archive.sql")).execute(source);
        assertThat(jdbc.queryForObject("SELECT owner_id FROM kb WHERE id='original'", String.class)).isEqualTo(owner);
        assertThat(jdbc.queryForObject("SELECT perm FROM kb WHERE id='original'", String.class)).isEqualTo(perm);
        assertThat(jdbc.queryForObject("SELECT perm FROM kb WHERE id='unrelated'", String.class)).isEqualTo("仅自己");
        assertThat(jdbc.queryForObject("SELECT status FROM automation_job WHERE id='feishu-daily-archive'", String.class)).isEqualTo("已暂停");
        assertThat(jdbc.queryForObject("SELECT status FROM automation_job WHERE id='conversation-daily-archive'", String.class)).isEqualTo(next);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM automation_job WHERE next_fire_at IS NOT NULL", Integer.class)).isEqualTo("正常".equals(next) ? 1 : 0);
    }
}
