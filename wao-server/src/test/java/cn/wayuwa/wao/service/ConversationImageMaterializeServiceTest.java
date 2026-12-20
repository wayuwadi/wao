package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.ImageItemDto;
import cn.wayuwa.wao.mapper.ConversationMapper.Binary;
import cn.wayuwa.wao.service.ConversationImageMaterializeService.AttachmentRef;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import javax.imageio.ImageIO;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class ConversationImageMaterializeServiceTest {
    private static final byte[] PNG_BYTES = new byte[]{
            (byte) 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0
    };
    private static final byte[] JPEG_BYTES = new byte[]{
            (byte) 0xFF, (byte) 0xD8, (byte) 0xFF, (byte) 0xE0, 0, 16
    };

    private final ConversationService conversations = mock(ConversationService.class);
    private final ImageService images = mock(ImageService.class);
    private final NoteAssetPrivacyService privacy = mock(NoteAssetPrivacyService.class);
    private final ConversationImageMaterializeService service =
            new ConversationImageMaterializeService(conversations, images, privacy);

    private static ImageItemDto imageDto(String id, String name, String source) {
        return new ImageItemDto(
                id, name, "1 KB", "刚刚", source,
                "/api/images/" + id + "/raw", "#E8ECFA", "#DDE3F6",
                null, 12L, "image/png", "2026-12-20T18:00:00",
                "/api/images/" + id + "/preview");
    }

    @Test
    void materializesUniqueAttachmentsInOrderForNoteWithPersonalPrivacy() {
        when(conversations.file("me", "room1", 10L, 0))
                .thenReturn(new Binary("image.png", "image/png", PNG_BYTES));
        when(conversations.file("me", "room1", 10L, 1))
                .thenReturn(new Binary("photo.jpg", "image/jpeg", JPEG_BYTES));
        when(images.store(PNG_BYTES, "image/png", "image.png", ImageService.CHAT_NOTE_SOURCE, false))
                .thenReturn(imageDto("img-1", "image.png", ImageService.CHAT_NOTE_SOURCE));
        when(images.store(JPEG_BYTES, "image/jpeg", "photo.jpg", ImageService.CHAT_NOTE_SOURCE, false))
                .thenReturn(imageDto("img-2", "photo.jpg", ImageService.CHAT_NOTE_SOURCE));

        var result = service.materialize("me", "room1", "NOTE", List.of(
                new AttachmentRef(10L, 0),
                new AttachmentRef(10L, 0),
                new AttachmentRef(10L, 1)));

        assertThat(result).hasSize(2);
        assertThat(result.get(0).id()).isEqualTo("img-1");
        assertThat(result.get(0).url()).isEqualTo("/api/images/img-1/raw");
        assertThat(result.get(1).id()).isEqualTo("img-2");
        assertThat(result.get(1).idx()).isEqualTo(1);
        verify(conversations, times(1)).file("me", "room1", 10L, 0);
        verify(conversations, times(1)).file("me", "room1", 10L, 1);
        verify(privacy).personalUpload("images", "img-1", "me");
        verify(privacy).personalUpload("images", "img-2", "me");
        verify(privacy, never()).privateUpload(any(), any());
    }

    @Test
    void materializesForTodoWithSharedRoomParticipantsPrivacyAndNoDeduplication() {
        when(conversations.file("me", "room1", 12L, 0))
                .thenReturn(new Binary("image.png", "application/octet-stream", PNG_BYTES));
        when(conversations.resolveShareableParticipants("me", "room1", List.of(12L)))
                .thenReturn(List.of("me", "peer"));
        when(images.store(PNG_BYTES, "image/png", "image.png", ImageService.CHAT_TODO_SOURCE, false))
                .thenReturn(imageDto("img-todo", "image.png", ImageService.CHAT_TODO_SOURCE));

        var result = service.materialize("me", "room1", "todo", List.of(new AttachmentRef(12L, 0)));

        assertThat(result).hasSize(1);
        assertThat(result.get(0).url()).isEqualTo("/api/images/img-todo/raw");
        verify(privacy).grantMembersAccess("images", "img-todo", List.of("me", "peer"));
        verify(privacy, never()).privateUpload(any(), any());
        verify(privacy, never()).personalUpload(any(), any(), any());
    }

    @Test
    void rejectsNonImageAttachmentAndPropagatesAccessFailure() {
        byte[] pdfBytes = "%PDF-1.7\nhello".getBytes(java.nio.charset.StandardCharsets.US_ASCII);
        when(conversations.file("me", "room1", 1L, 0))
                .thenReturn(new Binary("report.pdf", "application/pdf", pdfBytes));
        assertThatThrownBy(() -> service.materialize("me", "room1", "todo", List.of(new AttachmentRef(1L, 0))))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("仅支持转存图片附件");

        byte[] svgBytes = "<svg xmlns='http://www.w3.org/2000/svg'></svg>"
                .getBytes(java.nio.charset.StandardCharsets.UTF_8);
        when(conversations.file("me", "room1", 2L, 0))
                .thenReturn(new Binary("bad.svg", "image/svg+xml", svgBytes));
        assertThatThrownBy(() -> service.materialize("me", "room1", "note", List.of(new AttachmentRef(2L, 0))))
                .isInstanceOf(BadRequestException.class);

        when(conversations.file("me", "room1", 3L, 0))
                .thenThrow(new NotFoundException("附件不可用"));
        assertThatThrownBy(() -> service.materialize("me", "room1", "note", List.of(new AttachmentRef(3L, 0))))
                .isInstanceOf(NotFoundException.class);
        verify(images, never()).store(any(), any(), any(), any(), eq(false));
    }

    @Test
    void validatesTargetBatchSizeAndIndices() {
        assertThatThrownBy(() -> service.materialize("me", "room1", "orca", List.of(new AttachmentRef(1L, 0))))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.materialize("me", "room1", "todo", List.of()))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.materialize("me", "room1", "todo", List.of(new AttachmentRef(0L, 0))))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> service.materialize("me", "room1", "todo", List.of(new AttachmentRef(1L, -1))))
                .isInstanceOf(BadRequestException.class);
        List<AttachmentRef> tooMany = new ArrayList<>();
        for (int i = 1; i <= 51; i++) tooMany.add(new AttachmentRef(i, 0));
        assertThatThrownBy(() -> service.materialize("me", "room1", "todo", tooMany))
                .isInstanceOf(BadRequestException.class);
    }

    @Test
    void resizesOversizedRasterImageWithinLimitAndRejectsUnshrinkableNonRaster() throws Exception {
        byte[] oversizedJpeg = oversizedJpeg();
        assertThat(oversizedJpeg.length).isGreaterThan((int) ImageService.MAX_BYTES);
        when(conversations.file("me", "room1", 20L, 0))
                .thenReturn(new Binary("huge.jpg", "image/jpeg", oversizedJpeg));
        when(images.store(any(), any(), eq("huge.jpg"), eq(ImageService.CHAT_TODO_SOURCE), eq(false)))
                .thenReturn(imageDto("img-shrunk", "huge.jpg", ImageService.CHAT_TODO_SOURCE));

        var result = service.materialize("me", "room1", "todo", List.of(new AttachmentRef(20L, 0)));
        assertThat(result).hasSize(1);
        ArgumentCaptor<byte[]> bytesCaptor = ArgumentCaptor.forClass(byte[].class);
        verify(images).store(bytesCaptor.capture(), eq("image/jpeg"), eq("huge.jpg"), eq(ImageService.CHAT_TODO_SOURCE), eq(false));
        assertThat(bytesCaptor.getValue().length).isLessThanOrEqualTo((int) ImageService.MAX_BYTES);

        byte[] hugeWebp = new byte[(int) ImageService.MAX_BYTES + 1024];
        System.arraycopy(new byte[]{'R', 'I', 'F', 'F', 0, 0, 0, 0, 'W', 'E', 'B', 'P'}, 0, hugeWebp, 0, 12);
        when(conversations.file("me", "room1", 21L, 0))
                .thenReturn(new Binary("huge.webp", "image/webp", hugeWebp));
        assertThatThrownBy(() -> service.materialize("me", "room1", "note", List.of(new AttachmentRef(21L, 0))))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("10MB");
    }

    private static byte[] oversizedJpeg() throws Exception {
        BufferedImage img = new BufferedImage(2600, 2200, BufferedImage.TYPE_INT_RGB);
        int[] pixels = ((java.awt.image.DataBufferInt) img.getRaster().getDataBuffer()).getData();
        Random rng = new Random(12345);
        for (int i = 0; i < pixels.length; i++) pixels[i] = rng.nextInt();
        var out = new ByteArrayOutputStream();
        var writer = ImageIO.getImageWritersByMIMEType("image/jpeg").next();
        try (var ios = ImageIO.createImageOutputStream(out)) {
            writer.setOutput(ios);
            var params = writer.getDefaultWriteParam();
            params.setCompressionMode(javax.imageio.ImageWriteParam.MODE_EXPLICIT);
            params.setCompressionQuality(1.0f);
            writer.write(null, new javax.imageio.IIOImage(img, null, null), params);
        } finally {
            writer.dispose();
        }
        return out.toByteArray();
    }
}
