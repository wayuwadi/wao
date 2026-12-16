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
        new ResourceDatabasePopulator(new ClassPathResource("db/migration/V239__personal_agenda.sql")).execute(ds);
        db = new JdbcTemplate(ds);
        service = new AgendaService(db, new ObjectMapper().findAndRegisterModules(), new HolidayService(), notifications);
        feeds = new AgendaFeedService(db, new VaultCryptoService(Base64.getEncoder().encodeToString(new byte[32])), reader);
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
        for (Provider provider : Provider.values()) {
            assertThatThrownBy(() -> provider.checkedUri("https://outlook.office.com.other.example/feed")).isInstanceOf(BadRequestException.class);
            var snapshot = feeds.save("a",provider,new AgendaFeedService.Input(null,ICS),day,day);
            assertThat(snapshot.events()).hasSize(1);
            assertThat(feeds.read("b",provider,day,day)).isNull();
            assertThat(feeds.read("a",provider,day,day).events()).isEqualTo(snapshot.events());
            assertThatThrownBy(() -> feeds.remove("a",provider,"invalid")).isInstanceOf(ConflictException.class);
            feeds.remove("a",provider,snapshot.revision());
            assertThat(feeds.read("a",provider,day,day)).isNull();
        }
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
