package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.dto.RichDocContentDto;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.regex.Pattern;

/** 只有能逐块对应的润色才写回含画板的小记，保留原始画板、快照和其他富文本属性。 */
final class NoteDrawingPolish {
    private NoteDrawingPolish() {}

    static boolean hasDrawing(JsonNode node) {
        if (node == null) return false;
        if ("drawingCard".equals(node.path("type").asText())) return true;
        for (JsonNode child : node.path("content")) if (hasDrawing(child)) return true;
        return false;
    }

    private static final Pattern BREAK = Pattern.compile("\\n\\s*\\n");
    private static ConflictException unsafe() {
        return new ConflictException("润色结果无法对应原文中的画板位置，已保留图文原稿");
    }

    static RichDocContentDto apply(RichDocContentDto original, String output) {
        if (original == null || !hasDrawing(original.document())) return null;
        JsonNode tree = original.document().deepCopy();
        if (output.equals(original.markdown())) return new RichDocContentDto(1, tree, output);
        String[] before = BREAK.split(original.markdown().strip());
        String[] after = BREAK.split(output.strip());
        if (before.length != after.length) throw unsafe();
        int index = 0;
        for (JsonNode node : tree.path("content")) {
            boolean paragraph = "paragraph".equals(node.path("type").asText());
            JsonNode children = node.path("content");
            if (paragraph && children.isEmpty()) continue;
            if (index >= before.length) throw unsafe();
            String from = before[index], to = after[index++];
            if (from.equals(to)) continue;
            if (!paragraph || children.size() != 1 || !(children.get(0) instanceof ObjectNode text)
                    || !"text".equals(text.path("type").asText()) || !text.path("marks").isEmpty()
                    || !from.equals(text.path("text").asText()) || to.matches("(?s).*[\\n`*#_<>\\[\\]].*")) throw unsafe();
            text.put("text", to);
        }
        if (index != before.length) throw unsafe();
        return new RichDocContentDto(1, tree, output);
    }
}
