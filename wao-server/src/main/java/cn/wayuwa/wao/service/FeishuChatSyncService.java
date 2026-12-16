package cn.wayuwa.wao.service;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.dto.FeishuChatSyncConfigDto;
import cn.wayuwa.wao.dto.FeishuSenderDto;
import cn.wayuwa.wao.dto.SaveChatSyncConfigRequest;
import cn.wayuwa.wao.feishu.FeishuOpenApiClient;
import cn.wayuwa.wao.feishu.FeishuOpenApiClient.FeishuChat;
import cn.wayuwa.wao.feishu.FeishuOpenApiClient.FeishuChatMember;
import cn.wayuwa.wao.feishu.FeishuOpenApiClient.FeishuMessage;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 仅保留飞书任务收集的共用配置和历史复盘兼容接口。私聊备份由 ConversationDailyArchiveService 负责。 */
@Service
public class FeishuChatSyncService {
    private static final TypeReference<List<FeishuSenderDto>> SENDERS_TYPE = new TypeReference<>() { };
    private static final Set<String> SYNC_CONFIG_KEYS = Set.of(
            SettingService.CHAT_SYNC_APP_ID, SettingService.CHAT_SYNC_APP_SECRET,
            SettingService.CHAT_SYNC_CHAT_ID, SettingService.CHAT_SYNC_CHAT_NAME,
            SettingService.CHAT_SYNC_KB_ID, SettingService.CHAT_SYNC_SENDERS);

    private final SettingService settings;
    private final FeishuOpenApiClient feishu;
    private final ObjectMapper json;

    public FeishuChatSyncService(SettingService settings, FeishuOpenApiClient feishu, ObjectMapper json) {
        this.settings = settings;
        this.feishu = feishu;
        this.json = json;
    }

    private static BadRequestException retired() {
        return new BadRequestException("飞书聊天记录同步已停用，请在 WAO 双人私聊的会话设置中管理备份");
    }

    /** 旧复盘流程在读取群消息前即停止。 */
    public void requireSyncAvailable() {
        throw retired();
    }

    /** 当前配置（App Secret 只回脱敏形态）。 */
    public FeishuChatSyncConfigDto config() {
        SyncConfig snapshot = syncConfig();
        return new FeishuChatSyncConfigDto(
                value(snapshot.appId()), SettingService.mask(snapshot.appSecret()),
                hasText(snapshot.appSecret()), value(snapshot.chatId()), value(snapshot.chatName()),
                value(snapshot.kbId()), snapshot.senders());
    }

    /**
     * 保存配置。App Secret 传 null 表示保持原值（前端密码框留空即不改）。
     *
     * @param req 配置表单
     * @return 保存后的配置（脱敏）
     */
    @Transactional
    public FeishuChatSyncConfigDto saveConfig(SaveChatSyncConfigRequest req) {
        settings.put(SettingService.CHAT_SYNC_APP_ID, trimmed(req.appId()));
        settings.put(SettingService.CHAT_SYNC_APP_SECRET, trimmed(req.appSecret()));
        settings.put(SettingService.CHAT_SYNC_CHAT_ID, trimmed(req.chatId()));
        settings.put(SettingService.CHAT_SYNC_CHAT_NAME, trimmed(req.chatName()));
        settings.put(SettingService.CHAT_SYNC_KB_ID, trimmed(req.kbId()));
        if (req.senders() != null) {
            settings.put(SettingService.CHAT_SYNC_SENDERS, write(req.senders()));
        }
        return config();
    }

    /**
     * 列出机器人所在的群，供配置页选择目标群。
     *
     * @return 群列表
     * @throws BadRequestException 还没填应用凭据时
     */
    public List<FeishuChat> chats() {
        return feishu.listChats(token());
    }

    /**
     * 列出目标群的成员，并套上已有的人名映射，供配置页把 ID 对上人。
     *
     * @param chatId 群 id；为空时用配置里的群
     * @return 成员列表（已按现有映射覆盖显示名）
     */
    public List<FeishuSenderDto> members(String chatId) {
        SyncConfig snapshot = syncConfig();
        String target = chatId == null || chatId.isBlank() ? snapshot.chatId() : chatId;
        if (target == null || target.isBlank()) {
            throw new BadRequestException("请先选择要收集任务的群聊");
        }
        Map<String, String> mapped = senderNames(snapshot.senders());
        List<FeishuSenderDto> out = new ArrayList<>();
        for (FeishuChatMember m : feishu.listChatMembers(token(snapshot), target)) {
            out.add(new FeishuSenderDto(m.openId(), mapped.getOrDefault(m.openId(), m.name())));
        }
        return out;
    }

    /** 保留旧客户端的停用提示，不再注册自动化执行器或读取飞书消息。 */
    public String syncDay(LocalDate day) {
        throw retired();
    }

    public String syncDays(LocalDate start, LocalDate end) {
        throw retired();
    }

    public ChatSyncDayResult syncDaySilently(LocalDate day, String expectedChatId, String expectedKbId,
            Runnable heartbeat) {
        throw retired();
    }

    /**
     * 把一条已归档消息转成供聊天复盘使用的文字；多媒体只留占位或文件名。
     *
     * @param message 本次归档使用的飞书消息
     * @return 可供只读 AI 引用的文字；空白消息返回空串
     */
    public String reviewTextOf(FeishuMessage message) {
        if (message == null || message.deleted()) return "";
        if ("image".equals(message.msgType())) return "[图片]";
        String text = textOf(message).trim();
        if ("post".equals(message.msgType()) && postContainsImage(readContent(message))) {
            return text.isBlank() ? "[图片]" : text + " [图片]";
        }
        return text;
    }

    private static boolean postContainsImage(JsonNode content) {
        for (JsonNode line : content.path("content")) {
            for (JsonNode span : line) {
                if ("img".equals(span.path("tag").asText(""))) return true;
            }
        }
        return false;
    }

    /** 正文：一条消息一段，图片单独成段，按小时分节。 */

    /** 把一条消息的 content JSON 渲染成一行纯文本；不认识的类型至少标出类型名。 */
    private String textOf(FeishuMessage m) {
        JsonNode content = readContent(m);
        return switch (m.msgType()) {
            case "text" -> content.path("text").asText("");
            case "image" -> "";
            case "post" -> postText(content);
            case "interactive" -> interactiveText(content);
            case "file" -> "[文件] " + content.path("file_name").asText("");
            case "audio" -> "[语音]";
            case "media" -> "[视频] " + content.path("file_name").asText("");
            case "sticker" -> "[表情]";
            case "share_chat" -> "[分享群聊] " + content.path("chat_name").asText("");
            default -> "[" + m.msgType() + "]";
        };
    }

    /** 富文本消息：把所有段落里的文字拼起来，链接保留成 Markdown。 */
    private String postText(JsonNode content) {
        StringBuilder sb = new StringBuilder();
        JsonNode title = content.path("title");
        if (title.isTextual() && !title.asText().isBlank()) {
            sb.append(title.asText()).append(' ');
        }
        for (JsonNode line : content.path("content")) {
            for (JsonNode span : line) {
                String tag = span.path("tag").asText("");
                if ("text".equals(tag)) {
                    sb.append(span.path("text").asText(""));
                } else if ("a".equals(tag)) {
                    sb.append('[').append(span.path("text").asText("")).append("](")
                            .append(span.path("href").asText("")).append(')');
                } else if ("at".equals(tag)) {
                    sb.append('@').append(span.path("user_name").asText(""));
                }
            }
            sb.append(' ');
        }
        return sb.toString().trim();
    }

    /** 将机器人 interactive 卡片提取为可读文本，避免知识库里只留下「[interactive]」。 */
    private String interactiveText(JsonNode content) {
        List<String> parts = new ArrayList<>();
        String title = content.path("header").path("title").path("content").asText("");
        if (!title.isBlank()) {
            parts.add(title);
        }
        for (JsonNode element : content.path("elements")) {
            String text = element.path("text").path("content").asText("");
            if (!text.isBlank()) {
                parts.add(text.replaceAll("[*_`]+", "").replace("\n", " "));
            }
            for (JsonNode field : element.path("fields")) {
                String fieldText = field.path("text").path("content").asText("");
                if (!fieldText.isBlank()) {
                    parts.add(fieldText.replaceAll("[*_`]+", "").replace("\n", " "));
                }
            }
        }
        return parts.isEmpty() ? "[机器人卡片]" : String.join(" · ", parts);
    }

    private JsonNode readContent(FeishuMessage m) {
        try {
            return json.readTree(m.content() == null || m.content().isBlank() ? "{}" : m.content());
        } catch (Exception ex) {
            return json.createObjectNode();
        }
    }

    /** 已配置的发言人映射。 */
    public List<FeishuSenderDto> senders() {
        return readSenders(settings.get(SettingService.CHAT_SYNC_SENDERS));
    }

    private List<FeishuSenderDto> readSenders(String raw) {
        if (raw == null || raw.isBlank()) {
            return List.of();
        }
        try {
            return json.readValue(raw, SENDERS_TYPE);
        } catch (Exception ex) {
            return List.of();
        }
    }

    private Map<String, String> senderNames(List<FeishuSenderDto> configured) {
        Map<String, String> out = new LinkedHashMap<>();
        for (FeishuSenderDto s : configured) {
            if (s.id() != null && !s.id().isBlank() && s.name() != null && !s.name().isBlank()) {
                out.put(s.id().trim(), s.name().trim());
            }
        }
        return out;
    }

    private String token() {
        return token(syncConfig());
    }

    private String token(SyncConfig snapshot) {
        String appId = requiredValue(snapshot.appId(), "请先填写飞书应用的 App ID");
        String appSecret = requiredValue(snapshot.appSecret(), "请先填写飞书应用的 App Secret");
        return feishu.tenantAccessToken(appId, appSecret);
    }

    private SyncConfig syncConfig() {
        Map<String, String> values = settings.getAll(SYNC_CONFIG_KEYS);
        return new SyncConfig(
                values.get(SettingService.CHAT_SYNC_APP_ID),
                values.get(SettingService.CHAT_SYNC_APP_SECRET),
                values.get(SettingService.CHAT_SYNC_CHAT_ID),
                values.get(SettingService.CHAT_SYNC_CHAT_NAME),
                values.get(SettingService.CHAT_SYNC_KB_ID),
                readSenders(values.get(SettingService.CHAT_SYNC_SENDERS)));
    }

    private static String requiredValue(String value, String message) {
        if (!hasText(value)) throw new BadRequestException(message);
        return value.trim();
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    private static String value(String value) {
        return value == null ? "" : value;
    }

    private static String trimmed(String value) {
        return value == null ? null : value.trim();
    }

    private String write(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (Exception ex) {
            return "[]";
        }
    }

    /** 同一次飞书查询产生的单日归档结果。 */
    public record ChatSyncDayResult(LocalDate day, String chatId, String chatName, String kbId,
            DocDto document, List<FeishuMessage> messages) { }

    private record SyncConfig(String appId, String appSecret, String chatId, String chatName,
            String kbId, List<FeishuSenderDto> senders) { }
}
