package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.DrawingFileEntity;
import cn.wayuwa.wao.domain.DrawingFileVersionEntity;
import cn.wayuwa.wao.dto.CreateDrawingFileRequest;
import cn.wayuwa.wao.dto.DrawingFileDto;
import cn.wayuwa.wao.dto.DrawingFileSummaryDto;
import cn.wayuwa.wao.dto.DrawingFileVersionDto;
import cn.wayuwa.wao.dto.RenameDrawingFileRequest;
import cn.wayuwa.wao.dto.SaveDrawingFileRequest;
import cn.wayuwa.wao.dto.TrashEntryDto;
import cn.wayuwa.wao.mapper.DrawingFileMapper;
import cn.wayuwa.wao.mapper.DrawingPublicShareMapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.time.LocalDateTime;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/** 按成员归属管理 Excalidraw 草图文件。 */
@Service
public class DrawingFileService {
    @org.springframework.beans.factory.annotation.Autowired
    private KnowledgeAccessService knowledgeAccess;

    @org.springframework.beans.factory.annotation.Autowired
    private cn.wayuwa.wao.mapper.DrawingGroupMapper groups;

    @org.springframework.beans.factory.annotation.Autowired
    private DrawingPublicShareMapper publicShares;

    @org.springframework.beans.factory.annotation.Autowired
    @org.springframework.context.annotation.Lazy
    private KnowledgeService knowledge;

    public static final String DEFAULT_TITLE = "未命名草图";
    public static final String EMPTY_SCENE = "{\"type\":\"excalidraw\",\"version\":2,\"source\":\"https://wao.wayuwa.cn\",\"elements\":[],\"appState\":{},\"files\":{}}";
    private static final java.util.Set<String> RESERVED_GROUP_IDS =
            java.util.Set.of("__all__", "__ungrouped__");

    private final DrawingFileMapper mapper;
    private final ObjectMapper json;

    public DrawingFileService(DrawingFileMapper mapper, ObjectMapper json) {
        this.mapper = mapper;
        this.json = json;
    }

    /** 列出当前成员的草图元数据，不读取大体积场景。 */
    public List<DrawingFileSummaryDto> list(String memberId) {
        return mapper.listOwned(memberId).stream()
                .filter(file -> file.getKbId() == null || knowledgeAccess == null || knowledgeAccess.visible(file.getKbId(), memberId))
                .map(this::summary).toList();
    }

    /** 原子新建当前成员的草图，支持用同一次请求标识安全重试。 */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public DrawingFileDto create(CreateDrawingFileRequest request, String memberId) {
        String requestId = request == null ? null : request.requestId();
        String id = "dr" + (requestId == null ? UUID.randomUUID() :
                UUID.nameUUIDFromBytes((memberId + ":drawing:" + requestId).getBytes(StandardCharsets.UTF_8)))
                .toString().replace("-", "").substring(0, 28);
        if (requestId != null && mapper.selectById(id) != null) return get(id, memberId);
        String groupId = request == null ? null : request.groupId();
        if (groupId != null && !groupId.isBlank() && groups.owned(groupId, memberId) == 0) throw new NotFoundException("分组不存在");
        String initialScene = request == null ? null : request.sceneJson();
        if (initialScene != null) validateScene(initialScene);
        LocalDateTime now = LocalDateTime.now();
        DrawingFileEntity entity = new DrawingFileEntity();
        entity.setId(id);
        entity.setOwnerMemberId(memberId);
        entity.setTitle(normalizeTitle(request == null ? null : request.title(), true));
        entity.setSceneJson(initialScene == null ? EMPTY_SCENE : initialScene);
        entity.setRevision(1);
        entity.setCreatedAt(now);
        entity.setUpdatedAt(now);
        try {
            mapper.insert(entity);
        } catch (org.springframework.dao.DuplicateKeyException error) {
            if (requestId == null) throw error;
            return get(id, memberId);
        }
        if (groupId != null && !groupId.isBlank()) groups.assign(memberId, entity.getId(), groupId);
        if (initialScene != null) recordVersion(entity);
        return dto(entity, memberId);
    }

    @Transactional(isolation = Isolation.READ_COMMITTED)
    public cn.wayuwa.wao.dto.DocDto collect(String id, String memberId, String kbId, String folderId, int revision) {
        var file = mapper.lockOwnedForCollection(id, memberId);
        if (file == null) throw notFound();
        return KnowledgeAccessService.asMember(memberId,
                () -> knowledge.collectDrawing(file, memberId, kbId, folderId, revision));
    }

    public void linkDocument(String id, String docId, String memberId) {
        if (mapper.linkDocument(id, docId, memberId) != 1) throw new BadRequestException("关联知识库画板失败");
    }

    /** 读取当前成员的一份草图；他人文件按不存在处理。 */
    public DrawingFileDto get(String id, String memberId) {
        return dto(required(id, memberId), memberId);
    }

    public DrawingFileDto get(String id, String memberId, int knownRevision) {
        DrawingFileEntity file = mapper.findOwnedAtRevision(id, memberId, knownRevision);
        if (file == null && knowledgeAccess != null) file = mapper.findKnowledgeAtRevision(id, knownRevision);
        return dto(requireAccessible(file, memberId), memberId);
    }

    /**
     * 使用乐观版本保存画布；旧版本不得覆盖其它页面已保存的新内容。
     *
     * @return 保存后的新版本快照
     */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public DrawingFileDto save(String id, SaveDrawingFileRequest request, String memberId) {
        DrawingFileEntity before = required(id, memberId);
        validateScene(request.sceneJson());
        if (sameScene(before.getSceneJson(), request.sceneJson())) return dto(before, memberId);
        LocalDateTime now = LocalDateTime.now();
        int changed = mapper.saveScene(id, before.getOwnerMemberId(), request.sceneJson(), request.revision(), now);
        if (changed == 0) {
            DrawingFileEntity latest = required(id, memberId);
            if (latest == null) throw notFound();
            if (sameScene(latest.getSceneJson(), request.sceneJson())) return dto(latest, memberId);
            throw new ConflictException("草图已在其它页面被修改，当前草稿已保留，请重新加载后处理");
        }
        DrawingFileEntity saved = required(id, memberId);
        recordVersion(saved);
        return dto(saved, memberId);
    }

    /** 列出当前成员可恢复的最近三个真实内容版本。 */
    public List<DrawingFileVersionDto> versions(String id, String memberId) {
        DrawingFileEntity file = required(id, memberId);
        return mapper.listVersions(id, file.getOwnerMemberId()).stream()
                .map(version -> new DrawingFileVersionDto(version.getRevision(), version.getCreatedAt()))
                .toList();
    }

    /**
     * 把指定历史场景恢复为一个新的单调递增版本，不回退乐观锁版本号。
     *
     * @return 恢复后新生成的当前版本
     */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    public DrawingFileDto restore(String id, int historicalRevision, int expectedRevision, String memberId) {
        DrawingFileEntity file = required(id, memberId);
        DrawingFileVersionEntity historical = mapper.findVersion(id, historicalRevision, file.getOwnerMemberId());
        if (historical == null) throw new NotFoundException("草图历史版本不存在");
        return save(id, new SaveDrawingFileRequest(historical.getSceneJson(), expectedRevision), memberId);
    }

    /** 关联画板通过知识库文档改名，沿用文档权限、修订与发现更新链路。 */
    @Transactional
    public DrawingFileSummaryDto rename(String id, RenameDrawingFileRequest request, String memberId) {
        DrawingFileEntity file = required(id, memberId);
        String title = normalizeTitle(request.title(), false);
        if (file.getDocId() != null) {
            KnowledgeAccessService.asMember(memberId, () -> knowledge.updateDoc(file.getDocId(),
                    new cn.wayuwa.wao.dto.PatchDocRequest(title, null, null, null)));
        } else if (mapper.linkedDocumentCount(id) > 0) {
            throw notFound();
        }
        if (mapper.renameOwned(id, file.getOwnerMemberId(), title, LocalDateTime.now()) == 0) throw notFound();
        return summary(required(id, memberId));
    }

    /** 将当前成员的独立草图移入回收站，保留画布、版本和分组。 */
    @Transactional
    public void delete(String id, String memberId) {
        required(id, memberId);
        if (mapper.linkedDocumentCount(id) > 0) throw new BadRequestException("此画板由知识库管理，请在知识库中移入回收站");
        LocalDateTime now = LocalDateTime.now();
        if (mapper.moveToTrash(id, memberId, now) != 1) throw notFound();
        revokeShares(id, now);
    }

    void revokeShares(String id, LocalDateTime now) {
        publicShares.revokeForDrawing(id, now);
    }

    public List<TrashEntryDto> listTrash(String memberId) {
        return mapper.listTrash(memberId, LocalDateTime.now().minusDays(KnowledgeService.TRASH_DAYS)).stream()
                .map(row -> new TrashEntryDto("drawing", row.id(), row.title(),
                        row.groupName() == null ? "未分组" : row.groupName(),
                        KnowledgeService.iso(row.deletedAt()), memberId,
                        KnowledgeService.iso(row.deletedAt().plusDays(KnowledgeService.TRASH_DAYS))))
                .toList();
    }

    public void restoreTrash(String id, String memberId) {
        if (mapper.restoreTrash(id, memberId, LocalDateTime.now().minusDays(KnowledgeService.TRASH_DAYS)) != 1) {
            throw notFound();
        }
    }

    public int purgeExpiredTrash(LocalDateTime now) {
        return mapper.purgeTrash(now.minusDays(KnowledgeService.TRASH_DAYS));
    }

    /**
     * 删除当前成员的自建草图分组：在同一事务中先把组内画板移至未分组，再删除分组并清理目录排序中的分组键。
     */
    @Transactional
    public void deleteGroup(String id, String memberId) {
        String normalizedId = id == null ? "" : id.trim();
        if (normalizedId.isEmpty() || RESERVED_GROUP_IDS.contains(normalizedId)) {
            throw new BadRequestException("系统默认分组不可删除");
        }
        if (groups.owned(normalizedId, memberId) == 0) {
            throw new NotFoundException("分组不存在");
        }
        groups.unassignGroup(memberId, normalizedId);
        if (groups.deleteGroup(normalizedId, memberId) == 0) {
            throw new NotFoundException("分组不存在");
        }
        removeGroupFromDirectoryOrder(memberId, normalizedId);
    }

    private void removeGroupFromDirectoryOrder(String memberId, String groupId) {
        var saved = groups.directoryOrder(memberId);
        if (saved == null || saved.orderJson() == null || saved.orderJson().isBlank()) return;
        try {
            List<String> order = json.readValue(saved.orderJson(),
                    new com.fasterxml.jackson.core.type.TypeReference<List<String>>() {});
            String targetKey = "g:" + groupId;
            if (!order.contains(targetKey)) return;
            List<String> cleaned = order.stream().filter(item -> !targetKey.equals(item)).toList();
            groups.replaceDirectoryOrder(memberId, json.writeValueAsString(cleaned));
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("草图排序数据无法更新", e);
        }
    }

    /** 原子复制已授权的云端场景，副本属于当前成员，不关联原知识库文档。 */
    @Transactional
    public DrawingFileDto copy(String id, String memberId) {
        DrawingFileEntity source = required(id, memberId);
        DrawingFileEntity copy = new DrawingFileEntity();
        LocalDateTime now = LocalDateTime.now();
        copy.setId("dr" + UUID.randomUUID().toString().replace("-", "").substring(0, 28));
        copy.setOwnerMemberId(memberId);
        String title = source.getTitle();
        copy.setTitle(title.substring(0, Math.min(title.length(), 125)) + " 副本");
        copy.setSceneJson(source.getSceneJson());
        copy.setRevision(1);
        copy.setCreatedAt(now); copy.setUpdatedAt(now);
        mapper.insert(copy);
        if (groups != null) {
            String group = groups.groupOf(memberId, id);
            if (group != null) groups.assign(memberId, copy.getId(), group);
        }
        return dto(copy, memberId);
    }

    private DrawingFileEntity required(String id, String memberId) {
        DrawingFileEntity entity = mapper.findOwned(id, memberId);
        if (entity == null && knowledgeAccess != null) entity = mapper.findKnowledge(id);
        return requireAccessible(entity, memberId);
    }

    private DrawingFileEntity requireAccessible(DrawingFileEntity entity, String memberId) {
        if (entity == null) throw notFound();
        if (entity.getKbId() != null && knowledgeAccess != null && !knowledgeAccess.visible(entity.getKbId(), memberId)) throw notFound();
        return entity;
    }

    private String normalizeTitle(String value, boolean defaultWhenBlank) {
        String title = value == null ? "" : value.trim();
        if (title.isEmpty() && defaultWhenBlank) return DEFAULT_TITLE;
        if (title.isEmpty() || title.length() > 128) throw new BadRequestException("草图名称须为 1～128 个字符");
        return title;
    }

    private void validateScene(String sceneJson) {
        if (sceneJson.getBytes(StandardCharsets.UTF_8).length > 50_000_000) {
            throw new BadRequestException("画布内容超过 50MB");
        }
        try {
            JsonNode root = json.readTree(sceneJson);
            if (root == null || !root.isObject() || !root.path("elements").isArray()
                    || !root.path("appState").isObject()
                    || (root.has("files") && !root.path("files").isObject())) {
                throw new BadRequestException("画布内容不是完整的 Excalidraw 场景");
            }
        } catch (JsonProcessingException exception) {
            throw new BadRequestException("画布内容不是有效 JSON");
        }
    }

    private boolean sameScene(String left, String right) {
        try {
            JsonNode leftRoot = json.readTree(left);
            JsonNode rightRoot = json.readTree(right);
            return leftRoot.path("elements").equals(rightRoot.path("elements"))
                    && backgroundColor(leftRoot).equals(backgroundColor(rightRoot))
                    && normalizedFiles(leftRoot).equals(normalizedFiles(rightRoot));
        } catch (JsonProcessingException exception) {
            return false;
        }
    }

    private String backgroundColor(JsonNode root) {
        return root.path("appState").path("viewBackgroundColor").asText("#ffffff");
    }

    private JsonNode normalizedFiles(JsonNode root) {
        JsonNode files = root.path("files");
        return files.isMissingNode() ? json.createObjectNode() : files;
    }

    private void recordVersion(DrawingFileEntity saved) {
        mapper.insertVersion(saved.getId(), saved.getRevision(), saved.getSceneJson(), saved.getUpdatedAt());
        mapper.pruneVersions(saved.getId());
    }

    private DrawingFileSummaryDto summary(DrawingFileEntity entity) {
        return new DrawingFileSummaryDto(entity.getId(), entity.getTitle(), entity.getRevision(),
                entity.getCreatedAt(), entity.getUpdatedAt(), entity.getKbId(), entity.getDocId());
    }

    private DrawingFileDto dto(DrawingFileEntity entity, String memberId) {
        return new DrawingFileDto(entity.getId(), entity.getTitle(), entity.getSceneJson(), entity.getRevision(),
                entity.getCreatedAt(), entity.getUpdatedAt(), entity.getKbId(), entity.getDocId(),
                memberId.equals(entity.getOwnerMemberId()));
    }

    private NotFoundException notFound() {
        return new NotFoundException("草图文件不存在");
    }
}
