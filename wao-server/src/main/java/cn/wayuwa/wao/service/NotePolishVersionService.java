package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.NotePolishVersionDto;
import cn.wayuwa.wao.dto.SaveNotePolishVersionRequest;
import cn.wayuwa.wao.mapper.NotePolishVersionMapper;
import java.util.List;
import java.util.Objects;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 保存小记的原文和润色版；AI 结果不会直接覆盖用户可编辑的正文。 */
@Service
public class NotePolishVersionService {
    @org.springframework.beans.factory.annotation.Autowired(required=false)
    private NoteOriginalService originals;
    private final KnowledgeService knowledge;
    private final NotePolishVersionMapper versions;
    @org.springframework.beans.factory.annotation.Autowired
    private TextPolishJobService jobs;
    @org.springframework.beans.factory.annotation.Autowired
    private cn.wayuwa.wao.mapper.TextPolishJobMapper jobMapper;

    public NotePolishVersionService(KnowledgeService knowledge, NotePolishVersionMapper versions) {
        this.knowledge = knowledge;
        this.versions = versions;
    }

    /** 只列出当前成员的润色对照，不返回其他人的 AI 结果。 */
    public List<NotePolishVersionDto> list(String memberId) {
        if(memberId==null)throw new cn.wayuwa.wao.common.UnauthorizedException("请先登录");
        return versions.listOwned(memberId).stream()
                .map(version -> new NotePolishVersionDto(version.docId(), version.sourceMarkdown(),
                        version.polishedMarkdown())).toList();
    }

    public record ReadingVersion(String docId,Integer sourceRev,String polishedMarkdown){}
    /** 只返回仍有效的阅读结果与当前版本，单条 JOIN doc SQL 完成，不再循环调用 knowledge.getDoc()。 */
    public List<ReadingVersion> reading(String member){
        if(member==null)throw new cn.wayuwa.wao.common.UnauthorizedException("请先登录");
        return versions.listOwnedForReading(member).stream()
                .filter(row -> Boolean.TRUE.equals(row.hasContent())
                        && Objects.equals(row.sourceMarkdown(), row.contentMarkdown() == null ? "" : row.contentMarkdown()))
                .map(row -> new ReadingVersion(row.docId(), row.rev() == null ? 1 : row.rev(), row.polishedMarkdown()))
                .toList();
    }

    /** 计算小记润色版列表与阅读版接口的轻量强 ETag（纳入 memberId、polish 行数/更新时间及关联 doc.rev/updated_at/deleted_at）。 */
    public String listEtag(String memberId, boolean readingVariant) {
        if (memberId == null) throw new cn.wayuwa.wao.common.UnauthorizedException("请先登录");
        List<NotePolishVersionMapper.StampRow> rows = versions.listStampRows(memberId);
        try {
            var md = java.security.MessageDigest.getInstance("SHA-256");
            feed(md, readingVariant ? "note-polish-reading-v1" : "note-polish-list-v1");
            feed(md, memberId);
            feed(md, Integer.toString(rows == null ? 0 : rows.size()));
            if (rows != null) {
                for (NotePolishVersionMapper.StampRow row : rows) {
                    feed(md, row.docId());
                    feed(md, row.polishUpdatedAt() == null ? "" : row.polishUpdatedAt().toString());
                    feed(md, Integer.toString(row.sourceLen()));
                    feed(md, Integer.toString(row.polishedLen()));
                    feed(md, row.kbId());
                    feed(md, row.authorId());
                    feed(md, row.docRev() == null ? "" : row.docRev().toString());
                    feed(md, row.docUpdatedAt() == null ? "" : row.docUpdatedAt().toString());
                    feed(md, row.docDeletedAt() == null ? "" : row.docDeletedAt().toString());
                    feed(md, Boolean.toString(Boolean.TRUE.equals(row.hasContent())));
                    feed(md, Integer.toString(row.docMarkdownLen()));
                }
            }
            return "\"" + java.util.HexFormat.of().formatHex(md.digest()).substring(0, 32) + "\"";
        } catch (java.security.NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    private static void feed(java.security.MessageDigest md, String value) {
        if (value != null && !value.isEmpty()) {
            md.update(value.getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }
        md.update((byte) 0x1f);
    }
    /** 只有源正文仍与已保存文档一致时才接受 AI 结果，重复提交相同结果可安全覆盖。 */
    @Transactional
    public NotePolishVersionDto save(String memberId, String docId, SaveNotePolishVersionRequest request) {
        if(memberId==null)throw new cn.wayuwa.wao.common.UnauthorizedException("请先登录");
        if(originals!=null)originals.archiveLegacy(memberId,docId);
        versions.lockDoc(docId);
        DocDto doc = knowledge.getDoc(docId);
        if(!Objects.equals(doc.author(),memberId))throw new cn.wayuwa.wao.common.NotFoundException("小记不存在");
        if (!KnowledgeService.NOTES_KB_ID.equals(doc.kbId())) throw new BadRequestException("只有小记支持自动润色对照");
        if (doc.content() == null || !Objects.equals(request.sourceMarkdown(), doc.content().markdown())) {
            throw new ConflictException("小记正文已更新，旧润色结果未覆盖新内容；请重新润色");
        }
        String polished = request.polishedMarkdown().trim();
        BookExcerptProtection.assertPreserved(request.sourceMarkdown(), polished);
        if (polished.isBlank()) throw new BadRequestException("润色结果为空，请重试");
        String jobId=request.aiJobId();
        if(jobId!=null) {
            var job=jobMapper.findOwned(jobId,memberId);
            if(job==null||!"NOTE_BODY".equals(job.kind())||!modelBody(job.originalText()).equals(modelBody(request.sourceMarkdown())))
                throw new BadRequestException("润色来源任务与本小记不一致");
            var result=jobs.get(memberId,jobId);
            if(!"SUCCEEDED".equals(result.status())||!modelBody(polished).equals(modelBody(result.polished())))
                throw new BadRequestException("润色结果与已完成任务不一致");
        }
        versions.upsert(new NotePolishVersionMapper.Version(docId, memberId,
                request.sourceMarkdown(), polished));
        versions.markVerified(docId,memberId,jobId,jobId==null?null:NoteDiscoveryIndexService.hash(body(request.sourceMarkdown())),
                jobId==null?null:NoteDiscoveryIndexService.hash(body(polished)),jobId==null?null:doc.rev());
        return new NotePolishVersionDto(docId, request.sourceMarkdown(), polished);
    }
    private String body(String text) { return NoteDiscoveryIndexService.normalize(text==null?"":text.replaceFirst("^!\\[文章总览图]\\([^\\n]+\\)\\s*","")); }
    private String modelBody(String text) {
        return body(BookExcerptProtection.thoughts(text == null ? "" : text.replaceFirst("^!\\[文章总览图]\\([^\\n]+\\)\\s*", "")));
    }
}
