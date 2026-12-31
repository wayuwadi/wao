package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.HttpPerformanceInspectionConfigDto;
import cn.wayuwa.wao.service.HttpPerformanceInspectionConfigService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.mock.web.MockHttpServletRequest;

class HttpPerformanceInspectionConfigControllerTest {
    private HttpPerformanceInspectionConfigService settings;
    private CurrentMember member;
    private HttpPerformanceInspectionConfigController controller;

    @BeforeEach
    void setup() {
        settings = mock(HttpPerformanceInspectionConfigService.class);
        member = mock(CurrentMember.class);
        controller = new HttpPerformanceInspectionConfigController(settings, member);
    }

    @Test
    void getSupportsStrongEtag304ContentChangeAndAccountIsolation() {
        when(member.accountId(any())).thenReturn("acc-1");
        when(member.id(any())).thenReturn("m1");

        var cfg1 = new HttpPerformanceInspectionConfigDto(true, "daily", "02:30", 24, 10, 5, "wh-1");
        var cfg2 = new HttpPerformanceInspectionConfigDto(true, "daily", "03:00", 48, 20, 8, "wh-2");

        when(settings.get()).thenReturn(cfg1);

        ResponseEntity<ApiResponse<HttpPerformanceInspectionConfigDto>> first =
                controller.get(new MockHttpServletRequest());
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.OK);
        String etag1 = first.getHeaders().getETag();
        assertThat(etag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(first.getHeaders().getCacheControl()).contains("private").contains("no-cache");
        assertThat(first.getBody()).isNotNull();
        assertThat(first.getBody().data().time()).isEqualTo("02:30");

        MockHttpServletRequest conditionalReq = new MockHttpServletRequest();
        conditionalReq.addHeader(HttpHeaders.IF_NONE_MATCH, etag1);
        ResponseEntity<ApiResponse<HttpPerformanceInspectionConfigDto>> notModified = controller.get(conditionalReq);
        assertThat(notModified.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(notModified.getHeaders().getETag()).isEqualTo(etag1);
        assertThat(notModified.getHeaders().getCacheControl()).contains("private").contains("no-cache");
        assertThat(notModified.getBody()).isNull();

        when(settings.get()).thenReturn(cfg2);
        ResponseEntity<ApiResponse<HttpPerformanceInspectionConfigDto>> updated = controller.get(conditionalReq);
        assertThat(updated.getStatusCode()).isEqualTo(HttpStatus.OK);
        String etag2 = updated.getHeaders().getETag();
        assertThat(etag2).isNotBlank().isNotEqualTo(etag1);
        assertThat(updated.getBody()).isNotNull();
        assertThat(updated.getBody().data().time()).isEqualTo("03:00");

        when(member.accountId(any())).thenReturn("acc-2");
        when(member.id(any())).thenReturn("m2");
        MockHttpServletRequest otherAccountReq = new MockHttpServletRequest();
        otherAccountReq.addHeader(HttpHeaders.IF_NONE_MATCH, etag2);
        ResponseEntity<ApiResponse<HttpPerformanceInspectionConfigDto>> otherAccount = controller.get(otherAccountReq);
        assertThat(otherAccount.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(otherAccount.getHeaders().getETag()).isNotBlank().isNotEqualTo(etag2);
    }
}
