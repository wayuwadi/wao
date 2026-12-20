package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.dto.ImageItemDto;
import cn.wayuwa.wao.mapper.ConversationMapper.Binary;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 将当前成员有权访问的聊天图片附件独立物化为 WAO 图床实体，供待办与小记持久引用。
 */
@Service
public class ConversationImageMaterializeService {
    private static final int MAX_BATCH_SIZE = 50;
    private static final int MAX_ATTACHMENT_IDX = 10_000;
    private static final int[] RESIZE_EDGES = {2048, 1600, 1280, 1024};
    private static final Set<String> ALLOWED_IMAGE_TYPES =
            Set.of("image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp");
    private static final Set<String> RESIZABLE_TYPES =
            Set.of("image/png", "image/jpeg", "image/bmp");

    public record AttachmentRef(long seq, int idx) {}

    public record MaterializedImage(long seq, int idx, String id, String url, String previewUrl, String name) {}

    private final ConversationService conversations;
    private final ImageService images;
    private final NoteAssetPrivacyService noteAssets;

    @Autowired
    public ConversationImageMaterializeService(
            ConversationService conversations,
            ImageService images,
            @Autowired(required = false) NoteAssetPrivacyService noteAssets) {
        this.conversations = conversations;
        this.images = images;
        this.noteAssets = noteAssets;
    }

    @Transactional
    public List<MaterializedImage> materialize(
            String memberId, String roomId, String rawTarget, List<AttachmentRef> attachments) {
        String target = rawTarget == null ? "" : rawTarget.trim().toLowerCase(Locale.ROOT);
        if (!"todo".equals(target) && !"note".equals(target)) {
            throw new BadRequestException("无效的转存目标");
        }
        if (attachments == null || attachments.isEmpty()) {
            throw new BadRequestException("缺少待转存的聊天图片");
        }
        if (attachments.size() > MAX_BATCH_SIZE) {
            throw new BadRequestException("单次最多转存 " + MAX_BATCH_SIZE + " 张图片");
        }

        Map<String, AttachmentRef> unique = new LinkedHashMap<>();
        for (AttachmentRef ref : attachments) {
            if (ref == null || ref.seq() <= 0 || ref.idx() < 0 || ref.idx() > MAX_ATTACHMENT_IDX) {
                throw new BadRequestException("无效的附件序号");
            }
            unique.putIfAbsent(ref.seq() + ":" + ref.idx(), ref);
        }

        String source = "note".equals(target) ? ImageService.CHAT_NOTE_SOURCE : ImageService.CHAT_TODO_SOURCE;
        List<MaterializedImage> result = new ArrayList<>(unique.size());
        for (AttachmentRef ref : unique.values()) {
            Binary binary = conversations.file(memberId, roomId, ref.seq(), ref.idx());
            byte[] payload = binary.payload();
            String mediaType = resolveImageMediaType(binary.mediaType(), payload);
            if (payload.length > ImageService.MAX_BYTES) {
                ImageService.Preview shrunk = shrinkToLimit(mediaType, payload);
                payload = shrunk.content();
                mediaType = shrunk.contentType();
            }
            ImageItemDto stored = images.store(payload, mediaType, binary.fileName(), source, false);
            if (noteAssets != null) {
                if ("note".equals(target)) {
                    noteAssets.personalUpload("images", stored.id(), memberId);
                } else {
                    List<String> recipients = conversations.resolveShareableParticipants(memberId, roomId, List.of(ref.seq()));
                    if (recipients == null || recipients.isEmpty()) {
                        recipients = List.of(memberId);
                    }
                    noteAssets.grantMembersAccess("images", stored.id(), recipients);
                }
            }
            result.add(new MaterializedImage(
                    ref.seq(), ref.idx(), stored.id(), stored.url(), stored.previewUrl(), stored.name()));
        }
        return result;
    }

    private static ImageService.Preview shrinkToLimit(String mediaType, byte[] payload) {
        if (RESIZABLE_TYPES.contains(mediaType)) {
            for (int edge : RESIZE_EDGES) {
                ImageService.Preview resized = ResourceImagePreview.create(mediaType, payload, edge);
                if (resized.content() != null
                        && resized.content().length > 0
                        && resized.content().length <= ImageService.MAX_BYTES) {
                    return resized;
                }
            }
        }
        throw new BadRequestException("图片超过 10MB，暂无法独立转存");
    }

    static String resolveImageMediaType(String declaredType, byte[] payload) {
        if (payload == null || payload.length == 0) {
            throw new BadRequestException("仅支持转存图片附件");
        }
        if (declaredType != null) {
            String normalized = declaredType.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
            if (ALLOWED_IMAGE_TYPES.contains(normalized)) {
                return normalized;
            }
        }
        String sniffed = sniffImageMediaType(payload);
        if (sniffed != null) {
            return sniffed;
        }
        throw new BadRequestException("仅支持转存图片附件");
    }

    private static String sniffImageMediaType(byte[] bytes) {
        if (bytes.length >= 8
                && (bytes[0] & 0xFF) == 0x89
                && bytes[1] == 0x50
                && bytes[2] == 0x4E
                && bytes[3] == 0x47
                && bytes[4] == 0x0D
                && bytes[5] == 0x0A
                && bytes[6] == 0x1A
                && bytes[7] == 0x0A) {
            return "image/png";
        }
        if (bytes.length >= 3
                && (bytes[0] & 0xFF) == 0xFF
                && (bytes[1] & 0xFF) == 0xD8
                && (bytes[2] & 0xFF) == 0xFF) {
            return "image/jpeg";
        }
        if (bytes.length >= 6
                && bytes[0] == 'G'
                && bytes[1] == 'I'
                && bytes[2] == 'F'
                && bytes[3] == '8'
                && (bytes[4] == '7' || bytes[4] == '9')
                && bytes[5] == 'a') {
            return "image/gif";
        }
        if (bytes.length >= 12
                && bytes[0] == 'R'
                && bytes[1] == 'I'
                && bytes[2] == 'F'
                && bytes[3] == 'F'
                && bytes[8] == 'W'
                && bytes[9] == 'E'
                && bytes[10] == 'B'
                && bytes[11] == 'P') {
            return "image/webp";
        }
        if (bytes.length >= 2 && bytes[0] == 'B' && bytes[1] == 'M') {
            return "image/bmp";
        }
        return null;
    }
}
