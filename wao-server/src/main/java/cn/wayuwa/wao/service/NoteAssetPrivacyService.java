package cn.wayuwa.wao.service;

import cn.wayuwa.wao.dto.DocDto;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

/** 文档与小记素材的持久私有标记，移除引用不会重新公开。 */
@Service
public class NoteAssetPrivacyService {
    public static final String VERIFIED_ASSETS_REQUEST_ATTR = "wao.verified-note-assets";

    public record AssetRef(String type, String id) {}

    @org.springframework.beans.factory.annotation.Autowired
    private KnowledgeAccessService knowledgeAccess;

    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private static final Pattern ASSET = Pattern.compile("/api/(images|files)/([A-Za-z0-9_-]{1,64})/");

    public NoteAssetPrivacyService(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    /** 仅在未切换显式身份的同一 HTTP 请求内复用已通过的素材鉴权结果。 */
    public static boolean isRequestAssetVerified(String type, String id) {
        if (type == null || id == null || KnowledgeAccessService.hasExplicitActor()) return false;
        var attributes = RequestContextHolder.getRequestAttributes();
        return attributes instanceof ServletRequestAttributes servlet
                && isRequestAssetVerified(servlet.getRequest(), type, id);
    }

    public static boolean isRequestAssetVerified(HttpServletRequest request, String type, String id) {
        if (request == null || type == null || id == null || KnowledgeAccessService.hasExplicitActor()) return false;
        Object attr = request.getAttribute(VERIFIED_ASSETS_REQUEST_ATTR);
        return attr instanceof Set<?> verified && verified.contains(type + ":" + id);
    }

    @SuppressWarnings("unchecked")
    public static void markRequestAssetVerified(HttpServletRequest request, String type, String id) {
        if (request == null || type == null || id == null) return;
        Object attr = request.getAttribute(VERIFIED_ASSETS_REQUEST_ATTR);
        Set<String> verified;
        if (attr instanceof Set<?>) {
            verified = (Set<String>) attr;
        } else {
            verified = new HashSet<>();
            request.setAttribute(VERIFIED_ASSETS_REQUEST_ATTR, verified);
        }
        verified.add(type + ":" + id);
    }

    /** 从文档正文各投影字段中提取去重后的图片/文件引用。 */
    public static Set<AssetRef> extractAssetRefs(String... texts) {
        Set<AssetRef> refs = new LinkedHashSet<>();
        if (texts == null) return refs;
        for (String text : texts) {
            if (text == null || text.isEmpty() || !text.contains("/api/")) continue;
            var matcher = ASSET.matcher(text);
            while (matcher.find()) {
                refs.add(new AssetRef(matcher.group(1), matcher.group(2)));
            }
        }
        return refs;
    }

    /** A login alone does not grant access to a private knowledge-base attachment. */
    public boolean canRead(String type, String id) {
        if (knowledgeAccess == null || knowledgeAccess.systemCall()) return true;
        var references = jdbc.queryForList(
                "SELECT d.kb_id, d.author_id, d.deleted_at FROM doc_asset_ref r "
                        + "JOIN doc d ON d.id = r.doc_id WHERE r.asset_type = ? AND r.asset_id = ?",
                type, id);
        if (references.isEmpty()) {
            var owners = jdbc.queryForList("SELECT member_id FROM member_note_asset WHERE asset_type=? AND asset_id=?",
                    String.class, type, id);
            String member = knowledgeAccess.actor();
            return owners.isEmpty() || (member != null && !member.isBlank() && owners.contains(member));
        }
        var visible = knowledgeAccess.documentFilter();
        return references.stream().anyMatch(row -> row.get("deleted_at") == null
                && visible.test((String) row.get("kb_id"), (String) row.get("author_id")));
    }

    public void requireRead(String type, String id) {
        if (isRequestAssetVerified(type, id)) return;
        if (!canRead(type, id)) throw new cn.wayuwa.wao.common.NotFoundException("资源不存在或无权访问");
        if (!KnowledgeAccessService.hasExplicitActor()
                && RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes servlet) {
            markRequestAssetVerified(servlet.getRequest(), type, id);
        }
    }

    /** Validate before persistence: writing a guessed resource URL must not grant access to it. */
    public void requireReferencedAccess(Object content) {
        if (knowledgeAccess == null || knowledgeAccess.systemCall()) return;
        var matcher = ASSET.matcher(json.valueToTree(content).toString());
        var checked = new HashSet<String>();
        while (matcher.find()) if (checked.add(matcher.group(1) + ":" + matcher.group(2)))
            requireRead(matcher.group(1), matcher.group(2));
    }

    /** Batch filtering for resource lists: join doc_asset_ref instead of scanning doc LONGTEXT columns. */
    public Set<String> hiddenAssets(String type) {
        if (knowledgeAccess == null || knowledgeAccess.systemCall()) return Set.of();
        var referenced = new HashSet<String>();
        var allowed = new HashSet<String>();
        var canSee = knowledgeAccess.documentFilter();
        for (var row : jdbc.queryForList(
                "SELECT r.asset_id, d.kb_id, d.author_id, d.deleted_at FROM doc_asset_ref r "
                        + "JOIN doc d ON d.id = r.doc_id WHERE r.asset_type = ?",
                type)) {
            String assetId = (String) row.get("asset_id");
            referenced.add(assetId);
            if (row.get("deleted_at") == null
                    && canSee.test((String) row.get("kb_id"), (String) row.get("author_id"))) {
                allowed.add(assetId);
            }
        }
        String member = knowledgeAccess.actor();
        var orphaned = new HashSet<String>();
        for (var row : jdbc.queryForList("SELECT asset_id, member_id FROM member_note_asset WHERE asset_type=?", type)) {
            String id = (String) row.get("asset_id");
            if (referenced.contains(id)) continue;
            orphaned.add(id);
            if (member != null && !member.isBlank() && member.equals(row.get("member_id"))) allowed.add(id);
        }
        referenced.addAll(orphaned);
        referenced.removeAll(allowed);
        return referenced;
    }

    /** 第二张图入库前识别持久阶段归属，避免产生短暂可匿名访问的图片。 */
    public boolean thinkingImageRun(String runId) {
        return jdbc.queryForObject("SELECT COUNT(*) FROM note_ai_stage_attempt WHERE stage='thinking' AND job_id=?",
                Integer.class, runId) > 0;
    }

    /** 同步文档/小记的素材反向索引，并持久化新增引用的私有标记（移除引用不会撤销私有标记）。 */
    public void syncDocAssetRefs(String docId, String kbId, String authorId,
            String contentMarkdown, String contentJson, String blocksJson) {
        Set<AssetRef> refs = extractAssetRefs(contentMarkdown, contentJson, blocksJson);
        if (docId != null && !docId.isBlank()) {
            jdbc.update("DELETE FROM doc_asset_ref WHERE doc_id = ?", docId);
            if (!refs.isEmpty()) {
                jdbc.batchUpdate(
                        "INSERT IGNORE INTO doc_asset_ref (asset_type, asset_id, doc_id) VALUES (?, ?, ?)",
                        refs.stream().map(ref -> new Object[]{ref.type(), ref.id(), docId}).toList());
            }
        }
        for (AssetRef ref : refs) {
            if (KnowledgeService.NOTES_KB_ID.equals(kbId)) personalUpload(ref.type(), ref.id(), authorId);
            else mark(ref.type(), ref.id());
        }
    }

    /** 物理清理文档时删除对应反向索引行；软删除保留行，由 JOIN doc 的 deleted_at 过滤。 */
    public void deleteDocAssetRefs(String docId) {
        if (docId == null || docId.isBlank()) return;
        jdbc.update("DELETE FROM doc_asset_ref WHERE doc_id = ?", docId);
    }

    public void deleteDocAssetRefsByFolder(String folderId) {
        if (folderId == null || folderId.isBlank()) return;
        jdbc.update("DELETE FROM doc_asset_ref WHERE doc_id IN (SELECT id FROM doc WHERE folder_id = ?)", folderId);
    }

    public void deleteDocAssetRefsByKb(String kbId) {
        if (kbId == null || kbId.isBlank()) return;
        jdbc.update("DELETE FROM doc_asset_ref WHERE doc_id IN (SELECT id FROM doc WHERE kb_id = ?)", kbId);
    }

    /** 保存小记时同步正文中的图片及附件索引并标为私有。 */
    public void saved(DocDto doc) {
        String serialized = json.valueToTree(java.util.Arrays.asList(doc.content(), doc.blocks())).toString();
        syncDocAssetRefs(doc.id(), doc.kbId(), doc.author(), serialized, null, null);
    }

    /** 判断素材是否源自小记或文档；数据库异常直接失败，不回落到匿名公开。 */
    public boolean isPrivate(String type, String id) {
        if (!type.equals("images") && !type.equals("files")) return false;
        if (jdbc.queryForObject("SELECT COUNT(*) FROM private_note_asset WHERE asset_type=? AND asset_id=?",
                Integer.class, type, id) > 0) return true;
        // 未保存的图文草稿以及旧原文也属于私有内容。
        boolean found = type.equals("images") && jdbc.queryForObject(
                "SELECT COUNT(*) FROM image_blob WHERE id=? AND (source LIKE '小记%' OR source LIKE '文档%')",
                Integer.class, id) > 0;
        if (!found && type.equals("images")) found = jdbc.queryForObject(
                "SELECT COUNT(*) FROM image_blob i WHERE i.id=? AND ("
                        + "EXISTS(SELECT 1 FROM note_ai_workflow w WHERE i.source=CONCAT('文章总览图 · ',w.image_run_id)) "
                        + "OR EXISTS(SELECT 1 FROM note_ai_transformation t WHERE i.source=CONCAT('文章总览图 · ',t.task_id)))",
                Integer.class, id) > 0;
        if (!found) found = jdbc.queryForObject(
                "SELECT COUNT(*) FROM note_source_asset_ref WHERE asset_type IN (?,?) AND asset_id=?",
                Integer.class, type, type.equals("images") ? "image" : "file", id) > 0;
        if (!found) found = jdbc.queryForObject(
                "SELECT COUNT(*) FROM doc_asset_ref WHERE asset_type=? AND asset_id=?",
                Integer.class, type, id) > 0;
        if (found) mark(type, id);
        return found;
    }

    private void mark(String type, String id) {
        jdbc.update("INSERT IGNORE INTO private_note_asset(asset_type,asset_id) VALUES (?,?)", type, id);
    }

    /** 上传私人小记附件时立即标记，保存正文之前也不允许匿名读取。 */
    public void privateUpload(String type, String id) {
        if (!type.equals("images") && !type.equals("files")) throw new IllegalArgumentException("素材类型无效");
        mark(type, id);
    }

    /** 尚未保存到文档或已移除引用的素材不能退回到全员可读。 */
    public void personalUpload(String type, String id, String member) {
        privateUpload(type, id);
        jdbc.update("INSERT IGNORE INTO member_note_asset(asset_type,asset_id,member_id) VALUES (?,?,?)",
                type, id, member == null ? "" : member);
    }

    /** 为指定成员集合授予私有素材可读权限（如聊天转待办的图片/附件仅向来源会话参与成员开放）。 */
    public void grantMembersAccess(String type, String id, java.util.Collection<String> memberIds) {
        privateUpload(type, id);
        if (memberIds == null || memberIds.isEmpty()) return;
        for (String member : memberIds) {
            if (member == null || member.isBlank()) continue;
            jdbc.update("INSERT IGNORE INTO member_note_asset(asset_type,asset_id,member_id) VALUES (?,?,?)",
                    type, id, member.trim());
        }
    }

    /**
     * 为共享待办中引用的私有图片/文件补齐成员可读权限。
     *
     * <p>严格遵守隐私边界：不改动任何已关联到文档/小记（{@code doc_asset_ref}）的素材 ACL，
     * 且仅在当前操作人本人已拥有该私有素材访问权（或尚未绑定个人归属）时才扩展给共享待办成员。
     */
    public void grantTaskSharedAssets(String actor, java.util.Collection<String> memberIds, Object... contents) {
        if (memberIds == null || memberIds.isEmpty() || contents == null || contents.length == 0) return;
        Set<AssetRef> refs = new LinkedHashSet<>();
        for (Object content : contents) {
            if (content == null) continue;
            String text = content instanceof String s ? s : json.valueToTree(content).toString();
            refs.addAll(extractAssetRefs(text));
        }
        if (refs.isEmpty()) return;
        for (AssetRef ref : refs) {
            Integer priv = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM private_note_asset WHERE asset_type=? AND asset_id=?",
                    Integer.class, ref.type(), ref.id());
            if (priv == null || priv == 0) continue;
            Integer docRefs = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM doc_asset_ref WHERE asset_type=? AND asset_id=?",
                    Integer.class, ref.type(), ref.id());
            if (docRefs != null && docRefs > 0) continue;
            var owners = jdbc.queryForList(
                    "SELECT member_id FROM member_note_asset WHERE asset_type=? AND asset_id=?",
                    String.class, ref.type(), ref.id());
            if (!owners.isEmpty() && (actor == null || actor.isBlank() || !owners.contains(actor))) continue;
            grantMembersAccess(ref.type(), ref.id(), memberIds);
        }
    }

    /** 移入回收站时撤销所有分享；恢复小记不会恢复旧的公开权限。 */
    public void deleted(String docId) {
        jdbc.update("UPDATE note_public_share SET revoked_at=COALESCE(revoked_at,UTC_TIMESTAMP(6)) WHERE doc_id=?", docId);
    }
}
