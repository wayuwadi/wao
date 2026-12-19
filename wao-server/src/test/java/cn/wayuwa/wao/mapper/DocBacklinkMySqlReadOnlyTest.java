package cn.wayuwa.wao.mapper;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.DriverManager;
import java.util.ArrayList;
import org.apache.ibatis.annotations.Select;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

/** 显式启用后复用现有 MySQL，仅执行 CTE SELECT；不创建表、不插入业务记录、不运行迁移。 */
@EnabledIfEnvironmentVariable(named = "WAO_PERFORMANCE_MYSQL_READ_ONLY", matches = "true")
class DocBacklinkMySqlReadOnlyTest {
    @Test
    void backlinkQueryMatchesWholeLinkObjectsAndPreservesLifecycleRules() throws Exception {
        String sql = String.join("\n", DocMapper.class.getMethod("selectBacklinkSources", String.class)
                .getAnnotation(Select.class).value()).replace("#{id}", "?");
        String fixture = """
                WITH doc AS (
                  SELECT 'valid' id, 'kb1' kb_id, 'wg' author_id, '来源' title, '[]' blocks_json, '' content_markdown,
                    NULL deleted_at, NULL archived_at
                  UNION ALL SELECT 'target', 'kb1', 'wg', '自己', '[]', '', NULL, NULL
                  UNION ALL SELECT 'wrong-type', 'kb1', 'wg', '其它类型', '[]', '', NULL, NULL
                  UNION ALL SELECT 'deleted', 'kb1', 'wg', '已删除', '[]', '', CURRENT_TIMESTAMP, NULL
                  UNION ALL SELECT 'archived', 'kb1', 'wg', '已归档', '[]', '', NULL, CURRENT_TIMESTAMP
                ),
                doc_link AS (
                  SELECT 'valid' source_doc_id, 'target' target_doc_id
                  UNION ALL SELECT 'target', 'target'
                  UNION ALL SELECT 'deleted', 'target'
                  UNION ALL SELECT 'archived', 'target'
                )
                """;
        String url = "jdbc:mysql://" + System.getenv("MYSQL_HOST") + ":"
                + System.getenv().getOrDefault("MYSQL_PORT", "3306") + "/" + System.getenv("DB_NAME")
                + "?useUnicode=true&characterEncoding=utf8&serverTimezone=Asia/Shanghai&allowPublicKeyRetrieval=true";
        try (var connection = DriverManager.getConnection(url, System.getenv("DB_USER"), System.getenv("DB_PASS"))) {
            connection.setReadOnly(true);
            try (var query = connection.prepareStatement(fixture + sql)) {
                query.setString(1, "target"); query.setString(2, "target");
                var ids = new ArrayList<String>();
                try (var rows = query.executeQuery()) { while (rows.next()) ids.add(rows.getString("id")); }
                assertThat(ids).containsExactlyInAnyOrder("valid", "archived");
            }
        }
    }
}
