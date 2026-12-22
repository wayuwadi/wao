package cn.wayuwa.wao.mapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.service.DrawingFileService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:drawinggroups;DB_CLOSE_DELAY=-1;MODE=MySQL")
class DrawingGroupMapperIntegrationTest {
    @Autowired DrawingGroupMapper groups;
    @Autowired DrawingFileService drawings;
    @Autowired JdbcTemplate jdbc;
    @BeforeEach void tables() {
        jdbc.execute("DROP TABLE IF EXISTS drawing_directory_order");
        jdbc.execute("DROP TABLE IF EXISTS drawing_group_assignment");
        jdbc.execute("DROP TABLE IF EXISTS drawing_group");
        jdbc.execute("DROP TABLE IF EXISTS drawing_file");
        jdbc.execute("CREATE TABLE drawing_directory_order(member_id VARCHAR(32) PRIMARY KEY, revision BIGINT NOT NULL, order_json TEXT NOT NULL)");
        jdbc.execute("CREATE TABLE drawing_group(id VARCHAR(32) PRIMARY KEY, member_id VARCHAR(32), name VARCHAR(128), created_at TIMESTAMP)");
        jdbc.execute("CREATE TABLE drawing_group_assignment(member_id VARCHAR(32), file_id VARCHAR(32), group_id VARCHAR(32), PRIMARY KEY(member_id,file_id))");
        jdbc.execute("CREATE TABLE drawing_file(id VARCHAR(32) PRIMARY KEY, owner_member_id VARCHAR(32), title VARCHAR(128), engine VARCHAR(16) NOT NULL DEFAULT 'excalidraw', scene_json TEXT, revision INT, created_at TIMESTAMP, updated_at TIMESTAMP, knowledge_doc_id VARCHAR(32), deleted_at TIMESTAMP)");
    }
    @Test void groupAndAssignmentsAreMemberScopedAndCanMove() {
        groups.create("g1", "m1", "工作"); groups.create("g2", "m2", "私人");
        assertThat(groups.groups("m1")).containsExactly(new DrawingGroupMapper.Group("g1", "工作"));
        assertThat(groups.owned("g2", "m1")).isZero();
        groups.assign("m1", "dr1", "g1");
        assertThat(groups.assignments("m1")).containsExactly(new DrawingGroupMapper.Assignment("dr1", "g1"));
        assertThat(groups.assignments("m2")).isEmpty();
        groups.assign("m1", "dr1", "g1");
        groups.unassign("m1", "dr1");
        assertThat(groups.assignments("m1")).isEmpty();
    }
    @Test void orderUsesMemberScopedCompareAndSwap() {
        groups.ensureDirectoryOrder("m1");
        assertThat(groups.directoryOrder("m1").revision()).isZero();
        assertThat(groups.saveDirectoryOrder("m1", "[\"f:d1\"]", 0)).isEqualTo(1);
        assertThat(groups.saveDirectoryOrder("m1", "[]", 0)).isZero();
        assertThat(groups.directoryOrder("m1").revision()).isEqualTo(1);
        assertThat(groups.directoryOrder("m2")).isNull();
    }
    @Test void deleteGroupPreservesDrawingsMovesToUngroupedAndIsolatesMembers() {
        jdbc.update("INSERT INTO drawing_file VALUES('dr1','m1','画板一','excalidraw','{}',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL,NULL)");
        jdbc.update("INSERT INTO drawing_file VALUES('dr2','m1','画板二','drawio','{}',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL,NULL)");
        jdbc.update("INSERT INTO drawing_file VALUES('dr3','m2','他人画板','excalidraw','{}',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,NULL,NULL)");
        groups.create("g-empty", "m1", "空分组");
        groups.create("g-full", "m1", "项目分组");
        groups.create("g-keep", "m1", "保留分组");
        groups.create("g-other", "m2", "他人分组");
        groups.assign("m1", "dr1", "g-full");
        groups.assign("m1", "dr2", "g-keep");
        groups.assign("m2", "dr3", "g-other");
        groups.ensureDirectoryOrder("m1");
        groups.saveDirectoryOrder("m1", "[\"g:g-empty\",\"g:g-full\",\"g:g-keep\",\"f:dr1\",\"f:dr2\"]", 0);

        // 1. 删除空分组
        drawings.deleteGroup("g-empty", "m1");
        assertThat(groups.groups("m1")).extracting(DrawingGroupMapper.Group::id).containsExactly("g-full", "g-keep");
        assertThat(groups.directoryOrder("m1").orderJson()).isEqualTo("[\"g:g-full\",\"g:g-keep\",\"f:dr1\",\"f:dr2\"]");
        assertThat(groups.directoryOrder("m1").revision()).isEqualTo(1L);

        // 2. 删除含画板分组：画板保留并移至未分组，其他分组与排序保留
        drawings.deleteGroup("g-full", "m1");
        assertThat(groups.groups("m1")).extracting(DrawingGroupMapper.Group::id).containsExactly("g-keep");
        assertThat(groups.assignments("m1")).containsExactly(new DrawingGroupMapper.Assignment("dr2", "g-keep"));
        assertThat(groups.groupOf("m1", "dr1")).isNull();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM drawing_file WHERE id IN ('dr1','dr2','dr3')", Integer.class)).isEqualTo(3);
        assertThat(groups.directoryOrder("m1").orderJson()).isEqualTo("[\"g:g-keep\",\"f:dr1\",\"f:dr2\"]");

        // 3. 跨成员无权删除他人分组，且不破坏他人数据
        assertThatThrownBy(() -> drawings.deleteGroup("g-other", "m1")).isInstanceOf(NotFoundException.class);
        assertThat(groups.groups("m2")).extracting(DrawingGroupMapper.Group::id).containsExactly("g-other");
        assertThat(groups.assignments("m2")).containsExactly(new DrawingGroupMapper.Assignment("dr3", "g-other"));

        // 4. 删除不存在分组与系统/虚拟分组拦截
        assertThatThrownBy(() -> drawings.deleteGroup("g-missing", "m1")).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> drawings.deleteGroup("__all__", "m1")).isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> drawings.deleteGroup("__ungrouped__", "m1")).isInstanceOf(BadRequestException.class);
    }

}
