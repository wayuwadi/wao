package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.KbEntity;
import cn.wayuwa.wao.dto.DocBlockDto;
import cn.wayuwa.wao.mapper.ConversationDailyArchiveMapper;
import cn.wayuwa.wao.mapper.KbMapper;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Set;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class ConversationArchiveWriter {
    private static final String DIRECT_KEY = ConversationService.directKey(Set.of("wg", "wd"));
    private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("HH:mm:ss");
    private static final Pattern IMAGE_NAME = Pattern.compile("(?i).*\\.(?:png|jpe?g|gif|webp|bmp|avif)$");
    private final ConversationDailyArchiveMapper db;
    private final KbMapper libraries;
    private final KnowledgeService knowledge;

    public ConversationArchiveWriter(ConversationDailyArchiveMapper db, KbMapper libraries, KnowledgeService knowledge) {
        this.db = db;
        this.libraries = libraries;
        this.knowledge = knowledge;
    }

    public record Result(String docId, int count) {}

    boolean configured(String id) {
        return id != null && !id.isBlank() && restricted(libraries.selectById(id));
    }

    private static boolean restricted(KbEntity kb) {
        return kb != null && kb.getDeletedAt() == null && !KnowledgeAccessService.isNotes(kb)
                && (("wg".equals(kb.getOwnerId()) && "双人:wd".equals(kb.getPerm()))
                 || ("wd".equals(kb.getOwnerId()) && "双人:wg".equals(kb.getPerm())));
    }

    @Transactional
    public Result archive(LocalDate day) {
        var job = db.lockJob();
        if (job == null || !"正常".equals(job.getStatus())) throw new BadRequestException("ARCHIVE_DISABLED");
        String id = db.target();
        if (id == null || id.isBlank() || !restricted(libraries.selectByIdForUpdate(id)))
            throw new BadRequestException("ARCHIVE_TARGET_INVALID");

        // 先锁定开关和知识库，再读取唯一私聊。附件沿用原会话的登录、成员和撤回校验。
        var blocks = new ArrayList<DocBlockDto>();
        long previous = -1;
        int count = 0;
        for (var row : db.entries(DIRECT_KEY, day.atStartOfDay(), day.plusDays(1).atStartOfDay())) {
            if (row.seq() != previous) {
                previous = row.seq();
                count++;
                String sender = "wg".equals(row.senderId()) ? "娃哥" : "娃弟";
                String line = TIME.format(row.createdAt()) + "  " + sender + "\n" + row.body();
                blocks.add(new DocBlockDto(null, null, line, null, null));
                if (row.fileName() != null) blocks.add(attachment(row, 0, row.fileName()));
            }
            if (row.extraName() != null) blocks.add(attachment(row, row.idx(), row.extraName()));
        }
        if (count == 0) return new Result("", 0);
        String folder = knowledge.ensureAutoFolder(id, day.getYear() + " 年 " + day.getMonthValue() + " 月").getId();
        var doc = knowledge.upsertAutoDoc(id, folder, "WAO 私聊 · " + day, blocks,
                "wao-direct:" + DIRECT_KEY, day, day.toEpochDay());
        return new Result(doc.id(), count);
    }

    private DocBlockDto attachment(ConversationDailyArchiveMapper.Entry row, int idx, String name) {
        String path = "/api/conversations/" + row.roomId() + "/files/" + row.seq() + "/" + idx;
        String safe = name.replace("[", "\\[").replace("]", "\\]").replace("\r", " ").replace("\n", " ");
        String content = IMAGE_NAME.matcher(name.strip()).matches()
                ? "![" + safe + "](" + path + ")"
                : "[附件 · " + safe + "](" + path + ")";
        return new DocBlockDto(null, null, content, null, null);
    }
}
