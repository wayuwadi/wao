package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.CallMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(isolation = Isolation.READ_COMMITTED)
public class ConversationService {
    private final ConversationMapper db;
    private final CallMapper calls;

    public ConversationService(ConversationMapper db, CallMapper calls) {
        this.calls = calls;
        this.db = db;
    }

    public List<MemberDto> contacts(String me) {
        return db.contacts().stream().filter(m -> !m.id().equals(me)).toList();
    }

    public record Inbox(List<Room> rooms, List<Person> people, List<CallMapper.Ring> calls) {}
    public record Page(List<Message> messages, List<Reaction> reactions) {}
    public record Create(List<String> members, String title, String nonce) {}
    public record Settings(Boolean pinned, Boolean muted, String title, List<String> invite, String remove) {}
    public record Send(String nonce, String body, Long reply) {}
    public record Change(int revision, String body, boolean recall) {}
    public record Upload(String name, String type, byte[] bytes) {}

    @Transactional(readOnly = true)
    public Inbox inbox(String me) {
        return new Inbox(db.rooms(me), db.people(me), calls.rings(me));
    }

    private static String digest(String text) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(text.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    private static String clean(String s, int max) {
        String value = s == null ? "" : s.strip();
        if (value.length() > max) throw new BadRequestException("内容超过 " + max + " 字");
        return value;
    }

    private static String nonce(String s) {
        if (s == null || !s.matches("[a-zA-Z0-9_-]{8,64}")) throw new BadRequestException("请求编号无效");
        return s;
    }

    private Set<String> directory(List<String> ids) {
        if (ids == null || ids.isEmpty() || ids.size() > 200) throw new BadRequestException("请选择成员");
        Set<String> selected = new TreeSet<>();
        Set<String> visible = db.contacts().stream().map(MemberDto::id).collect(Collectors.toSet());
        for (String id : ids) {
            if (id == null || !visible.contains(id)) throw new BadRequestException("成员不在通讯录中");
            selected.add(id);
        }
        return selected;
    }

    public String create(String me, Create input) {
        Set<String> ids = directory(input.members());
        ids.add(me);
        if (ids.size() < 2) throw new BadRequestException("请选择其他成员");
        boolean direct = ids.size() == 2;
        String title = direct ? "" : clean(input.title(), 80);
        String key = direct ? digest(String.join("\0", ids)) : null;
        String id = digest(direct ? "direct:" + key : "group:" + me + ":" + nonce(input.nonce())).substring(0, 32);
        db.create(id, key, title.isBlank() ? (direct ? "" : "新群聊") : title, me);
        // 重放建群请求时不得把已退出或已被移除的成员重新加入。
        if (db.access(id, me) == null) {
            for (String member : ids) db.join(id, member, 0);
        }
        return id;
    }

    private Access access(String me, String room, boolean lock) {
        if (lock) db.lock(room);
        Access a = db.access(room, me);
        if (a == null) throw new NotFoundException("会话不存在或已退出");
        return a;
    }

    private static void visible(Access a, long seq) {
        if (seq <= a.joinedSeq() || seq > a.lastSeq()) throw new NotFoundException("消息不可见");
    }

    public void settings(String me, String room, Settings input) {
        Access a = access(me, room, true);
        db.preferences(room, me, input.pinned(), input.muted());
        if (input.title() == null && input.invite() == null && input.remove() == null) return;
        if (a.direct()) throw new BadRequestException("请另建群聊，私聊历史不会带入群聊");
        if (!me.equals(a.ownerId()) && (input.title() != null || input.invite() != null || !me.equals(input.remove())))
            throw new ForbiddenException("仅群主可以管理成员和群名");
        if (input.title() != null) {
            String title = clean(input.title(), 80);
            if (title.isEmpty()) throw new BadRequestException("请填写群名");
            db.rename(room, title);
        }
        if (input.invite() != null) {
            for (String id : directory(input.invite())) db.join(room, id, a.lastSeq());
        }
        if (input.remove() != null) {
            if (a.ownerId().equalsIgnoreCase(input.remove().strip())) throw new BadRequestException("不能移除群主");
            db.leave(room, input.remove());
        }
    }

    @Transactional(readOnly = true)
    public Page page(String me, String room, long before, String query) {
        access(me, room, false);
        List<Message> list = new ArrayList<>(db.messages(room, me, before, clean(query, 120)));
        Collections.reverse(list);
        if (list.isEmpty()) return new Page(list, List.of());
        return new Page(list, db.reactions(room, list.stream().map(Message::seq).toList()));
    }

    public long send(String me, String room, Send input, Upload upload) {
        Access a = access(me, room, true);
        String token = nonce(input.nonce());
        Long sent = db.sent(room, me, token);
        if (sent != null) {
            visible(a, sent);
            return sent;
        }
        String body = clean(input.body(), 12000);
        if (body.isEmpty() && upload == null) throw new BadRequestException("请填写消息");
        if (input.reply() != null) visible(a, input.reply());
        long seq = a.lastSeq() + 1;
        db.insert(room, seq, me, token, body, input.reply(),
                upload == null ? null : upload.name(), upload == null ? null : upload.type());
        if (upload != null) db.attach(room, seq, upload.bytes());
        db.advance(room, seq);
        return seq;
    }

    public void read(String me, String room, long seq) {
        visible(access(me, room, true), seq);
        db.read(room, me, seq);
    }

    public void change(String me, String room, long seq, Change input) {
        visible(access(me, room, true), seq);
        String text = input.recall() ? "" : clean(input.body(), 12000);
        if (!input.recall() && text.isBlank()) throw new BadRequestException("消息不能为空");
        if (db.change(room, seq, me, input.revision(), text, input.recall()) != 1)
            throw new ConflictException("仅能修改自己的消息，或原消息已变化，请核对后重试");
        if (input.recall()) {
            db.dropAttachment(room, seq);
            db.clearReactions(room, seq, null);
        }
    }

    public void react(String me, String room, long seq, String emoji) {
        visible(access(me, room, true), seq);
        db.clearReactions(room, seq, me);
        if (emoji.isEmpty()) return;
        if (!Set.of("👍", "❤️", "😂", "🎉", "👀", "✅").contains(emoji))
            throw new BadRequestException("不支持此表情");
        if (db.react(room, seq, me, emoji) != 1) throw new ConflictException("消息已撤回");
    }

    @Transactional(readOnly = true)
    public Binary file(String me, String room, long seq) {
        Binary result = db.attachment(room, me, seq);
        if (result == null) throw new NotFoundException("附件不可用");
        return result;
    }
}
