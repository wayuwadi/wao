package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.controller.MacController;
import cn.wayuwa.wao.dto.TaskDto;
import com.fasterxml.jackson.databind.ObjectMapper;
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
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V220__mac_sync.sql")).execute(ds);
        jdbc = new JdbcTemplate(ds);
        tx = new TransactionTemplate(new DataSourceTransactionManager(ds));
        sync = new MacSync(null,null,tasks,null,jdbc,new ObjectMapper(),null);
        when(tasks.list("m")).thenReturn(List.of(task));
        when(tasks.create(any(),eq("m"))).thenReturn(task);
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
        assertThat(sync.pull("m","task",Map.of("t1",page.items().get(0).version())).items()).isEmpty();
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
}
