package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.service.WorkspaceMcpTools;
import cn.wayuwa.wao.service.WorkspaceMcpTokenService.AuthenticatedToken;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.Set;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

/** 能力中心的真实工具目录与当前成员可选择的资源范围。 */
@RestController
public class CapabilityCenterController {
    private static final Map<String, String> CLI = Map.ofEntries(
            Map.entry("get_workspace_info", "wao workspace info"), Map.entry("list_members", "wao members list"),
            Map.entry("list_projects", "wao projects list"), Map.entry("get_project", "wao projects get ID"),
            Map.entry("create_project", "wao projects create"), Map.entry("update_project", "wao projects update ID"),
            Map.entry("list_open_tasks", "wao tasks open"), Map.entry("get_task", "wao tasks get ID"),
            Map.entry("list_tasks", "wao tasks list"), Map.entry("move_task", "wao tasks move ID"),
            Map.entry("schedule_task", "wao tasks schedule ID"), Map.entry("add_task_comment", "wao tasks comment ID"),
            Map.entry("update_task_comment", "wao comments update ID"), Map.entry("link_task_document", "wao tasks document ID"),
            Map.entry("create_task", "wao tasks create"), Map.entry("update_task", "wao tasks update ID"),
            Map.entry("update_subtask_status", "wao subtasks status ID"),
            Map.entry("create_subtask", "wao subtasks create ID"), Map.entry("update_subtask", "wao subtasks update ID"),
            Map.entry("reorder_subtasks", "wao subtasks reorder ID"), Map.entry("move_subtask", "wao subtasks move ID"),
            Map.entry("promote_subtask", "wao subtasks promote ID"),
            Map.entry("list_knowledge_bases", "wao knowledge list"), Map.entry("get_knowledge_base", "wao knowledge get ID"),
            Map.entry("create_knowledge_base", "wao knowledge create"), Map.entry("update_knowledge_base", "wao knowledge update ID"),
            Map.entry("create_folder", "wao folders create"), Map.entry("rename_folder", "wao folders rename"),
            Map.entry("move_knowledge_node", "wao knowledge move"), Map.entry("list_documents", "wao documents list KB_ID"),
            Map.entry("get_document", "wao documents get ID"), Map.entry("create_document", "wao documents create"),
            Map.entry("update_document", "wao documents update ID"),
            Map.entry("list_archived_documents", "wao documents archived KB_ID"),
            Map.entry("archive_document", "wao documents archive ID"), Map.entry("unarchive_document", "wao documents restore ID"),
            Map.entry("list_notes", "wao notes list"), Map.entry("create_note", "wao notes create"),
            Map.entry("update_note_tags", "wao notes tags add ID"),
            Map.entry("list_note_tags", "wao notes tags list"), Map.entry("create_note_tag", "wao notes tags create"),
            Map.entry("list_doc_templates", "wao templates list"), Map.entry("create_doc_template", "wao templates create"),
            Map.entry("update_doc_template", "wao templates update ID"), Map.entry("search_workspace", "wao search"),
            Map.entry("get_todo_day", "wao todo day DATE"), Map.entry("list_todo_days", "wao todo days"),
            Map.entry("search_agent_memories", "wao memories search"),
            Map.entry("propose_agent_memory", "wao memories propose"),
            Map.entry("record_daily_note", "wao daily record"), Map.entry("get_daily_operation", "wao daily operation ID"),
            Map.entry("list_drawings", "wao drawings list"), Map.entry("get_drawing", "wao drawings get ID"),
            Map.entry("create_drawing", "wao drawings create"), Map.entry("update_drawing", "wao drawings update ID"),
            Map.entry("share_drawing", "wao drawings share ID"));
    private final WorkspaceMcpTools tools;
    private final CurrentMember members;
    private final ObjectMapper json;

    public CapabilityCenterController(WorkspaceMcpTools tools, CurrentMember members, ObjectMapper json) {
        this.tools = tools; this.members = members; this.json = json;
    }

    /** 公开工具元数据，不含账号、令牌或用户内容。 */
    @GetMapping("/api/public/capabilities")
    public ResponseEntity<ApiResponse<ObjectNode>> catalog(HttpServletRequest request) {
        ArrayNode capabilities = json.createArrayNode();
        tools.list(true, true).path("tools").forEach(tool -> {
            String name = tool.path("name").asText();
            ObjectNode item = ((ObjectNode) tool).deepCopy();
            item.put("group", group(name)); item.put("cli", CLI.get(name));
            item.put("mcp", name); item.put("readOnly", tool.path("annotations").path("readOnlyHint").asBoolean());
            capabilities.add(item);
        });
        capabilities.add(json.createObjectNode().put("name", "publish_html").put("title", "发布 HTML 页面")
                .put("description", "新建公开 UTF-8 单文件 HTML，最大 10 MB；不开放已有页面的列表、修改或删除。")
                .put("group", "pages").put("cli", "wao pages publish").putNull("mcp").put("readOnly", false));
        capabilities.add(json.createObjectNode().put("name", "list_my_pets").put("title", "读取我的宠物")
                .put("description", "仅列出当前令牌成员的私人和公开宠物，不包含其他作者的私人素材。")
                .put("group", "pets").put("cli", "wao pets list").putNull("mcp").put("readOnly", true));
        capabilities.add(json.createObjectNode().put("name", "upload_pet").put("title", "上传私人宠物")
                .put("description", "上传不超过 10 MiB 的宠物 ZIP，使用已建立的作者身份；校验后私人保存，不自动公开。")
                .put("group", "pets").put("cli", "wao pets upload").putNull("mcp").put("readOnly", false));
        capabilities.add(json.createObjectNode().put("name", "share_pet").put("title", "公开或下架我的宠物")
                .put("description", "仅管理本人宠物的公开状态；公开前确认素材分享权，公开内容可由任何人下载。")
                .put("group", "pets").put("cli", "wao pets share ID / wao pets unshare ID")
                .putNull("mcp").put("readOnly", false));
        capabilities.add(json.createObjectNode().put("name", "vault_lookup").put("title", "查找密码本条目")
                .put("description", "按准确条目名查找本人条目，只返回名称、条目标识和是否已保存凭据。")
                .put("group", "vault").put("cli", "wao vault find").putNull("mcp").put("readOnly", true));
        capabilities.add(json.createObjectNode().put("name", "vault_save").put("title", "保存密码本凭据")
                .put("description", "新建本人条目或补填空凭据，已保存的凭据由本人在密码本管理。")
                .put("group", "vault").put("cli", "wao vault save").putNull("mcp").put("readOnly", false));
        capabilities.add(json.createObjectNode().put("name", "vault_devops").put("title", "使用星狮 DevOps 设备授权")
                .put("description", "当前设备可以保存和复用自己的星狮 DevOps 授权。解密密钥保存在本机钥匙串。")
                .put("group", "vault").put("cli", "wao connections devops status").putNull("mcp").put("readOnly", false));
        capabilities.add(json.createObjectNode().put("name", "vault_mysql").put("title", "使用 MySQL 设备授权")
                .put("description", "当前设备可以保存和复用自己的 MySQL MCP 只读连接凭据。解密密钥保存在本机钥匙串。")
                .put("group", "vault").put("cli", "wao connections mysql status").putNull("mcp").put("readOnly", false));
        capabilities.add(json.createObjectNode().put("name", "vault_applet").put("title", "使用小程序 Auth 设备授权")
                .put("description", "当前设备可以保存和复用本人已授权的小程序会话。解密密钥保存在本机钥匙串。")
                .put("group", "vault").put("cli", "wao connections applet status").putNull("mcp").put("readOnly", false));
        capabilities.add(json.createObjectNode().put("name", "report_agy_quota").put("title", "上报 Agy 额度快照")
                .put("description", "将本机 agy /usage 输出的脱敏模型额度上报至 WAO 首页并触发刷新通知（配套脚本 scripts/sync-agy-quota.py）。")
                .put("group", "ai").put("cli", "wao agy-quota sync").putNull("mcp").put("readOnly", false));
        ObjectNode payload = json.createObjectNode();
        payload.set("capabilities", capabilities);
        return conditionalRead(request, "public-capabilities", payload);
    }

    /** 返回当前成员实际可见项目及知识库；设备令牌无法调用浏览器管理接口。 */
    @GetMapping("/api/workspace-mcp/resources")
    public ResponseEntity<ApiResponse<ObjectNode>> resources(HttpServletRequest request) {
        String id = members.id(request);
        if (!StringUtils.hasText(id)) throw new UnauthorizedException("登录已过期，请重新登录");
        AuthenticatedToken member = new AuthenticatedToken("browser-resource-catalog", id, false);
        ObjectNode result = json.createObjectNode();
        result.set("projects", json.valueToTree(tools.call("list_projects", json.createObjectNode(), member)));
        result.set("knowledgeBases", json.valueToTree(tools.call("list_knowledge_bases", json.createObjectNode(), member)));
        return conditionalRead(request, "workspace-mcp-resources:" + actorScope(request, id), result);
    }

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : members.accountId(request);
        return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
    }

    private <T> ResponseEntity<ApiResponse<T>> conditionalRead(HttpServletRequest request, String scopeKey, T payload) {
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String etag = etagFor(scopeKey, payload);
        String ifNoneMatch = request == null ? null : request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .cacheControl(cacheControl)
                    .eTag(etag)
                    .build();
        }
        return ResponseEntity.ok()
                .cacheControl(cacheControl)
                .eTag(etag)
                .body(ApiResponse.ok(payload));
    }

    private String etagFor(String scopeKey, Object payload) {
        try {
            byte[] serialized = json.writeValueAsBytes(payload);
            byte[] prefix = (scopeKey + ":").getBytes(StandardCharsets.UTF_8);
            byte[] combined = new byte[prefix.length + serialized.length];
            System.arraycopy(prefix, 0, combined, 0, prefix.length);
            System.arraycopy(serialized, 0, combined, prefix.length, serialized.length);
            return HttpMediaHeaders.strongEtagFromBytes(combined);
        } catch (JsonProcessingException ex) {
            return HttpMediaHeaders.strongEtagFromText(scopeKey + ":" + payload);
        }
    }

    private static String group(String name) {
        if (Set.of("search_agent_memories", "propose_agent_memory").contains(name)) return "memories";
        if (name.contains("drawing")) return "drawings";
        if (name.contains("project")) return "projects";
        if (name.contains("task") || name.contains("todo") || name.contains("daily")) return "tasks";
        if (name.contains("document") || name.contains("note") || name.contains("template")) return "documents";
        return "knowledge";
    }
}
