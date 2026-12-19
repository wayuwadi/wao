package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.controller.ConversationController.Selection;
import cn.wayuwa.wao.mapper.ConversationMapper.Message;
import cn.wayuwa.wao.service.AiAssistantService;
import cn.wayuwa.wao.service.ConversationCallService;
import cn.wayuwa.wao.service.ConversationPresence;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.Page;
import jakarta.servlet.http.HttpServletRequest;
import java.util.List;
import org.junit.jupiter.api.Test;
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
        assertThat(controller.list(request).data().onlineByMember()).containsEntry("peer", true);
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
        assertThat(dl.getBody()).containsExactly(2);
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
        assertThat(response.getBody()).isSameAs(bytes);
    }

    @Test void thumbnailsUseMemberCheckedBytesAndLeaveDownloadsIntact() throws Exception {
        var image = new java.awt.image.BufferedImage(1800, 1200, java.awt.image.BufferedImage.TYPE_INT_RGB);
        var pixels = ((java.awt.image.DataBufferInt) image.getRaster().getDataBuffer()).getData();
        var random = new java.util.Random(42);
        for (int i = 0; i < pixels.length; i++) pixels[i] = random.nextInt();
        var out = new java.io.ByteArrayOutputStream();
        javax.imageio.ImageIO.write(image, "jpeg", out);
        var original = out.toByteArray();
        var file = new cn.wayuwa.wao.mapper.ConversationMapper.Binary("photo.jpg", "image/jpeg", original);
        when(current.id(request)).thenReturn("me");
        when(rooms.file("me", "r", 9L, 0)).thenReturn(file).thenThrow(new NotFoundException("已撤回"));
        when(rooms.file("me", "r", 9L, 1)).thenReturn(file);
        var preview = controller.download(request, "r", 9L, true);
        assertThat(preview.getHeaders().getCacheControl()).isEqualTo("no-store");
        assertThat(preview.getBody().length).isLessThan(original.length);
        assertThat(javax.imageio.ImageIO.read(new java.io.ByteArrayInputStream(preview.getBody())).getWidth()).isEqualTo(768);
        assertThatThrownBy(() -> controller.download(request, "r", 9L, true)).isInstanceOf(NotFoundException.class);
        assertThat(controller.downloadExtra(request, "r", 9L, 1, true).getBody()).isEqualTo(preview.getBody());
        assertThat(controller.downloadExtra(request, "r", 9L, 1, false).getBody()).isEqualTo(original);
    }
}
