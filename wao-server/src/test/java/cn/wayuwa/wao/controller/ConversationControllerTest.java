package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.controller.ConversationController.Selection;
import cn.wayuwa.wao.mapper.ConversationMapper.AttachmentInfo;
import cn.wayuwa.wao.mapper.ConversationMapper.Message;
import cn.wayuwa.wao.service.AiAssistantService;
import cn.wayuwa.wao.service.ConversationCallService;
import cn.wayuwa.wao.service.ConversationPresence;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.Page;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class ConversationControllerTest {
    private final CurrentMember current = mock(CurrentMember.class);
    private final AiAssistantService ai = mock(AiAssistantService.class);
    private final ConversationService rooms = mock(ConversationService.class);
    private final HttpServletRequest request = mock(HttpServletRequest.class);
    private final ConversationPresence presence = mock(ConversationPresence.class);
    private final ConversationController controller =
            new ConversationController(rooms, current, ai, mock(ConversationCallService.class), presence);
    private final Selection selection = new Selection(3, List.of(2L));

    private static byte[] bodyBytes(ResponseEntity<Resource> response) throws IOException {
        assertThat(response.getBody()).isNotNull();
        try (var in = response.getBody().getInputStream()) {
            return in.readAllBytes();
        }
    }

    private Message message(long seq, String body, boolean recalled) {
        return new Message(seq, "a", "甲", body, null, "引用", "附件.png", "image/png", null, 0, recalled, null, null, null, null, null, false, false, 1, null);
    }

    @Test void onlyAuthenticatedInboxRequestsUpdatePresence() {
        assertThatThrownBy(() -> controller.list(request)).isInstanceOf(UnauthorizedException.class);
        verifyNoInteractions(presence);
        when(current.id(request)).thenReturn("me");
        var inbox = new ConversationService.Inbox(List.of(), List.of(), List.of());
        when(rooms.inbox("me")).thenReturn(inbox);
        when(presence.refresh("me", inbox, false)).thenReturn(java.util.Map.of("peer", ConversationPresence.Activity.COMPUTER));
        var response = controller.list(request);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getHeaders().getCacheControl()).isEqualTo("no-cache, private");
        assertThat(response.getHeaders().getETag()).isNotBlank();
        assertThat(response.getBody().data().onlineByMember()).containsEntry("peer", true);
    }

    @Test void inboxUsesLightweightStampForEtag304AndSkipsHeavyQuery() {
        when(current.id(request)).thenReturn("me");
        var stamp = new ConversationService.InboxStamp("v1", List.of("peer"));
        var inbox = new ConversationService.Inbox(List.of(), List.of(), List.of());
        when(rooms.inboxStamp("me")).thenReturn(stamp);
        when(rooms.inbox("me")).thenReturn(inbox);
        when(presence.refresh("me", List.of("peer"), false))
                .thenReturn(java.util.Map.of("peer", ConversationPresence.Activity.WAO));

        var first = controller.list(request);
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(first.getHeaders().getCacheControl()).isEqualTo("no-cache, private");
        String etag = first.getHeaders().getETag();
        assertThat(etag).isNotBlank();
        verify(rooms, times(1)).inbox("me");

        // 命中 If-None-Match 返回 304，不触发 rooms.inbox() 重查询，仍刷新在线心跳。
        when(request.getHeader(HttpHeaders.IF_NONE_MATCH)).thenReturn(etag);
        var notModified = controller.list(request);
        assertThat(notModified.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(notModified.getHeaders().getCacheControl()).isEqualTo("no-cache, private");
        assertThat(notModified.getHeaders().getETag()).isEqualTo(etag);
        assertThat(notModified.getBody()).isNull();
        verify(rooms, times(1)).inbox("me");
        verify(presence, times(2)).refresh("me", List.of("peer"), false);

        // 对方在线状态变化导致 ETag 变化，自动回到 200 并返回最新快照。
        when(presence.refresh("me", List.of("peer"), false))
                .thenReturn(java.util.Map.of("peer", ConversationPresence.Activity.OFFLINE));
        var updated = controller.list(request);
        assertThat(updated.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(updated.getHeaders().getETag()).isNotEqualTo(etag);
        verify(rooms, times(2)).inbox("me");
    }

    @Test void messagesPageChecksMembershipBeforeEtag304AndSkipsHeavyQuery() {
        when(current.id(request)).thenReturn("me");
        var page = new Page(List.of(message(1, "你好", false)), List.of());
        when(rooms.pageStamp("me", "r", Long.MAX_VALUE, "")).thenReturn("stamp-1");
        when(rooms.page("me", "r", Long.MAX_VALUE, "")).thenReturn(page);

        var first = controller.page(request, "r", Long.MAX_VALUE, "");
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(first.getHeaders().getCacheControl()).isEqualTo("no-cache, private");
        String etag = first.getHeaders().getETag();
        assertThat(etag).isNotBlank();
        verify(rooms, times(1)).page("me", "r", Long.MAX_VALUE, "");

        when(request.getHeader(HttpHeaders.IF_NONE_MATCH)).thenReturn(etag);
        var notModified = controller.page(request, "r", Long.MAX_VALUE, "");
        assertThat(notModified.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(notModified.getHeaders().getCacheControl()).isEqualTo("no-cache, private");
        assertThat(notModified.getHeaders().getETag()).isEqualTo(etag);
        assertThat(notModified.getBody()).isNull();
        verify(rooms, times(1)).page("me", "r", Long.MAX_VALUE, "");

        // 退出房间后即使带匹配 ETag 也必须先触发成员权限校验返回 404，绝不返回 304。
        when(rooms.pageStamp("me", "r", Long.MAX_VALUE, "")).thenThrow(new NotFoundException("会话不存在或已退出"));
        assertThatThrownBy(() -> controller.page(request, "r", Long.MAX_VALUE, ""))
                .isInstanceOf(NotFoundException.class);
    }

    @Test void missingIdentityOrMembershipCannotSummarize() {
        assertThatThrownBy(() -> controller.summary(request, "r", selection)).isInstanceOf(UnauthorizedException.class);
        when(current.id(request)).thenReturn("me");
        when(rooms.page("me", "r", 4, "")).thenThrow(new NotFoundException("已退出"));
        assertThatThrownBy(() -> controller.summary(request, "r", selection)).isInstanceOf(NotFoundException.class);
        verifyNoInteractions(ai);
    }

    @Test void onlySelectedTextReachesModelAndStaleResultIsRejected() {
        when(current.id(request)).thenReturn("me");
        var page = new Page(List.of(message(1, "其他", false), message(2, "计划", false)), List.of());
        var changed = new Page(List.of(message(2, "", true)), List.of());
        when(rooms.page("me", "r", 4, "")).thenReturn(page, changed);
        assertThatThrownBy(() -> controller.summary(request, "r", selection)).isInstanceOf(ConflictException.class);
        verify(ai).summarizeConversation("me", "[2] 甲：计划\n");
        assertThatThrownBy(() -> controller.summary(request, "r", selection)).isInstanceOf(ConflictException.class);
        verifyNoMoreInteractions(ai);
    }

    @Test void uploadsMultipleAttachmentsAndRecordsClientHeaders() throws Exception {
        when(current.id(request)).thenReturn("me");
        when(request.getHeader("X-WAO-Client-Version")).thenReturn("2.0.0-alpha.1537");
        when(request.getHeader("X-WAO-Client-Platform")).thenReturn("mac");
        var f1 = new org.springframework.mock.web.MockMultipartFile("file", "a.png", "image/png", new byte[]{1});
        var f2 = new org.springframework.mock.web.MockMultipartFile("file", "b.png", "image/png", new byte[]{2});
        when(rooms.send(eq("me"), eq("r"), any(), anyList())).thenReturn(9L);

        var res = controller.upload(request, "r", List.of(f1, f2), "nonce-1234", "图文", null, "<p>html</p>", List.of("recipient"));
        assertThat(res.data()).isEqualTo(9L);
        verify(rooms).recordClientVersion("me", "2.0.0-alpha.1537", "mac");
        verify(rooms).send(eq("me"), eq("r"), argThat(s -> "nonce-1234".equals(s.nonce()) && List.of("recipient").equals(s.urgentRecipients())), argThat((java.util.List<ConversationService.Upload> list) -> list.size() == 2));

        when(rooms.file("me", "r", 9L, 1)).thenReturn(new cn.wayuwa.wao.mapper.ConversationMapper.Binary("b.png", "image/png", new byte[]{2}));
        var dl = controller.downloadExtra(request, "r", 9L, 1, false);
        assertThat(bodyBytes(dl)).containsExactly(2);
    }

    @Test void addImagesForwardsRemoveAttachmentsToService() throws Exception {
        when(current.id(request)).thenReturn("me");
        var file = new org.springframework.mock.web.MockMultipartFile("file", "new.png", "image/png", new byte[]{9});
        controller.addImages(request, "r", 5L, 2, "换图", "<p><span data-chat-attachment=\"1\"></span></p>",
                List.of(0), List.of(file));
        verify(rooms).change(eq("me"), eq("r"), eq(5L),
                argThat(c -> c.revision() == 2 && !c.recall() && List.of(0).equals(c.removeAttachments())),
                argThat(list -> list.size() == 1 && "new.png".equals(list.get(0).name())));
    }

    @Test void preservesMp4InMixedUploadsAndDoesNotRenderVideoAsAnImage() throws Exception {
        when(current.id(request)).thenReturn("me");
        byte[] bytes = new byte[128 * 1024];
        var movie = new org.springframework.mock.web.MockMultipartFile("file", "video-1.mp4", "video/mp4", bytes);
        var photo = new org.springframework.mock.web.MockMultipartFile("file", "photo-2.jpg", "image/jpeg", new byte[]{1});
        controller.upload(request, "r", List.of(movie, photo), "nonce-1234", "记录", 1L, null, null);
        verify(rooms).send(eq("me"), eq("r"), any(), argThat((List<ConversationService.Upload> files) ->
                files.size() == 2 && "video/mp4".equals(files.get(0).type())
                        && "image/jpeg".equals(files.get(1).type())));
        when(rooms.file("me", "r", 2, 0)).thenReturn(
                new cn.wayuwa.wao.mapper.ConversationMapper.Binary("video-1.mp4", "video/mp4", bytes));
        var response = controller.download(request, "r", 2, true);
        assertThat(response.getHeaders().getContentType().toString()).isEqualTo("video/mp4");
        assertThat(response.getHeaders().getContentDisposition().isAttachment()).isTrue();
        assertThat(response.getHeaders().getFirst(HttpHeaders.ACCEPT_RANGES)).isEqualTo("bytes");
        assertThat(bodyBytes(response)).isEqualTo(bytes);
    }

    @Test void thumbnailsUseMemberCheckedBytesAndLeaveDownloadsIntact() throws Exception {
        byte[] original = largeJpeg();
        var file = new cn.wayuwa.wao.mapper.ConversationMapper.Binary("photo.jpg", "image/jpeg", original);
        when(current.id(request)).thenReturn("me");
        when(rooms.file("me", "r", 9L, 0)).thenReturn(file).thenThrow(new NotFoundException("已撤回"));
        when(rooms.file("me", "r", 9L, 1)).thenReturn(file);
        var preview = controller.download(request, "r", 9L, true);
        byte[] previewBytes = bodyBytes(preview);
        assertThat(preview.getHeaders().getCacheControl()).isEqualTo("no-cache, private");
        assertThat(preview.getHeaders().getETag()).isNotBlank();
        assertThat(previewBytes.length).isLessThan(original.length);
        assertThat(javax.imageio.ImageIO.read(new java.io.ByteArrayInputStream(previewBytes)).getWidth()).isEqualTo(768);
        assertThatThrownBy(() -> controller.download(request, "r", 9L, true)).isInstanceOf(NotFoundException.class);
        assertThat(bodyBytes(controller.downloadExtra(request, "r", 9L, 1, true))).isEqualTo(previewBytes);
        assertThat(bodyBytes(controller.downloadExtra(request, "r", 9L, 1, false))).isEqualTo(original);
    }

    @Test void chatThumbnailsHitPreviewCacheAndSupportEtag304AfterMembershipCheck() throws Exception {
        byte[] original = largeJpeg();
        var info = new AttachmentInfo("photo.jpg", "image/jpeg", original.length);
        var file = new cn.wayuwa.wao.mapper.ConversationMapper.Binary("photo.jpg", "image/jpeg", original);
        when(current.id(request)).thenReturn("me");
        when(rooms.fileInfo("me", "r", 12L, 0)).thenReturn(info);
        when(rooms.file("me", "r", 12L, 0)).thenReturn(file);

        var first = controller.download(request, "r", 12L, true);
        byte[] firstBytes = bodyBytes(first);
        String etag = first.getHeaders().getETag();
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(first.getHeaders().getCacheControl()).isEqualTo("no-cache, private");
        assertThat(etag).isNotBlank();
        verify(rooms, times(1)).file("me", "r", 12L, 0);

        // 第二次命中 ImagePreviewCache，不再回库读取原图 BLOB。
        var second = controller.download(request, "r", 12L, true);
        assertThat(second.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(bodyBytes(second)).isEqualTo(firstBytes);
        verify(rooms, times(1)).file("me", "r", 12L, 0);

        // 带 If-None-Match 命中 304，不回库读正文也不回传字节。
        when(request.getHeader(HttpHeaders.IF_NONE_MATCH)).thenReturn(etag);
        var notModified = controller.download(request, "r", 12L, true);
        assertThat(notModified.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(notModified.getBody()).isNull();
        assertThat(notModified.getHeaders().getCacheControl()).isEqualTo("no-cache, private");
        assertThat(notModified.getHeaders().getETag()).isEqualTo(etag);
        verify(rooms, times(1)).file("me", "r", 12L, 0);

        // 撤回或失去成员权限后，即使带匹配 ETag 且缩略图仍在缓存中，也必须先鉴权失败返回 404。
        when(rooms.fileInfo("me", "r", 12L, 0)).thenThrow(new NotFoundException("附件不可用"));
        assertThatThrownBy(() -> controller.download(request, "r", 12L, true)).isInstanceOf(NotFoundException.class);
    }

    @Test void chatMediaSupportsByteRanges206AndRejectsInvalidRanges416() throws Exception {
        byte[] video = "0123456789abcdefghij".getBytes(StandardCharsets.UTF_8);
        var info = new AttachmentInfo("clip.mp4", "video/mp4", video.length);
        when(current.id(request)).thenReturn("me");
        when(rooms.fileInfo("me", "r", 20L, 0)).thenReturn(info);
        when(rooms.fileChunk("me", "r", 20L, 0, 5L, 6)).thenReturn("56789a".getBytes(StandardCharsets.UTF_8));
        when(rooms.fileChunk("me", "r", 20L, 0, 16L, 4)).thenReturn("ghij".getBytes(StandardCharsets.UTF_8));

        when(request.getHeader(HttpHeaders.RANGE)).thenReturn("bytes=5-10");
        var partial = controller.download(request, "r", 20L, false);
        assertThat(partial.getStatusCode()).isEqualTo(HttpStatus.PARTIAL_CONTENT);
        assertThat(partial.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE)).isEqualTo("bytes 5-10/20");
        assertThat(partial.getHeaders().getFirst(HttpHeaders.ACCEPT_RANGES)).isEqualTo("bytes");
        assertThat(partial.getHeaders().getContentLength()).isEqualTo(6L);
        assertThat(partial.getHeaders().getCacheControl()).isEqualTo("no-cache, private");
        assertThat(new String(bodyBytes(partial), StandardCharsets.UTF_8)).isEqualTo("56789a");
        verify(rooms, never()).file("me", "r", 20L, 0);

        when(request.getHeader(HttpHeaders.RANGE)).thenReturn("bytes=-4");
        var suffix = controller.download(request, "r", 20L, false);
        assertThat(suffix.getStatusCode()).isEqualTo(HttpStatus.PARTIAL_CONTENT);
        assertThat(suffix.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE)).isEqualTo("bytes 16-19/20");
        assertThat(new String(bodyBytes(suffix), StandardCharsets.UTF_8)).isEqualTo("ghij");

        when(request.getHeader(HttpHeaders.RANGE)).thenReturn("bytes=20-");
        var outOfBounds = controller.download(request, "r", 20L, false);
        assertThat(outOfBounds.getStatusCode()).isEqualTo(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
        assertThat(outOfBounds.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE)).isEqualTo("bytes */20");
        assertThat(outOfBounds.getHeaders().getFirst(HttpHeaders.ACCEPT_RANGES)).isEqualTo("bytes");
        assertThat(outOfBounds.getBody()).isNull();
    }

    @Test void videoUploadPreservesSupportedMimeTypes() throws Exception {
        when(current.id(request)).thenReturn("me");
        var mov = new org.springframework.mock.web.MockMultipartFile("file", "clip.mov", "video/quicktime", new byte[]{1});
        var webm = new org.springframework.mock.web.MockMultipartFile("file", "clip.webm", "video/webm", new byte[]{2});
        var m4v = new org.springframework.mock.web.MockMultipartFile("file", "clip.m4v", "video/x-m4v", new byte[]{3});
        var ogv = new org.springframework.mock.web.MockMultipartFile("file", "clip.ogv", "video/ogg", new byte[]{4});
        controller.upload(request, "r", List.of(mov, webm, m4v, ogv), "nonce-vid", "视频", null, null, null);
        verify(rooms).send(eq("me"), eq("r"), any(), argThat((List<ConversationService.Upload> files) ->
                files.size() == 4
                        && "video/quicktime".equals(files.get(0).type())
                        && "video/webm".equals(files.get(1).type())
                        && "video/x-m4v".equals(files.get(2).type())
                        && "video/ogg".equals(files.get(3).type())));
    }

    @Test void legacyOctetStreamVideosResolveMimeSupportRangeProbeAndInlineDisposition() throws Exception {
        byte[] data = "0123456789abcdefghij".getBytes(StandardCharsets.UTF_8);
        when(current.id(any())).thenReturn("me");
        for (var entry : List.of(
                List.of("legacy.mp4", "video/mp4"),
                List.of("legacy.mov", "video/quicktime"),
                List.of("legacy.webm", "video/webm"),
                List.of("legacy.m4v", "video/mp4"),
                List.of("legacy.ogv", "video/ogg"))) {
            String name = entry.get(0);
            String expectedMime = entry.get(1);
            var req = new org.springframework.mock.web.MockHttpServletRequest("GET", "/api/conversations/r/files/30");
            when(rooms.fileInfo("me", "r", 30L, 0)).thenReturn(new AttachmentInfo(name, "application/octet-stream", data.length));
            when(rooms.fileChunk("me", "r", 30L, 0, 0L, data.length)).thenReturn(data);
            var ok = controller.download(req, "r", 30L, false);
            assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(ok.getHeaders().getContentType().toString()).isEqualTo(expectedMime);
            assertThat(ok.getHeaders().getFirst(HttpHeaders.ACCEPT_RANGES)).isEqualTo("bytes");
            assertThat(ok.getHeaders().getContentDisposition().isAttachment()).isTrue();
            assertThat(bodyBytes(ok)).isEqualTo(data);

            req.setParameter("inline", "true");
            var inline = controller.download(req, "r", 30L, false);
            assertThat(inline.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(inline.getHeaders().getContentDisposition().isInline()).isTrue();
        }

        // Range 206: 单字节 0-0、2 字节探测 0-1、开放段 10-、超长截断 0-999、且 If-None-Match 不覆盖 Range。
        var info = new AttachmentInfo("clip.mp4", "application/octet-stream", data.length);
        when(rooms.fileInfo("me", "r", 31L, 0)).thenReturn(info);
        when(rooms.fileChunk("me", "r", 31L, 0, 0L, 1)).thenReturn("0".getBytes(StandardCharsets.UTF_8));
        when(rooms.fileChunk("me", "r", 31L, 0, 0L, 2)).thenReturn("01".getBytes(StandardCharsets.UTF_8));
        when(rooms.fileChunk("me", "r", 31L, 0, 10L, 10)).thenReturn("abcdefghij".getBytes(StandardCharsets.UTF_8));
        when(rooms.fileChunk("me", "r", 31L, 0, 0L, 20)).thenReturn(data);

        var probe = new org.springframework.mock.web.MockHttpServletRequest();
        probe.addHeader(HttpHeaders.RANGE, "bytes=0-0");
        var singleByte = controller.download(probe, "r", 31L, false);
        assertThat(singleByte.getStatusCode()).isEqualTo(HttpStatus.PARTIAL_CONTENT);
        assertThat(singleByte.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE)).isEqualTo("bytes 0-0/20");
        assertThat(singleByte.getHeaders().getContentType().toString()).isEqualTo("video/mp4");
        assertThat(singleByte.getHeaders().getContentDisposition().isInline()).isTrue();
        assertThat(new String(bodyBytes(singleByte), StandardCharsets.UTF_8)).isEqualTo("0");
        String etag = singleByte.getHeaders().getETag();

        var safariProbe = new org.springframework.mock.web.MockHttpServletRequest();
        safariProbe.addHeader(HttpHeaders.RANGE, "bytes=0-1");
        safariProbe.addHeader(HttpHeaders.IF_NONE_MATCH, etag);
        var twoBytes = controller.download(safariProbe, "r", 31L, false);
        assertThat(twoBytes.getStatusCode()).isEqualTo(HttpStatus.PARTIAL_CONTENT);
        assertThat(twoBytes.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE)).isEqualTo("bytes 0-1/20");
        assertThat(new String(bodyBytes(twoBytes), StandardCharsets.UTF_8)).isEqualTo("01");

        var openEnd = new org.springframework.mock.web.MockHttpServletRequest();
        openEnd.addHeader(HttpHeaders.RANGE, "bytes=10-");
        var openRes = controller.download(openEnd, "r", 31L, false);
        assertThat(openRes.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE)).isEqualTo("bytes 10-19/20");
        assertThat(new String(bodyBytes(openRes), StandardCharsets.UTF_8)).isEqualTo("abcdefghij");

        var clamped = new org.springframework.mock.web.MockHttpServletRequest();
        clamped.addHeader(HttpHeaders.RANGE, "bytes=0-999");
        var clampedRes = controller.download(clamped, "r", 31L, false);
        assertThat(clampedRes.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE)).isEqualTo("bytes 0-19/20");
        assertThat(clampedRes.getHeaders().getContentLength()).isEqualTo(20L);
        assertThat(bodyBytes(clampedRes)).isEqualTo(data);

        // 未登录与非成员/已撤回拒绝访问。
        when(current.id(probe)).thenReturn(null);
        assertThatThrownBy(() -> controller.download(probe, "r", 31L, false)).isInstanceOf(UnauthorizedException.class);
        when(current.id(probe)).thenReturn("me");
        when(rooms.fileInfo("me", "r", 31L, 0)).thenThrow(new NotFoundException("附件不可用"));
        assertThatThrownBy(() -> controller.download(probe, "r", 31L, false)).isInstanceOf(NotFoundException.class);
    }

    @Test void versionedAvatarsEmitPrivateMaxAgeAndEtag304WithoutLoadingBlob() {
        when(current.id(request)).thenReturn("me");
        when(rooms.memberAvatarVersion("me", "peer")).thenReturn(3L);
        when(rooms.avatar("me", "peer")).thenReturn(new byte[]{1, 2, 3});
        when(request.getParameter("v")).thenReturn("3");

        var first = controller.avatar(request, "peer");
        assertThat(first.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(first.getHeaders().getCacheControl()).isEqualTo("max-age=86400, private");
        assertThat(first.getHeaders().getETag()).isNotBlank();
        assertThat(first.getBody()).containsExactly(1, 2, 3);
        verify(rooms, times(1)).avatar("me", "peer");

        when(request.getHeader(HttpHeaders.IF_NONE_MATCH)).thenReturn(first.getHeaders().getETag());
        var notModified = controller.avatar(request, "peer");
        assertThat(notModified.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(notModified.getHeaders().getCacheControl()).isEqualTo("max-age=86400, private");
        assertThat(notModified.getBody()).isNull();
        verify(rooms, times(1)).avatar("me", "peer");

        // 不带 ?v=N 或版本不一致时回退为 private, no-cache 条件复核。
        when(request.getParameter("v")).thenReturn(null);
        when(request.getHeader(HttpHeaders.IF_NONE_MATCH)).thenReturn(null);
        when(rooms.profileAvatarVersion("me", "g1", "bot1")).thenReturn(5L);
        when(rooms.profileAvatar("me", "g1", "bot1")).thenReturn(new byte[]{4, 5});
        var unversioned = controller.profileImage(request, "g1", "bot1");
        assertThat(unversioned.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(unversioned.getHeaders().getCacheControl()).isEqualTo("no-cache, private");
        assertThat(unversioned.getHeaders().getETag()).isNotBlank();

        // 群成员权限校验始终优先于 304。
        when(request.getHeader(HttpHeaders.IF_NONE_MATCH)).thenReturn(unversioned.getHeaders().getETag());
        when(rooms.profileAvatarVersion("me", "g1", "bot1")).thenThrow(new NotFoundException("会话不存在或已退出"));
        assertThatThrownBy(() -> controller.profileImage(request, "g1", "bot1")).isInstanceOf(NotFoundException.class);
    }

    @Test void materializeImagesDelegatesWithAuthenticatedMember() {
        var materializer = mock(cn.wayuwa.wao.service.ConversationImageMaterializeService.class);
        org.springframework.test.util.ReflectionTestUtils.setField(controller, "imageMaterializer", materializer);
        when(current.id(request)).thenReturn("me");
        var refs = List.of(new cn.wayuwa.wao.service.ConversationImageMaterializeService.AttachmentRef(42L, 0));
        var expected = List.of(new cn.wayuwa.wao.service.ConversationImageMaterializeService.MaterializedImage(
                42L, 0, "img-42", "/api/images/img-42/raw", "/api/images/img-42/preview", "image.png"));
        when(materializer.materialize("me", "r1", "todo", refs)).thenReturn(expected);

        var res = controller.materializeImages(
                request, "r1", new ConversationController.MaterializeImagesRequest("todo", refs));

        assertThat(res.data()).isEqualTo(expected);
        verify(materializer).materialize("me", "r1", "todo", refs);
    }

    @Test void largePngWithinDirectThresholdReadsOnceAndOversizeUses1MbChunks() throws Exception {
        when(current.id(request)).thenReturn("me");
        byte[] twoMb = new byte[2 * 1024 * 1024];
        twoMb[0] = (byte) 0x89;
        twoMb[1] = 0x50;
        when(rooms.fileInfo("me", "r", 40L, 0)).thenReturn(new AttachmentInfo("retina.png", "image/png", twoMb.length));
        when(rooms.file("me", "r", 40L, 0)).thenReturn(new cn.wayuwa.wao.mapper.ConversationMapper.Binary("retina.png", "image/png", twoMb));

        var directRes = controller.download(request, "r", 40L, false);
        assertThat(directRes.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(directRes.getHeaders().getContentLength()).isEqualTo(twoMb.length);
        assertThat(bodyBytes(directRes)).hasSize(twoMb.length);
        verify(rooms, times(1)).file("me", "r", 40L, 0);
        verify(rooms, never()).fileChunk(anyString(), anyString(), anyLong(), anyInt(), anyLong(), anyInt());

        int nineMb = 9 * 1024 * 1024;
        int oneMb = 1024 * 1024;
        byte[] chunk = new byte[oneMb];
        when(rooms.fileInfo("me", "r", 41L, 0)).thenReturn(new AttachmentInfo("huge.bin", "application/octet-stream", nineMb));
        when(rooms.fileChunk(eq("me"), eq("r"), eq(41L), eq(0), anyLong(), eq(oneMb))).thenReturn(chunk);

        var streamRes = controller.download(request, "r", 41L, false);
        assertThat(streamRes.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(bodyBytes(streamRes)).hasSize(nineMb);
        verify(rooms, never()).file("me", "r", 41L, 0);
        verify(rooms, times(9)).fileChunk(eq("me"), eq("r"), eq(41L), eq(0), anyLong(), eq(oneMb));
    }

    private static byte[] largeJpeg() throws IOException {
        var image = new java.awt.image.BufferedImage(1800, 1200, java.awt.image.BufferedImage.TYPE_INT_RGB);
        var pixels = ((java.awt.image.DataBufferInt) image.getRaster().getDataBuffer()).getData();
        var random = new java.util.Random(42);
        for (int i = 0; i < pixels.length; i++) pixels[i] = random.nextInt();
        var out = new java.io.ByteArrayOutputStream();
        javax.imageio.ImageIO.write(image, "jpeg", out);
        return out.toByteArray();
    }
}
