package cn.wayuwa.wao.service;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.domain.KbEntity;
import java.util.HashMap;
import java.util.function.BiPredicate;
import cn.wayuwa.wao.mapper.KbMapper;
import java.util.Objects;
import java.util.function.Supplier;
import org.springframework.stereotype.Service;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

/** One authorization policy for HTTP, workspace tokens and member-bound background reads. */
@Service
public class KnowledgeAccessService {
    private final KbMapper kbs;
    private final CurrentMember members;
    private static final ThreadLocal<String> ACTOR = new ThreadLocal<>();

    public KnowledgeAccessService(KbMapper kbs, CurrentMember members) {
        this.kbs = kbs;
        this.members = members;
    }

    // 旧令牌即使授权所有知识库，也不能借原归档库读取私聊。仅在本次工具调用中缓存判断。
    private static final ThreadLocal<WorkspaceScope> WORKSPACE = new ThreadLocal<>();

    private static final class WorkspaceScope {
        private String excluded;
        boolean excludes(String id, KbMapper kbs) {
            if (excluded == null) excluded = Objects.toString(kbs.conversationArchiveId(), "");
            return excluded.equals(id);
        }
    }

    static <T> T asWorkspaceMember(String member, Supplier<T> action) {
        if (WORKSPACE.get() != null) return asMember(member, action);
        WORKSPACE.set(new WorkspaceScope());
        try { return asMember(member, action); }
        finally { WORKSPACE.remove(); }
    }

    public static <T> T asMember(String member, Supplier<T> action) {
        String previous = ACTOR.get();
        ACTOR.set(member == null ? "" : member);
        try { return action.get(); }
        finally { if (previous == null) ACTOR.remove(); else ACTOR.set(previous); }
    }

    public String actor() {
        if (ACTOR.get() != null) return ACTOR.get();
        if (NoteAiManagedService.actor() != null) return NoteAiManagedService.actor();
        var attributes = RequestContextHolder.getRequestAttributes();
        return attributes instanceof ServletRequestAttributes request ? members.id(request.getRequest()) : null;
    }

    /** Whether the current thread overrides the HTTP request's session member (e.g. asMember or AI worker). */
    public static boolean hasExplicitActor() {
        return ACTOR.get() != null || NoteAiManagedService.actor() != null;
    }

    /** Only trusted in-process jobs without a request or delegated member are system calls. */
    public boolean systemCall() {
        return ACTOR.get() == null && NoteAiManagedService.actor() == null
                && RequestContextHolder.getRequestAttributes() == null;
    }

    public boolean visible(KbEntity kb, String member) {
        if (kb == null || member == null || member.isBlank()) return false;
        // Notes have their own author-level behavior; they are not a user-created knowledge base.
        if (isNotes(kb)) return true;
        var workspace = WORKSPACE.get();
        if (workspace != null && workspace.excludes(kb.getId(), kbs)) return false;
        return Objects.equals(member, kb.getOwnerId()) || "成员可编辑".equals(kb.getPerm())
                || ("双人:" + member).equals(kb.getPerm());
    }

    static boolean isNotes(KbEntity kb) {
        return kb != null && (Boolean.TRUE.equals(kb.getNotes()) || KnowledgeService.NOTES_KB_ID.equals(kb.getId()));
    }

    /** 小记容器只提供入口，系统来源和普通小记都按真实作者授权。 */
    public boolean documentVisible(KbEntity kb, String author, String member) {
        return visible(kb, member) && (!isNotes(kb) || member.equals(author));
    }

    public boolean documentVisible(DocEntity doc, String member) {
        return doc != null && documentVisible(kbs.selectById(doc.getKbId()), doc.getAuthorId(), member);
    }

    public boolean documentVisible(DocEntity doc) {
        return systemCall() || documentVisible(doc, actor());
    }

    /** 仅在一次查询内复用库元数据，不能缓存首篇小记的授权结果。 */
    public BiPredicate<String, String> documentFilter() {
        if (systemCall()) return (kbId, author) -> true;
        String member = actor();
        var libraries = new HashMap<String, KbEntity>();
        return (kbId, author) -> documentVisible(libraries.computeIfAbsent(kbId, kbs::selectById), author, member);
    }

    public void requireDocument(DocEntity doc) {
        if (doc == null || !documentVisible(doc)) throw new NotFoundException("文档不存在或无权访问");
    }

    public boolean visible(String kbId, String member) { return kbId != null && visible(kbs.selectById(kbId), member); }
    public boolean visible(KbEntity kb) { return systemCall() || visible(kb, actor()); }
    public boolean visible(String kbId) { return systemCall() || visible(kbId, actor()); }

    /** 校验成员是否具备在指定知识库创建/编辑/移动文档的权限（排除小记与已删除知识库）。 */
    public boolean canEdit(KbEntity kb, String member) {
        if (kb == null || kb.getDeletedAt() != null || isNotes(kb) || member == null || member.isBlank()) return false;
        var workspace = WORKSPACE.get();
        if (workspace != null && workspace.excludes(kb.getId(), kbs)) return false;
        return Objects.equals(member, kb.getOwnerId())
                || "成员可编辑".equals(kb.getPerm())
                || ("双人:" + member).equals(kb.getPerm());
    }

    public boolean canEdit(KbEntity kb) {
        if (kb == null || kb.getDeletedAt() != null || isNotes(kb)) return false;
        return systemCall() || canEdit(kb, actor());
    }

    public void requireEditable(KbEntity kb, String forbiddenMessage) {
        if (systemCall()) return;
        if (kb == null || kb.getDeletedAt() != null || !visible(kb)) {
            throw new NotFoundException("知识库不存在或无权访问");
        }
        if (!canEdit(kb)) {
            throw new cn.wayuwa.wao.common.ForbiddenException(forbiddenMessage);
        }
    }

    public void require(String kbId) {
        if (!visible(kbId)) throw new NotFoundException("知识库不存在或无权访问");
    }

    public void require(String kbId, String member) {
        if (!visible(kbId, member)) throw new NotFoundException("知识库不存在或无权访问");
    }

    public void requireOwner(KbEntity kb) {
        if (!systemCall() && (kb == null || actor() == null || !actor().equals(kb.getOwnerId())))
            throw new NotFoundException("知识库不存在或无权管理");
    }
}
