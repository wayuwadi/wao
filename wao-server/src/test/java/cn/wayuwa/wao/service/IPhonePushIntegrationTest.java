package cn.wayuwa.wao.service;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.controller.IPhonePushController;
import cn.wayuwa.wao.mapper.IPhonePushMapper;
import cn.wayuwa.wao.service.IPhonePushService.*;
import java.util.List;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.mock.mockito.MockBean;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.transaction.support.TransactionTemplate;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

@SpringBootTest(properties = "spring.datasource.url=jdbc:h2:mem:iphonePush;DB_CLOSE_DELAY=-1;MODE=MySQL")
class IPhonePushIntegrationTest {
    @Autowired JdbcTemplate sql;
    @Autowired IPhonePushMapper db;
    @Autowired IPhonePushService service;
    @Autowired ApplicationEventPublisher events;
    @Autowired TransactionTemplate tx;
    @MockBean ApplePushClient apple;
    private static final String TOKEN = "ab".repeat(32);
    private static final String BINDING = "1".repeat(32);
    private static final Registration INPUT = new Registration(TOKEN, BINDING, "test.app");
    private static final Message MESSAGE = new Message("r", 2);

    @BeforeEach void setup() throws Exception {
        sql.execute("DROP TABLE IF EXISTS im_iphone_push, im_message, im_participant, im_room, account");
        sql.execute("DELETE FROM SPRING_SESSION");
        sql.execute("CREATE TABLE account(id VARCHAR, member_id VARCHAR, status VARCHAR)");
        sql.execute("CREATE TABLE im_room(id VARCHAR PRIMARY KEY, dissolved BOOLEAN NOT NULL DEFAULT FALSE, room_kind VARCHAR(16) NOT NULL DEFAULT 'group')");
        sql.execute("CREATE TABLE im_participant(room_id VARCHAR, member_id VARCHAR, muted BOOLEAN, joined_seq BIGINT, read_seq BIGINT)");
        sql.execute("CREATE TABLE im_message(room_id VARCHAR, seq BIGINT, sender_id VARCHAR, recalled BOOLEAN, deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL, thread_root_seq BIGINT NULL)");
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V235__iphone_push.sql"))
                .execute(sql.getDataSource());
        sql.execute("INSERT INTO SPRING_SESSION VALUES ('one','s',0,0,300,9999999999999,'a'),('two','t',0,0,300,9999999999999,'b')");
        sql.execute("INSERT INTO account VALUES ('a','alice','ACTIVE'), ('b','bob','ACTIVE')");
        sql.execute("INSERT INTO im_room VALUES ('r',false,'group')");
        sql.execute("INSERT INTO im_participant VALUES ('r','alice',false,0,0), ('r','bob',false,0,0)");
        sql.execute("INSERT INTO im_message(room_id, seq, sender_id, recalled) VALUES ('r',1,NULL,false),('r',2,'bob',false)");
        when(apple.enabled()).thenReturn(true);
        when(apple.environment()).thenReturn("sandbox");
        when(apple.topic()).thenReturn("test.app");
        when(apple.send(anyString(), anyString(), anyString(), anyLong())).thenReturn(true);
    }

    private List<IPhonePushMapper.Device> recipients() {
        return db.recipients("r", 2, System.currentTimeMillis(), "test.app", "sandbox");
    }

    @Test void sessionBoundAndReplacedOnAccountSwitch() {
        var controller = new IPhonePushController(mock(CurrentMember.class), service);
        assertThatThrownBy(() -> controller.register(new MockHttpServletRequest(), INPUT)).isInstanceOf(UnauthorizedException.class);
        assertThatThrownBy(() -> service.register("s", "b", INPUT)).isInstanceOf(UnauthorizedException.class);
        assertThatThrownBy(() -> service.register("s", "a", new Registration("bad", BINDING, "test.app")))
                .isInstanceOf(BadRequestException.class);
        assertThat(service.register("s", "a", new Registration(TOKEN, BINDING, "different"))).isFalse();
        assertThat(service.register("s", "a", INPUT)).isTrue();
        var original = recipients().get(0);
        assertThat(original.ciphertext()).isNotEqualTo(TOKEN.getBytes());
        assertThat(original.badge()).isEqualTo(2);
        service.register("s", "a", INPUT);
        db.invalidate(original.sessionPk(), original.nonce());
        assertThat(recipients()).hasSize(1);
        service.register("t", "b", INPUT);
        assertThat(recipients()).isEmpty();
        assertThat(sql.queryForObject("SELECT COUNT(*) FROM im_iphone_push", Integer.class)).isOne();
        service.unregister("t", "b");
        assertThat(sql.queryForObject("SELECT COUNT(*) FROM im_iphone_push", Integer.class)).isZero();
        service.register("s", "a", INPUT);
        sql.execute("DELETE FROM SPRING_SESSION");
        assertThat(sql.queryForObject("SELECT COUNT(*) FROM im_iphone_push", Integer.class)).isZero();
    }

    @Test void eligibilityIsRecheckedAtDelivery() throws Exception {
        service.register("s", "a", INPUT);
        service.register("t", "b", new Registration("cd".repeat(32), "2".repeat(32), "test.app"));
        assertThat(recipients()).extracting(IPhonePushMapper.Device::binding).containsExactly(BINDING);
        for (String update : List.of("UPDATE im_participant SET muted=true", "UPDATE im_participant SET joined_seq=2",
                "UPDATE im_participant SET read_seq=2", "UPDATE im_message SET recalled=true", "DELETE FROM im_participant",
                "UPDATE account SET status='DISABLED'", "UPDATE SPRING_SESSION SET EXPIRY_TIME=1")) {
            tx.executeWithoutResult(status -> {
                sql.execute(update);
                assertThat(recipients()).as(update).isEmpty();
                status.setRollbackOnly();
            });
        }
        when(apple.send(TOKEN, BINDING, "r", 2)).thenReturn(false);
        service.deliver(MESSAGE);
        verify(apple).send(TOKEN, BINDING, "r", 2);
        assertThat(recipients()).isEmpty();
    }

    @Test void dispatchOnlyAfterCommit() throws Exception {
        service.register("s", "a", INPUT);
        tx.executeWithoutResult(status -> {
            events.publishEvent(MESSAGE);
            status.setRollbackOnly();
        });
        verify(apple, never()).send(anyString(), anyString(), anyString(), anyLong());
        tx.executeWithoutResult(status -> events.publishEvent(MESSAGE));
        verify(apple, timeout(3000).times(1)).send(TOKEN, BINDING, "r", 2);
    }

    @Test void topicRoomsExcludedFromBadgeAndPushDelivery() throws Exception {
        service.register("s", "a", INPUT);
        sql.execute("INSERT INTO im_room VALUES ('t1',false,'topic')");
        sql.execute("INSERT INTO im_participant VALUES ('t1','alice',false,0,0), ('t1','bob',false,0,1)");
        sql.execute("INSERT INTO im_message(room_id, seq, sender_id, recalled) VALUES ('t1',1,'bob',false)");

        // 正常房间 r 的推送角标保持为 2，不叠加 topic 房间的未读消息
        var normalRecipients = recipients();
        assertThat(normalRecipients).hasSize(1);
        assertThat(normalRecipients.get(0).badge()).isEqualTo(2);

        // 历史 topic 房间自身不产生推送接收者，也不触发 APNs 发送
        assertThat(db.recipients("t1", 1, System.currentTimeMillis(), "test.app", "sandbox")).isEmpty();
        service.deliver(new Message("t1", 1));
        verify(apple, never()).send(anyString(), anyString(), eq("t1"), anyLong());
    }
}
