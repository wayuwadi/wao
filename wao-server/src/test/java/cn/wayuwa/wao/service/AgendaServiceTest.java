package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.service.AgendaService.*;
import cn.wayuwa.wao.service.AgendaFeedService.Provider;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.*;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class AgendaServiceTest {
    final LocalDate day = LocalDate.parse("2026-12-16");
    final String id = "event1234";
    final InternalNotificationService notifications = mock(InternalNotificationService.class);
    final AgendaCalendarReader reader = new AgendaCalendarReader();
    AgendaService service;
    AgendaFeedService feeds;
    JdbcTemplate db;

    @BeforeEach void init() {
        var ds = new DriverManagerDataSource("jdbc:h2:mem:agenda-"+UUID.randomUUID()+";MODE=MySQL;DB_CLOSE_DELAY=-1","sa","");
        new ResourceDatabasePopulator(
                new ClassPathResource("db/migration/V239__personal_agenda.sql"),
                new ClassPathResource("db/migration/V246__multi_source_agenda_feeds.sql")
        ).execute(ds);
        db = new JdbcTemplate(ds);
        var mapper = new ObjectMapper().findAndRegisterModules();
        service = new AgendaService(db, mapper, new HolidayService(), notifications);
        feeds = new AgendaFeedService(db, new VaultCryptoService(Base64.getEncoder().encodeToString(new byte[32])), reader, mapper);
    }

    Change save(long revision, int offset, int hour, boolean future) {
        LocalDateTime start = day.plusDays(offset).atTime(hour, 15);
        return new Change(UUID.randomUUID().toString(), revision, Action.SAVE, 0, day.plusDays(offset), future,
            new Entry("读书", start, start.plusMinutes(60), false, "", "", Frequency.WEEKLY, null, 15));
    }

    @Test void privateIdempotentAndVersioned() {
        Change c = save(0,0,9,false);
        assertThat(service.change("a",id,c)).isEqualTo(service.change("a",id,c));
        assertThat(service.list("b",day,day)).isEmpty();
        assertThatThrownBy(() -> service.list(null,day,day)).isInstanceOf(UnauthorizedException.class);
        assertThatThrownBy(() -> service.change("b",id,save(1,0,10,false))).isInstanceOf(ConflictException.class);
        service.change("a",id,save(1,7,10,false));
        assertThatThrownBy(() -> service.change("a",id,save(1,7,11,false))).isInstanceOf(ConflictException.class);
        service.change("a",id,save(2,14,11,true));
        assertThat(service.list("a",day,day.plusDays(21))).extracting(i -> i.entry().start().getHour())
                .containsExactly(9,10,11,11);
        service.change("a",id,new Change("delete123",3,Action.DELETE,1,day.plusDays(14),true,null));
        assertThat(service.list("a",day,day.plusDays(21))).hasSize(2);
        service.change("a",id,new Change("restore123",4,Action.UNDO,0,null,false,null));
        assertThat(service.list("a",day,day.plusDays(21))).hasSize(4);
    }

    @Test void overnightReminderAndCancellation() {
        service.change("a",id,save(0,0,23,false));
        assertThat(service.list("a",day.plusDays(1),day.plusDays(1))).hasSize(1);
        Key key = service.reminderKeys().get(0);
        service.deliver(key, day.atTime(23,0));
        service.deliver(key, day.atTime(23,1));
        service.change("a",id,new Change("removeOnce",1,Action.DELETE,0,day.plusDays(7),false,null));
        service.deliver(key, day.plusDays(7).atTime(23,0));
        verify(notifications,times(1)).publishToMember(eq("a"),any());
    }

    static final String ICS = """
            BEGIN:VCALENDAR
            VERSION:2.0
            BEGIN:VEVENT
            UID:stable@example.org
            SUMMARY:测试会议
            DTSTART:20261216T010000Z
            DTEND:20261216T020000Z
            RRULE:FREQ=DAILY;COUNT=4
            EXDATE:20261219T010000Z
            END:VEVENT
            BEGIN:VEVENT
            UID:stable@example.org
            RECURRENCE-ID:20261217T010000Z
            DTSTART:20261217T030000Z
            DTEND:20261217T040000Z
            SUMMARY:改期
            END:VEVENT
            BEGIN:VEVENT
            UID:stable@example.org
            RECURRENCE-ID:20261218T010000Z
            STATUS:CANCELLED
            END:VEVENT
            END:VCALENDAR
            """;

    @Test void calendarSnapshot() {
        assertThat(reader.read(ICS,day,day.plusDays(4))).extracting(m->m.start())
                .containsExactlyInAnyOrder(day.atTime(9,0),day.plusDays(1).atTime(11,0));
        assertThat(reader.read(ICS,day.plusDays(2),day.plusDays(4))).isEmpty();
    }

    @Test void providerBoundariesAndDisconnect() {
        for (Provider provider : List.of(Provider.WECOM, Provider.FEISHU, Provider.MICROSOFT)) {
            assertThatThrownBy(() -> provider.checkedUri("https://outlook.office.com.other.example/feed")).isInstanceOf(BadRequestException.class);
            var snapshot = feeds.save("a",provider,new AgendaFeedService.Input(null,ICS),day,day);
            assertThat(snapshot.events()).hasSize(1);
            assertThat(feeds.read("b",provider,day,day)).isNull();
            assertThat(feeds.read("a",provider,day,day).events()).isEqualTo(snapshot.events());
            assertThatThrownBy(() -> feeds.remove("a",provider,"invalid")).isInstanceOf(ConflictException.class);
            feeds.remove("a",provider,snapshot.revision());
            assertThat(feeds.read("a",provider,day,day)).isNull();
        }
        assertThatThrownBy(() -> Provider.MAC_EVENTKIT.checkedUri("https://example.com/a.ics"))
                .isInstanceOf(BadRequestException.class);
    }

    @Test void migrationBackfillsLegacyFeedRowsSmoothly() {
        var ds = new DriverManagerDataSource("jdbc:h2:mem:agenda-mig-"+UUID.randomUUID()+";MODE=MySQL;DB_CLOSE_DELAY=-1","sa","");
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V239__personal_agenda.sql")).execute(ds);
        var migDb = new JdbcTemplate(ds);
        var crypto = new VaultCryptoService(Base64.getEncoder().encodeToString(new byte[32]));
        var enc = crypto.encrypt(ICS);
        migDb.update("INSERT INTO agenda_feed(member_id,provider,revision,ciphertext,nonce) VALUES(?,?,?,?,?)",
                "m1", "FEISHU", "rev-legacy", enc.ciphertext(), enc.nonce());

        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V246__multi_source_agenda_feeds.sql")).execute(ds);
        var migFeeds = new AgendaFeedService(migDb, crypto, reader, new ObjectMapper().findAndRegisterModules());
        var list = migFeeds.listFeeds("m1", day, day);
        assertThat(list).hasSize(1);
        assertThat(list.get(0).id()).isEqualTo("legacy-feishu-m1");
        assertThat(list.get(0).name()).isEqualTo("飞书");
        assertThat(list.get(0).events()).hasSize(1);
        assertThat(migFeeds.read("m1", Provider.FEISHU, day, day).revision()).isEqualTo("rev-legacy");
    }

    @Test void multiSourceCrudAndEventKitEncryptedMinimalSnapshot() throws Exception {
        // 允许同一平台添加多个来源（如 3 个 Teams 邮箱 + 1 个飞书）
        var ms1 = feeds.createFeed("a", new AgendaFeedService.CreateFeedRequest(
                Provider.MICROSOFT, null, "Teams - 邮箱 A", "#6957E6", ICS, null, "", true, 1, false), day, day);
        var ms2 = feeds.createFeed("a", new AgendaFeedService.CreateFeedRequest(
                Provider.MICROSOFT, null, "Teams - 邮箱 B", "#D9634C", ICS, null, "", true, 2, false), day, day);
        assertThat(ms1.id()).isNotEqualTo(ms2.id());

        // EventKit 来源创建 + 幂等去重
        var ek1 = feeds.createFeed("a", new AgendaFeedService.CreateFeedRequest(
                Provider.MAC_EVENTKIT, AgendaFeedService.SourceType.MAC_EVENTKIT,
                "公司邮箱 C", "#0E8A78", null, "ek-cal-c", "Exchange", true, 3, false), day, day);
        var ek1Again = feeds.createFeed("a", new AgendaFeedService.CreateFeedRequest(
                Provider.MAC_EVENTKIT, AgendaFeedService.SourceType.MAC_EVENTKIT,
                "公司邮箱 C（更新）", "#2C8A5B", null, "ek-cal-c", "Exchange", true, 3, false), day, day);
        assertThat(ek1Again.id()).isEqualTo(ek1.id());
        assertThat(ek1Again.name()).isEqualTo("公司邮箱 C（更新）");

        // 模拟客户端携带多余隐私字段（notes/attendees），验证 Jackson 反序列化自动剥离
        var mapper = new ObjectMapper().findAndRegisterModules();
        String rawPayload = """
                {
                  "events": [
                    {
                      "uid": "ek-evt-1",
                      "title": "高管机密评审",
                      "start": "2026-12-16T10:00",
                      "end": "2026-12-16T11:00",
                      "allDay": false,
                      "location": "A栋301",
                      "url": "https://teams.microsoft.com/l/meetup-join/demo",
                      "busy": "BUSY",
                      "notes": "绝密议程不应存库",
                      "attendees": ["boss@corp.example"]
                    },
                    {
                      "uid": "ek-evt-out",
                      "title": "下月会议",
                      "start": "2027-01-20T10:00",
                      "end": "2027-01-20T11:00",
                      "allDay": false,
                      "location": "",
                      "url": "javascript:alert(1)",
                      "busy": "BUSY"
                    }
                  ]
                }
                """;
        var uploadReq = mapper.readValue(rawPayload, AgendaFeedService.SnapshotUploadRequest.class);
        var uploaded = feeds.saveSnapshot("a", ek1.id(), uploadReq, day, day.plusDays(1));
        assertThat(uploaded.events()).hasSize(1);
        assertThat(uploaded.events().get(0).title()).isEqualTo("高管机密评审");
        assertThat(uploaded.events().get(0).url()).isEqualTo("https://teams.microsoft.com/l/meetup-join/demo");

        // 验证数据库 ciphertext 中无明文标题或敏感字段
        byte[] rawCipher = db.queryForObject("SELECT ciphertext FROM agenda_feed WHERE id=?", byte[].class, ek1.id());
        String rawCipherStr = new String(rawCipher, java.nio.charset.StandardCharsets.UTF_8);
        assertThat(rawCipherStr).doesNotContain("高管机密评审", "绝密议程", "boss@corp.example", "A栋301");

        // 开启 hideTitle 隐私模式后仅显示忙闲、隐藏标题/地点/链接
        var hidden = feeds.updateFeed("a", ek1.id(), new AgendaFeedService.UpdateFeedRequest(
                uploaded.revision(), null, null, null, null, null, null, null, null, true), day, day.plusDays(1));
        assertThat(hidden.hideTitle()).isTrue();
        assertThat(hidden.events()).hasSize(1);
        assertThat(hidden.events().get(0).title()).isEqualTo("忙碌");
        assertThat(hidden.events().get(0).location()).isEmpty();
        assertThat(hidden.events().get(0).url()).isNull();

        // 禁用来源时返回空日程但保留元数据
        var disabled = feeds.updateFeed("a", ek1.id(), new AgendaFeedService.UpdateFeedRequest(
                null, null, null, null, null, null, null, false, null, null), day, day.plusDays(1));
        assertThat(disabled.enabled()).isFalse();
        assertThat(disabled.events()).isEmpty();

        // 成员隔离与物理删除
        assertThat(feeds.listFeeds("b", day, day)).isEmpty();
        assertThat(feeds.listFeeds("a", day, day)).hasSize(3);
        feeds.deleteFeed("a", ek1.id(), null);
        assertThat(feeds.listFeeds("a", day, day)).hasSize(2);
    }

    @Test void workdayBoundaries() {
        LocalDate friday = day.plusDays(2);
        LocalDate monday = day.plusDays(5);
        Entry entry = new Entry("阅读", friday.atTime(10,0), friday.atTime(11,0), false, "", "",
                Frequency.WORKDAY, monday, null);
        service.change("a", id, new Change("workweek",0,Action.SAVE,0,friday,false,entry));
        assertThat(service.list("a",day,monday.plusDays(1))).extracting(Instance::occurrence)
                .containsExactly(friday, monday);
        Entry weekend = new Entry("无效", friday.plusDays(1).atTime(10,0), friday.plusDays(1).atTime(11,0),
                false, "", "", Frequency.WORKDAY, friday.plusDays(2), null);
        assertThatThrownBy(() -> service.change("a",id,new Change("weekend1",1,Action.SAVE,0,friday,true,weekend)))
                .isInstanceOf(BadRequestException.class);
    }

    @Test void zoneAndAllDay() {
        String feed = """
                BEGIN:VCALENDAR
                VERSION:2.0
                BEGIN:VEVENT
                UID:ny
                DTSTART;TZID=America/New_York:20261216T080000
                DURATION:PT1H
                END:VEVENT
                BEGIN:VEVENT
                UID:floating
                DTSTART:20261216T083000
                DURATION:PT1H
                TRANSP:TRANSPARENT
                END:VEVENT
                BEGIN:VEVENT
                UID:allday
                DTSTART;VALUE=DATE:20261216
                END:VEVENT
                END:VCALENDAR
                """;
        var events = reader.read(feed,day,day);
        assertThat(events).extracting(m -> m.start()).containsExactly(day.atTime(21,0),day.atTime(8,30),day.atStartOfDay());
        assertThat(events).extracting(m -> m.busy()).containsExactly("BUSY","FREE","UNKNOWN");
        assertThat(events.get(2).end()).isEqualTo(day.plusDays(1).atStartOfDay());
    }
}
