package cn.wayuwa.wao.auth;

import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.service.NoteAssetPrivacyService;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class NotePrivacyAuthTest {
    @Test void privateImageAndFileAliasesRequireSessionEvenWithDownloadTicket() {
        var sessions=mock(AuthSessionManager.class);var assets=mock(NoteAssetPrivacyService.class);
        when(assets.isPrivate("images","secret")).thenReturn(true);
        when(assets.isPrivate("files","secret")).thenReturn(true);
        var guard=new AuthInterceptor(new AuthProperties(true,false),sessions,assets);
        for(String path:new String[]{"/api/images/secret/raw","/api/images/secret/preview","/api/images/%73ecret/raw","/api/images/secret;ignored/raw","/api/files/secret/meta","/api/files/secret/public-preview","/api/files/secret/download","/api/files/secret/challenge","/api/files/secret/ticket"}) {
            var request=new MockHttpServletRequest(path.endsWith("challenge")||path.endsWith("ticket")?"POST":"GET",path);
            request.addParameter("ticket","previously-issued");var response=new MockHttpServletResponse();
            assertThatThrownBy(()->guard.preHandle(request,response,null)).isInstanceOf(NotFoundException.class);
            assertThat(response.getHeader("Cache-Control")).contains("no-store");
            when(sessions.currentAccountId(request)).thenReturn("real-account");
            assertThat(guard.preHandle(request,response,null)).isTrue();
            assertThat(request.getAttribute("wao.private-note-asset")).isEqualTo(true);
            String type = path.startsWith("/api/images/") ? "images" : "files";
            assertThat(NoteAssetPrivacyService.isRequestAssetVerified(request, type, "secret")).isTrue();
            if (path.endsWith("/raw") || path.endsWith("/preview")) {
                assertThat(response.getHeader("Cache-Control")).isEqualTo("private, no-cache");
            } else {
                assertThat(response.getHeader("Cache-Control")).isEqualTo("private, no-store");
            }
        }
    }
    @Test void privateTaskCommentImageChecksTaskPermissionForRawAndPreview() {
        var sessions=mock(AuthSessionManager.class); var assets=mock(NoteAssetPrivacyService.class);
        var taskImages=mock(cn.wayuwa.wao.service.TaskCommentImageService.class); var member=mock(CurrentMember.class);
        var guard=new AuthInterceptor(new AuthProperties(true,false),sessions,assets);
        org.springframework.test.util.ReflectionTestUtils.setField(guard,"taskCommentImages",taskImages);
        org.springframework.test.util.ReflectionTestUtils.setField(guard,"currentMember",member);
        when(assets.isPrivate("images","img")).thenReturn(true);
        for(String suffix:new String[]{"raw","preview"}) {
            var request=new MockHttpServletRequest("GET","/api/images/img/"+suffix);
            when(sessions.currentAccountId(request)).thenReturn("account"); when(member.id(request)).thenReturn("other");
            doThrow(new NotFoundException("无权访问")).when(taskImages).requireAccessIfCommentImage("img","other");
            assertThatThrownBy(()->guard.preHandle(request,new MockHttpServletResponse(),null)).isInstanceOf(NotFoundException.class);
        }
    }
    @Test void publicShareReadsHaveNoCacheAndMutationsAreNeverPublic() {
        var guard=new AuthInterceptor(new AuthProperties(true,false),mock(AuthSessionManager.class),mock(NoteAssetPrivacyService.class));
        var response=new MockHttpServletResponse();
        assertThat(guard.preHandle(new MockHttpServletRequest("GET","/api/share/notes/ns_invalid"),response,null)).isTrue();
        assertThat(response.getHeader("Cache-Control")).isEqualTo("no-store");
        assertThat(response.getHeader("X-Robots-Tag")).contains("noindex");
        assertThatThrownBy(()->guard.preHandle(new MockHttpServletRequest("POST","/api/share/notes/ns_invalid"),response,null)).isInstanceOf(cn.wayuwa.wao.common.UnauthorizedException.class);
    }

    @Test void fileServiceReusesVerifiedRequestAttributeFromAuthInterceptor() {
        var sessions = mock(AuthSessionManager.class);
        var assets = mock(NoteAssetPrivacyService.class);
        when(assets.isPrivate("files", "f-priv")).thenReturn(true);
        var guard = new AuthInterceptor(new AuthProperties(true, false), sessions, assets);
        var request = new MockHttpServletRequest("GET", "/api/files/f-priv/download");
        when(sessions.currentAccountId(request)).thenReturn("acc-1");
        assertThat(guard.preHandle(request, new MockHttpServletResponse(), null)).isTrue();

        var fileMapper = mock(cn.wayuwa.wao.mapper.FileBlobMapper.class);
        var blob = new cn.wayuwa.wao.domain.FileBlobEntity();
        blob.setId("f-priv"); blob.setName("a.txt"); blob.setContentType("text/plain"); blob.setContent(new byte[]{9});
        when(fileMapper.findMeta("f-priv")).thenReturn(blob);
        when(fileMapper.selectById("f-priv")).thenReturn(blob);
        var fileService = new cn.wayuwa.wao.service.FileService(fileMapper, mock(cn.wayuwa.wao.service.FileSettingsService.class));
        org.springframework.test.util.ReflectionTestUtils.setField(fileService, "knowledgeAssets", assets);

        org.springframework.web.context.request.RequestContextHolder.setRequestAttributes(
                new org.springframework.web.context.request.ServletRequestAttributes(request));
        try {
            assertThat(fileService.metadata("f-priv").getId()).isEqualTo("f-priv");
            assertThat(fileService.raw("f-priv").getContent()).containsExactly(9);
            // Only the single check in AuthInterceptor.preHandle ran; FileService reused the request attribute.
            verify(assets, times(1)).requireRead("files", "f-priv");
        } finally {
            org.springframework.web.context.request.RequestContextHolder.resetRequestAttributes();
        }
    }
}
