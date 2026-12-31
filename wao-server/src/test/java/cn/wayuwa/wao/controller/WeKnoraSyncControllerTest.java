package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.*;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletRequest;
import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

class WeKnoraSyncControllerTest {
    final WeKnoraSyncService service=mock(WeKnoraSyncService.class);
    final CurrentMember current=mock(CurrentMember.class);
    final NotificationSettingsService permissions=mock(NotificationSettingsService.class);
    final WeKnoraSyncController controller=new WeKnoraSyncController(service,current,permissions);
    final MockHttpServletRequest request=new MockHttpServletRequest();
    @Test void unauthenticatedMembersCannotReadOrTriggerSync() {
        assertThrows(UnauthorizedException.class,()->controller.get(request));
        assertThrows(UnauthorizedException.class,()->controller.run(request));
        assertThrows(UnauthorizedException.class,()->controller.documents(java.util.List.of("d1"),request));
        assertThrows(UnauthorizedException.class,()->controller.knowledgeRun(request));
        verifyNoInteractions(service);
    }
    @Test void everySignedInMemberCanViewPreviewAndTriggerSharedSync() {
        when(current.id(request)).thenReturn("regular-member");
        when(service.overview("regular-member")).thenReturn(Map.of());
        when(service.enqueue("manual","regular-member")).thenReturn("run-1");
        controller.get(request);controller.progress(request);controller.source("chat:2026-09-15:1",request);controller.run(request);
        verify(service).overview("regular-member");
        verify(service).progress("regular-member");
        verify(service).source("regular-member","chat:2026-09-15:1");
        verify(service).enqueue("manual","regular-member");
        verify(permissions,never()).canManageSystem(anyString());
    }
    @Test void onlyAdministratorsCanChangeSharedSyncSettings() {
        when(current.id(request)).thenReturn("regular-member");
        var settings=new WeKnoraSyncService.Settings("8f7e78c1-4933-4dec-bce3-f35dd8f4e698","",java.util.List.of("chat"),20,true,false,"02:00",0);
        assertThrows(UnauthorizedException.class,()->controller.save(settings,request));
        verifyNoInteractions(service);
        when(permissions.canManageSystem("regular-member")).thenReturn(true);
        controller.save(settings,request);
        verify(service).save("regular-member",settings);
    }

    @Test void allReadEndpointsSupportStrongEtag304ContentQueryAndAccountIsolation() {
        when(current.accountId(any())).thenReturn("acc-1");
        when(current.id(any())).thenReturn("m1");

        // 1. GET /api/weknora-sync
        when(service.overview("m1")).thenReturn(Map.of("configured", true, "ownerId", "m1"));
        var ov1 = controller.get(new MockHttpServletRequest());
        assertThat(ov1.getStatusCode()).isEqualTo(HttpStatus.OK);
        String ovEtag1 = ov1.getHeaders().getETag();
        assertThat(ovEtag1).isNotBlank().startsWith("\"").endsWith("\"");
        assertThat(ov1.getHeaders().getCacheControl()).contains("private").contains("no-cache");

        var ov304 = controller.get(reqWithIfNoneMatch(ovEtag1));
        assertThat(ov304.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(ov304.getHeaders().getETag()).isEqualTo(ovEtag1);
        assertThat(ov304.getBody()).isNull();

        when(service.overview("m1")).thenReturn(Map.of("configured", false, "ownerId", "m1"));
        var ov2 = controller.get(reqWithIfNoneMatch(ovEtag1));
        assertThat(ov2.getStatusCode()).isEqualTo(HttpStatus.OK);
        String ovEtag2 = ov2.getHeaders().getETag();
        assertThat(ovEtag2).isNotBlank().isNotEqualTo(ovEtag1);

        // 2. GET /api/weknora-sync/progress
        when(service.progress("m1")).thenReturn(Map.of("runs", List.of("r1")));
        var prog1 = controller.progress(new MockHttpServletRequest());
        assertThat(prog1.getStatusCode()).isEqualTo(HttpStatus.OK);
        String progEtag1 = prog1.getHeaders().getETag();
        assertThat(prog1.getHeaders().getCacheControl()).contains("private").contains("no-cache");

        var prog304 = controller.progress(reqWithIfNoneMatch(progEtag1));
        assertThat(prog304.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(prog304.getHeaders().getETag()).isEqualTo(progEtag1);
        assertThat(prog304.getBody()).isNull();

        when(service.progress("m1")).thenReturn(Map.of("runs", List.of("r1", "r2")));
        var prog2 = controller.progress(reqWithIfNoneMatch(progEtag1));
        assertThat(prog2.getStatusCode()).isEqualTo(HttpStatus.OK);
        String progEtag2 = prog2.getHeaders().getETag();
        assertThat(progEtag2).isNotBlank().isNotEqualTo(progEtag1);

        // 3. GET /api/weknora-sync/source?key=...
        var src1 = new WeKnoraSourceService.Source("docs:d1:1", "docs", "Title1", "/s/d/d1", "body1", "h1", "/s/d/d1");
        var src2 = new WeKnoraSourceService.Source("docs:d1:1", "docs", "Title1", "/s/d/d1", "body2", "h2", "/s/d/d1");
        when(service.source("m1", "docs:d1:1")).thenReturn(src1);
        var srcRes1 = controller.source("docs:d1:1", new MockHttpServletRequest());
        assertThat(srcRes1.getStatusCode()).isEqualTo(HttpStatus.OK);
        String srcEtag1 = srcRes1.getHeaders().getETag();
        assertThat(srcRes1.getHeaders().getCacheControl()).contains("private").contains("no-cache");

        var src304 = controller.source("docs:d1:1", reqWithIfNoneMatch(srcEtag1));
        assertThat(src304.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(src304.getHeaders().getETag()).isEqualTo(srcEtag1);
        assertThat(src304.getBody()).isNull();

        when(service.source("m1", "docs:d1:1")).thenReturn(src2);
        var srcRes2 = controller.source("docs:d1:1", reqWithIfNoneMatch(srcEtag1));
        assertThat(srcRes2.getStatusCode()).isEqualTo(HttpStatus.OK);
        String srcEtag2 = srcRes2.getHeaders().getETag();
        assertThat(srcEtag2).isNotBlank().isNotEqualTo(srcEtag1);

        // 4. GET /api/weknora-sync/documents?ids=...
        var doc1 = List.of(new WeKnoraSyncService.DocumentState("d1", "processing", "syncing", "/s/d/d1", "/kb"));
        var doc2 = List.of(new WeKnoraSyncService.DocumentState("d1", "processed", "done", "/s/d/d1", "/kb"));
        when(service.documentStates("m1", List.of("d1"))).thenReturn(doc1);
        var docRes1 = controller.documents(List.of("d1"), new MockHttpServletRequest());
        assertThat(docRes1.getStatusCode()).isEqualTo(HttpStatus.OK);
        String docEtag1 = docRes1.getHeaders().getETag();
        assertThat(docRes1.getHeaders().getCacheControl()).contains("private").contains("no-cache");

        var doc304 = controller.documents(List.of("d1"), reqWithIfNoneMatch(docEtag1));
        assertThat(doc304.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(doc304.getHeaders().getETag()).isEqualTo(docEtag1);
        assertThat(doc304.getBody()).isNull();

        when(service.documentStates("m1", List.of("d1"))).thenReturn(doc2);
        var docRes2 = controller.documents(List.of("d1"), reqWithIfNoneMatch(docEtag1));
        assertThat(docRes2.getStatusCode()).isEqualTo(HttpStatus.OK);
        String docEtag2 = docRes2.getHeaders().getETag();
        assertThat(docEtag2).isNotBlank().isNotEqualTo(docEtag1);

        // Account switch -> must not hit 304 on identical payloads
        when(current.accountId(any())).thenReturn("acc-2");
        when(current.id(any())).thenReturn("m2");
        when(service.overview("m2")).thenReturn(Map.of("configured", false, "ownerId", "m1"));
        when(service.progress("m2")).thenReturn(Map.of("runs", List.of("r1", "r2")));
        when(service.source("m2", "docs:d1:1")).thenReturn(src2);
        when(service.documentStates("m2", List.of("d1"))).thenReturn(doc2);

        var otherOv = controller.get(reqWithIfNoneMatch(ovEtag2));
        var otherProg = controller.progress(reqWithIfNoneMatch(progEtag2));
        var otherSrc = controller.source("docs:d1:1", reqWithIfNoneMatch(srcEtag2));
        var otherDoc = controller.documents(List.of("d1"), reqWithIfNoneMatch(docEtag2));

        assertThat(otherOv.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(otherProg.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(otherSrc.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(otherDoc.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(otherOv.getHeaders().getETag()).isNotBlank().isNotEqualTo(ovEtag2);
        assertThat(otherProg.getHeaders().getETag()).isNotBlank().isNotEqualTo(progEtag2);
        assertThat(otherSrc.getHeaders().getETag()).isNotBlank().isNotEqualTo(srcEtag2);
        assertThat(otherDoc.getHeaders().getETag()).isNotBlank().isNotEqualTo(docEtag2);
    }

    private MockHttpServletRequest reqWithIfNoneMatch(String etag) {
        MockHttpServletRequest req = new MockHttpServletRequest();
        req.addHeader(HttpHeaders.IF_NONE_MATCH, etag);
        return req;
    }
}
