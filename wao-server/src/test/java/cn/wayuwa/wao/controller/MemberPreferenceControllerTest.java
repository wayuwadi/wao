package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class MemberPreferenceControllerTest {

    private static final String TIME_ANCHORS_KEY = "calendar-time-anchors-v1";
    private static final String SAMPLE_V1 = """
            {"version":1,"enabled":true,"respectHolidayAndWorkWeek":true,"silenceOnLeave":true,"anchors":[{"id":"leave-home","title":"最晚出门","time":"09:30","kind":"node","tone":"indigo","schedule":"workday","customDays":[1,2,3,4,5],"enabled":true},{"id":"off-work-ddl","title":"下班 DDL","time":"22:00","kind":"deadline","tone":"amber","schedule":"workday","customDays":[1,2,3,4,5],"enabled":true}],"dismissed":{"off-work-ddl":"2026-12-23"}}""";

    private final MemberPreferenceMapper mapper = mock(MemberPreferenceMapper.class);
    private final CurrentMember currentMember = mock(CurrentMember.class);
    private final MockHttpServletRequest request = new MockHttpServletRequest();
    private final MemberPreferenceController controller = new MemberPreferenceController(mapper, currentMember);

    @Test
    void timeAnchorsRequiresAuthenticatedMemberForGetAndPut() {
        assertThatThrownBy(() -> controller.get(TIME_ANCHORS_KEY, request))
                .isInstanceOf(UnauthorizedException.class);
        assertThatThrownBy(() -> controller.put(TIME_ANCHORS_KEY, Map.of("value", SAMPLE_V1, "expected", ""), request))
                .isInstanceOf(UnauthorizedException.class);
        verifyNoInteractions(mapper);
    }

    @Test
    void timeAnchorsGetReturnsEmptyStringWhenAbsentAndStoredJsonWhenPresent() {
        when(currentMember.id(request)).thenReturn("wg");
        when(mapper.find("wg", TIME_ANCHORS_KEY)).thenReturn(null, SAMPLE_V1);

        ApiResponse<Map<String, String>> emptyResp = controller.get(TIME_ANCHORS_KEY, request).getBody();
        assertThat(emptyResp).isNotNull();
        assertThat(emptyResp.code()).isEqualTo(0);
        assertThat(emptyResp.data()).containsEntry("value", "");

        ApiResponse<Map<String, String>> savedResp = controller.get(TIME_ANCHORS_KEY, request).getBody();
        assertThat(savedResp).isNotNull();
        assertThat(savedResp.code()).isEqualTo(0);
        assertThat(savedResp.data()).containsEntry("value", SAMPLE_V1);
    }

    @Test
    void timeAnchorsPutRequiresExpectedAndPerformsInsertOrCompareAndSet() {
        when(currentMember.id(request)).thenReturn("wg");

        assertThatThrownBy(() -> controller.put(TIME_ANCHORS_KEY, Map.of("value", SAMPLE_V1), request))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("expected");

        when(mapper.find("wg", TIME_ANCHORS_KEY)).thenReturn(null);
        when(mapper.insertIfAbsent("wg", TIME_ANCHORS_KEY, SAMPLE_V1)).thenReturn(1);
        ApiResponse<Void> firstWrite = controller.put(TIME_ANCHORS_KEY, Map.of("value", SAMPLE_V1, "expected", ""), request);
        assertThat(firstWrite.code()).isEqualTo(0);
        verify(mapper).insertIfAbsent("wg", TIME_ANCHORS_KEY, SAMPLE_V1);
        verify(mapper, never()).upsert(any(), any(), any());

        String updated = SAMPLE_V1.replace("22:00", "21:30");
        when(mapper.find("wg", TIME_ANCHORS_KEY)).thenReturn(SAMPLE_V1);
        when(mapper.compareAndSet("wg", TIME_ANCHORS_KEY, SAMPLE_V1, updated)).thenReturn(1);
        ApiResponse<Void> secondWrite = controller.put(TIME_ANCHORS_KEY, Map.of("value", updated, "expected", SAMPLE_V1), request);
        assertThat(secondWrite.code()).isEqualTo(0);
        verify(mapper).compareAndSet("wg", TIME_ANCHORS_KEY, SAMPLE_V1, updated);
    }

    @Test
    void timeAnchorsPutRejectsStaleExpectedAndConcurrentRaceWith409Conflict() {
        when(currentMember.id(request)).thenReturn("wg");
        String remoteLatest = SAMPLE_V1.replace("22:00", "22:30");
        String localDraft = SAMPLE_V1.replace("22:00", "21:45");

        // Pre-check mismatch -> 409 Conflict
        when(mapper.find("wg", TIME_ANCHORS_KEY)).thenReturn(remoteLatest);
        assertThatThrownBy(() -> controller.put(TIME_ANCHORS_KEY, Map.of("value", localDraft, "expected", SAMPLE_V1), request))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("已被其他窗口修改");
        verify(mapper, never()).compareAndSet(any(), any(), any(), any());

        // Lost CAS race -> 409 Conflict
        when(mapper.find("wg", TIME_ANCHORS_KEY)).thenReturn(SAMPLE_V1, remoteLatest);
        when(mapper.compareAndSet("wg", TIME_ANCHORS_KEY, SAMPLE_V1, localDraft)).thenReturn(0);
        assertThatThrownBy(() -> controller.put(TIME_ANCHORS_KEY, Map.of("value", localDraft, "expected", SAMPLE_V1), request))
                .isInstanceOf(ConflictException.class);
        verify(mapper).compareAndSet("wg", TIME_ANCHORS_KEY, SAMPLE_V1, localDraft);
    }

    @Test
    void timeAnchorsPutAllowsIdempotentRetryAndEnforcesLengthLimit() {
        when(currentMember.id(request)).thenReturn("wg");
        when(mapper.find("wg", TIME_ANCHORS_KEY)).thenReturn(SAMPLE_V1);

        ApiResponse<Void> retry = controller.put(TIME_ANCHORS_KEY, Map.of("value", SAMPLE_V1, "expected", ""), request);
        assertThat(retry.code()).isEqualTo(0);
        verify(mapper, never()).insertIfAbsent(any(), any(), any());
        verify(mapper, never()).compareAndSet(any(), any(), any(), any());

        assertThatThrownBy(() -> controller.put(
                TIME_ANCHORS_KEY,
                Map.of("value", "a".repeat(60_001), "expected", SAMPLE_V1),
                request
        ))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("60000");
    }

    @Test
    void getPreferenceSupportsEtag304InvalidationKeyAndAccountIsolation() throws Exception {
        when(currentMember.accountId(any())).thenReturn("acc-1");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("m1");
        when(mapper.find("m1", "ui-density")).thenReturn("compact");
        MockMvc mvc = MockMvcBuilders.standaloneSetup(controller).build();

        MvcResult first = mvc.perform(get("/api/preferences/ui-density"))
                .andExpect(status().isOk())
                .andExpect(header().exists(HttpHeaders.ETAG))
                .andExpect(jsonPath("$.code").value(0))
                .andExpect(jsonPath("$.data.value").value("compact"))
                .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(etag).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        MvcResult cached = mvc.perform(get("/api/preferences/ui-density").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, etag))
                .andExpect(content().string(""))
                .andReturn();
        assertThat(cached.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Value changed -> 200 with new ETag
        when(mapper.find("m1", "ui-density")).thenReturn("comfortable");
        MvcResult updated = mvc.perform(get("/api/preferences/ui-density").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.value").value("comfortable"))
                .andReturn();
        String updatedEtag = updated.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(updatedEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(etag);
        assertThat(updated.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");

        // Different preference key with identical value -> must not hit 304
        when(mapper.find("m1", "other-pref")).thenReturn("comfortable");
        MvcResult otherKey = mvc.perform(get("/api/preferences/other-pref").header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.value").value("comfortable"))
                .andReturn();
        String otherKeyEtag = otherKey.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherKeyEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(updatedEtag);

        // Switch account with identical key & value -> must not hit 304
        when(currentMember.accountId(any())).thenReturn("acc-2");
        when(currentMember.idOr(any(), eq("wg"))).thenReturn("m2");
        when(mapper.find("m2", "ui-density")).thenReturn("comfortable");
        MvcResult otherAccount = mvc.perform(get("/api/preferences/ui-density").header(HttpHeaders.IF_NONE_MATCH, updatedEtag))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.value").value("comfortable"))
                .andReturn();
        String otherAccountEtag = otherAccount.getResponse().getHeader(HttpHeaders.ETAG);
        assertThat(otherAccountEtag).isNotBlank().startsWith("\"").endsWith("\"").isNotEqualTo(updatedEtag);
        assertThat(otherAccount.getResponse().getHeader(HttpHeaders.CACHE_CONTROL)).contains("private").contains("no-cache");
    }
}
