package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.domain.AttendanceConnectorEntity;
import cn.wayuwa.wao.domain.AttendanceDayEntity;
import cn.wayuwa.wao.dto.AttendanceConfigRequest;
import cn.wayuwa.wao.dto.AttendanceDayRequest;
import cn.wayuwa.wao.dto.AttendanceDto;
import cn.wayuwa.wao.mapper.AttendanceConnectorMapper;
import cn.wayuwa.wao.mapper.AttendanceDayMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class AttendanceServiceTest {
    @BeforeAll static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, AttendanceConnectorEntity.class);
    }
    private AttendanceConnectorMapper connectors; private AttendanceDayMapper days; private VaultService vault;
    private VaultCryptoService crypto; private MokaAttendanceClient moka;
    private WorkdayRhythmDashboardService rhythm; private AttendanceService service;

    @BeforeEach void setUp() {
        connectors=mock(AttendanceConnectorMapper.class); days=mock(AttendanceDayMapper.class); vault=mock(VaultService.class);
        crypto=mock(VaultCryptoService.class); moka=mock(MokaAttendanceClient.class); rhythm=mock(WorkdayRhythmDashboardService.class);
        when(days.findRange(any(),any(),any())).thenReturn(List.of());
        when(rhythm.workdayInfo(any(),any())).thenReturn(new WorkdayRhythmDashboardService.WorkdayInfo(true,"大周 · 周日上班"));
        service=new AttendanceService(connectors,days,vault,crypto,moka,rhythm,new ObjectMapper());
    }

    @Test void calculatesElevenHoursForNineToNineAndExcludesLeaveFromAverage() {
        LocalDate first=LocalDate.of(2026,9,1), second=first.plusDays(1);
        AttendanceDayEntity worked=day(first,"2026-09-01T09:00:00","2026-09-01T21:00:00","WORKDAY");
        AttendanceDayEntity leave=day(second,null,null,"LEAVE");
        when(days.findRange("wg",first,second)).thenReturn(List.of(worked,leave));

        AttendanceDto result=service.attendance("wg",first,second);

        assertThat(result.days().get(0).workHours()).isEqualByComparingTo("11.00");
        assertThat(result.totalHours()).isEqualByComparingTo("11.00");
        assertThat(result.monthDailyAverageHours()).isEqualByComparingTo("11.00");
        assertThat(result.validDays()).isEqualTo(1);
    }

    @Test void manualPunchUsesNextDayAndSynchronizesRhythmWithExactTimes() {
        LocalDate date=LocalDate.of(2026,9,2); AttendanceDayEntity saved=day(date,"2026-09-02T21:00:00","2026-09-03T02:00:00","WORKDAY");saved.setManualOverride(true);saved.setManualClockInAt(saved.getRemoteClockInAt());saved.setManualClockOutAt(saved.getRemoteClockOutAt());saved.setManualDayType("WORKDAY");
        when(days.find("wg",date)).thenReturn(saved);

        AttendanceDto.Day result=service.saveManual("wg",date,new AttendanceDayRequest("21:00","02:00",true,"WORKDAY"));

        ArgumentCaptor<LocalDateTime> time=ArgumentCaptor.forClass(LocalDateTime.class);
        verify(rhythm).syncAttendanceCompletion(org.mockito.ArgumentMatchers.eq("wg"),org.mockito.ArgumentMatchers.eq(date),org.mockito.ArgumentMatchers.eq("CLOCK_IN"),time.capture());
        assertThat(time.getValue()).isEqualTo(LocalDateTime.of(2026,9,2,21,0));
        assertThat(result.workHours()).isEqualByComparingTo("4.00");
    }

    @Test void leaveDetailsSurviveReadAndRestoreButDoNotLeakIntoManualOverride() throws Exception {
        LocalDate date=LocalDate.of(2026,9,2);
        AttendanceDayEntity value=day(date,null,null,"LEAVE");
        var leave=new AttendanceDto.Leave("事假","2026-09-02T09:00","2026-09-02T18:00",new java.math.BigDecimal("8"),"小时");
        value.setRemoteLeaves(new ObjectMapper().writeValueAsString(List.of(leave)));
        when(days.findRange("wg",date,date)).thenReturn(List.of(value));
        var remote=service.attendance("wg",date,date).days().get(0);
        assertThat(remote.leaves()).containsExactly(leave);
        assertThat(remote.anomaly()).isNull();
        assertThat(remote.workHours()).isNull();
        value.setManualOverride(true);value.setManualDayType("WORKDAY");
        assertThat(service.attendance("wg",date,date).days().get(0).leaves()).isEmpty();
        value.setManualOverride(false);
        assertThat(service.attendance("wg",date,date).days().get(0).leaves()).containsExactly(leave);
    }

    @Test void repeatedSessionExpiryStopsAfterOneReloginAndRequiresUserAction() {
        AttendanceConnectorMapper connectors=mock(AttendanceConnectorMapper.class); VaultService vault=mock(VaultService.class);
        VaultCryptoService crypto=mock(VaultCryptoService.class); MokaAttendanceClient moka=mock(MokaAttendanceClient.class);
        AttendanceConnectorEntity connector=connector("READY");
        when(connectors.selectById("wg")).thenReturn(connector); when(vault.revealSecret("vault-1","wg")).thenReturn("secret");
        MokaAttendanceClient.Session first=new MokaAttendanceClient.Session("uid-1","jwt-1");
        MokaAttendanceClient.Session second=new MokaAttendanceClient.Session("uid-2","jwt-2");
        when(moka.login("s008500@nl-ds.cn","secret")).thenReturn(first,second);
        when(crypto.encrypt(any())).thenReturn(new VaultCryptoService.Encrypted(new byte[]{1},new byte[]{2}));
        when(moka.employeeId(any())).thenReturn("employee-1");
        LocalDate from=LocalDate.of(2026,9,1); AtomicInteger calls=new AtomicInteger();
        when(moka.day(any(),any(),any())).thenAnswer(invocation -> {
            int call=calls.incrementAndGet();
            if(call==1||call==3) throw new MokaAttendanceClient.SessionExpiredException();
            LocalDate date=invocation.getArgument(2);
            return new MokaAttendanceClient.RemoteDay(date,date.atTime(9,0),date.atTime(21,0),"WORKDAY","");
        });

        org.assertj.core.api.Assertions.assertThatThrownBy(()->new AttendanceService(connectors,days,vault,crypto,moka,rhythm,new ObjectMapper())
                .sync("wg",from,from.plusDays(1)))
                .isInstanceOf(MokaAttendanceClient.AuthenticationRequiredException.class)
                .hasMessageContaining("已停止自动登录");

        verify(moka,times(2)).login("s008500@nl-ds.cn","secret");
        assertThat(connector.getStatus()).isEqualTo("NEEDS_LOGIN");
    }

    @Test void automaticRefreshesSkipConnectorWaitingForInteractiveLogin() {
        AttendanceConnectorMapper connectors=mock(AttendanceConnectorMapper.class); MokaAttendanceClient moka=mock(MokaAttendanceClient.class);
        AttendanceConnectorEntity connector=connector("NEEDS_LOGIN"); when(connectors.selectById("wg")).thenReturn(connector);
        when(connectors.selectList(any())).thenReturn(List.of(connector));
        AttendanceService guarded=new AttendanceService(connectors,days,mock(VaultService.class),mock(VaultCryptoService.class),moka,rhythm,new ObjectMapper());

        guarded.refreshTodayIfStale("wg",LocalDate.now(AttendanceService.ZONE));
        guarded.refreshBeforeReminder("wg",LocalDate.now(AttendanceService.ZONE),LocalDateTime.now(AttendanceService.ZONE));

        assertThat(guarded.enabledMembers()).isEmpty();
        verifyNoInteractions(moka);
    }

    @Test void historyBackfillClaimsAndAdvancesExactlyOnePreviousMonth() {
        LocalDate today=LocalDate.of(2026,9,3); AttendanceConnectorEntity connector=connector("OK");
        connector.setHistorySyncedFrom(LocalDate.of(2026,9,1));
        when(connectors.selectById("wg")).thenReturn(connector);
        when(connectors.claimHistoryBackfill(org.mockito.ArgumentMatchers.eq("wg"),any(),any(),any())).thenReturn(1);
        when(vault.revealSecret("vault-1","wg")).thenReturn("secret");
        when(moka.login("s008500@nl-ds.cn","secret")).thenReturn(new MokaAttendanceClient.Session("uid-1","jwt-1"));
        when(crypto.encrypt(any())).thenReturn(new VaultCryptoService.Encrypted(new byte[]{1},new byte[]{2}));
        when(moka.employeeId(any())).thenReturn("employee-1");
        when(moka.day(any(),any(),any())).thenAnswer(invocation -> {
            LocalDate date=invocation.getArgument(2);
            return new MokaAttendanceClient.RemoteDay(date,date.atTime(9,0),date.atTime(21,0),"WORKDAY","");
        });

        service.backfillNextPeriod("wg",today);

        ArgumentCaptor<LocalDate> dates=ArgumentCaptor.forClass(LocalDate.class);
        verify(moka,times(31)).day(any(),org.mockito.ArgumentMatchers.eq("employee-1"),dates.capture());
        assertThat(dates.getAllValues().get(0)).isEqualTo(LocalDate.of(2026,8,1));
        assertThat(dates.getAllValues().get(30)).isEqualTo(LocalDate.of(2026,8,31));
        verify(connectors).advanceHistoryBackfill(org.mockito.ArgumentMatchers.eq("wg"),
                org.mockito.ArgumentMatchers.eq(LocalDate.of(2026,8,1)),any(),any());
    }

    @Test void confirmationRequiredPausesAutomaticSyncUntilExplicitManualRecovery() {
        AttendanceConnectorEntity connector=connector("READY");
        when(connectors.selectById("wg")).thenReturn(connector);
        when(connectors.selectList(any())).thenReturn(List.of(connector));
        when(vault.revealSecret("vault-1","wg")).thenReturn("secret");
        when(moka.login(connector.getUsername(),"secret")).thenThrow(new MokaAttendanceClient.SessionConfirmationRequiredException());
        LocalDate date=LocalDate.now(AttendanceService.ZONE);
        org.assertj.core.api.Assertions.assertThatThrownBy(()->service.sync("wg",date,date))
                .isInstanceOf(MokaAttendanceClient.SessionConfirmationRequiredException.class);
        assertThat(connector.getStatus()).isEqualTo("NEEDS_CONFIRMATION");
        service.refreshTodayIfStale("wg",date);
        service.refreshBeforeReminder("wg",date,date.atTime(19,30));
        service.backfillNextPeriod("wg",date);
        assertThat(service.enabledMembers()).isEmpty();
        verify(moka,times(1)).login(connector.getUsername(),"secret");
        when(moka.login(connector.getUsername(),"secret",true)).thenReturn(new MokaAttendanceClient.Session("u","j"));
        when(crypto.encrypt(any())).thenReturn(new VaultCryptoService.Encrypted(new byte[]{1},new byte[]{2}));
        when(moka.employeeId(any())).thenReturn("e");
        when(moka.day(any(),any(),any())).thenReturn(new MokaAttendanceClient.RemoteDay(date,date.atTime(9,0),date.atTime(19,30),"WORKDAY",""));
        service.sync("wg",date,date,true);
        assertThat(connector.getStatus()).isEqualTo("OK");
        verify(moka,times(1)).login(connector.getUsername(),"secret",true);
        // 此次确认不传递到后续自动重登。
        when(moka.day(any(),any(),any())).thenThrow(new MokaAttendanceClient.SessionExpiredException());
        org.assertj.core.api.Assertions.assertThatThrownBy(()->service.sync("wg",date,date))
                .isInstanceOf(MokaAttendanceClient.SessionConfirmationRequiredException.class);
        verify(moka,times(1)).login(connector.getUsername(),"secret",true);
    }

    @Test void automaticSyncRenewsExpiredCachedSessionOnceWithoutTakeover() {
        AttendanceConnectorEntity connector=connector("OK");
        connector.setUsername("test@example.com");
        connector.setSessionCiphertext(new byte[]{1}); connector.setSessionNonce(new byte[]{2});
        connector.setRemoteEmployeeId("old-employee");
        when(connectors.selectById("wg")).thenReturn(connector);
        when(crypto.decrypt(any(),any())).thenReturn("{\"uid\":\"old-u\",\"jwt\":\"old-j\"}");
        when(vault.revealSecret("vault-1","wg")).thenReturn("secret");
        var fresh=new MokaAttendanceClient.Session("fresh-u","fresh-j");
        when(moka.login("test@example.com","secret")).thenReturn(fresh);
        when(crypto.encrypt(any())).thenReturn(new VaultCryptoService.Encrypted(new byte[]{3},new byte[]{4}));
        when(moka.employeeId(fresh)).thenReturn("fresh-employee");
        LocalDate date=LocalDate.now(AttendanceService.ZONE);
        when(moka.day(any(),any(),any())).thenThrow(new MokaAttendanceClient.SessionExpiredException())
                .thenReturn(new MokaAttendanceClient.RemoteDay(date,date.atTime(9,0),date.atTime(19,30),"WORKDAY",""));

        service.refreshTodayIfStale("wg",date);

        assertThat(connector.getStatus()).isEqualTo("OK");
        assertThat(connector.getLastSyncedAt()).isNotNull();
        assertThat(connector.getRemoteEmployeeId()).isEqualTo("fresh-employee");
        verify(moka,times(1)).login("test@example.com","secret");
        verify(moka,org.mockito.Mockito.never()).login(any(),any(),org.mockito.ArgumentMatchers.eq(true));
    }

    @Test void temporaryRemoteFailureRemainsEligibleAndRecoversOnNextAutomaticAttempt() {
        AttendanceConnectorEntity connector=connector("OK");
        connector.setSessionCiphertext(new byte[]{1}); connector.setSessionNonce(new byte[]{2});
        connector.setRemoteEmployeeId("employee");
        when(connectors.selectById("wg")).thenReturn(connector);
        when(connectors.selectList(any())).thenReturn(List.of(connector));
        when(crypto.decrypt(any(),any())).thenReturn("{\"uid\":\"u\",\"jwt\":\"j\"}");
        LocalDate date=LocalDate.now(AttendanceService.ZONE);
        when(moka.day(any(),any(),any())).thenThrow(new MokaAttendanceClient.RemoteException("temporary timeout"))
                .thenReturn(new MokaAttendanceClient.RemoteDay(date,date.atTime(9,0),date.atTime(19,30),"WORKDAY",""));

        service.refreshTodayIfStale("wg",date);
        assertThat(connector.getStatus()).isEqualTo("ERROR");
        assertThat(service.enabledMembers()).containsExactly("wg");
        service.refreshTodayIfStale("wg",date);
        assertThat(connector.getStatus()).isEqualTo("OK");
        assertThat(connector.getLastError()).isNull();
        verify(moka,org.mockito.Mockito.never()).login(any(),any());
    }

    @Test void failedHistoryBackfillReleasesLeaseWithoutAdvancingCursor() {
        LocalDate today=LocalDate.of(2026,9,3); AttendanceConnectorEntity connector=connector("OK");
        connector.setHistorySyncedFrom(LocalDate.of(2026,9,1));
        when(connectors.selectById("wg")).thenReturn(connector);
        when(connectors.claimHistoryBackfill(org.mockito.ArgumentMatchers.eq("wg"),any(),any(),any())).thenReturn(1);
        when(vault.revealSecret("vault-1","wg")).thenReturn("secret");
        when(moka.login("s008500@nl-ds.cn","secret")).thenReturn(new MokaAttendanceClient.Session("uid-1","jwt-1"));
        when(crypto.encrypt(any())).thenReturn(new VaultCryptoService.Encrypted(new byte[]{1},new byte[]{2}));
        when(moka.employeeId(any())).thenReturn("employee-1");
        when(moka.day(any(),any(),any())).thenThrow(new IllegalStateException("temporary remote failure"));

        org.assertj.core.api.Assertions.assertThatThrownBy(()->service.backfillNextPeriod("wg",today))
                .isInstanceOf(IllegalStateException.class);

        verify(connectors,org.mockito.Mockito.never()).advanceHistoryBackfill(any(),any(),any(),any());
        verify(connectors).releaseHistoryBackfill(org.mockito.ArgumentMatchers.eq("wg"),any());
        assertThat(connector.getStatus()).isEqualTo("ERROR");
    }

    @Test void saveConfigInsertsWithSingleSelectById() {
        when(vault.revealSecret("vault-1", "wg")).thenReturn("secret");
        when(connectors.selectById("wg")).thenReturn(null);

        AttendanceDto.Config config = service.saveConfig("wg", new AttendanceConfigRequest(true, "user@example.com", "vault-1"));

        assertThat(config.enabled()).isTrue();
        assertThat(config.username()).isEqualTo("user@example.com");
        assertThat(config.status()).isEqualTo("READY");
        verify(connectors, times(1)).selectById("wg");
        verify(connectors, times(1)).insert(any(AttendanceConnectorEntity.class));
        verify(connectors, org.mockito.Mockito.never()).updateById(any(AttendanceConnectorEntity.class));
        verify(connectors, org.mockito.Mockito.never()).resetHistoryBackfill(any(), any());
    }

    @Test void saveConfigUpdatesWithSingleSelectByIdAndResetsHistoryOnCredentialChange() {
        AttendanceConnectorEntity existing = connector("OK");
        existing.setHistorySyncedFrom(LocalDate.of(2026, 8, 1));
        when(vault.revealSecret("vault-2", "wg")).thenReturn("secret-2");
        when(connectors.selectById("wg")).thenReturn(existing);

        AttendanceDto.Config config = service.saveConfig("wg", new AttendanceConfigRequest(true, "new@example.com", "vault-2"));

        assertThat(config.enabled()).isTrue();
        assertThat(config.username()).isEqualTo("new@example.com");
        assertThat(config.vaultItemId()).isEqualTo("vault-2");
        assertThat(config.historySyncedFrom()).isNull();
        verify(connectors, times(1)).selectById("wg");
        verify(connectors, times(1)).updateById(existing);
        verify(connectors, org.mockito.Mockito.never()).insert(any(AttendanceConnectorEntity.class));
        verify(connectors, times(1)).resetHistoryBackfill(org.mockito.ArgumentMatchers.eq("wg"), any());
    }

    @Test @SuppressWarnings("unchecked") void enabledMembersUsesMinimalColumnProjection() {
        AttendanceConnectorEntity ok = connector("OK");
        AttendanceConnectorEntity needsLogin = connector("NEEDS_LOGIN");
        needsLogin.setMemberId("m2");
        when(connectors.selectList(any())).thenReturn(List.of(ok, needsLogin));

        List<String> result = service.enabledMembers();

        assertThat(result).containsExactly("wg");
        ArgumentCaptor<LambdaQueryWrapper<AttendanceConnectorEntity>> captor = ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(connectors).selectList(captor.capture());
        String sqlSelect = captor.getValue().getSqlSelect();
        assertThat(sqlSelect)
                .contains("member_id", "enabled", "status")
                .doesNotContain("session_ciphertext", "session_nonce", "last_error", "username", "vault_item_id");
    }

    private AttendanceDayEntity day(LocalDate date,String in,String out,String type){AttendanceDayEntity value=new AttendanceDayEntity();value.setMemberId("wg");value.setAttendanceDate(date);value.setRemoteClockInAt(in==null?null:LocalDateTime.parse(in));value.setRemoteClockOutAt(out==null?null:LocalDateTime.parse(out));value.setRemoteDayType(type);value.setManualOverride(false);return value;}
    private AttendanceConnectorEntity connector(String status){AttendanceConnectorEntity value=new AttendanceConnectorEntity();value.setMemberId("wg");value.setUsername("s008500@nl-ds.cn");value.setVaultItemId("vault-1");value.setEnabled(true);value.setStatus(status);return value;}
}
