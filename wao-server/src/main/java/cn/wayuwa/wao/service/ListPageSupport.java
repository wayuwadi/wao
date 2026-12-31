package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;

/** 轻量只读列表可选分页切片与强 ETag 摘要工具（0 外部依赖，向后兼容全量查询）。 */
final class ListPageSupport {
    static final int MAX_LIMIT = 1_000;

    private ListPageSupport() { }

    static void validate(Integer limit, Integer offset) {
        if (limit != null && (limit < 1 || limit > MAX_LIMIT)) {
            throw new BadRequestException("limit 须为 1～" + MAX_LIMIT + " 之间的整数");
        }
        if (offset != null && offset < 0) {
            throw new BadRequestException("offset 不能为负数");
        }
    }

    static <T> List<T> slice(List<T> items, Integer limit, Integer offset) {
        validate(limit, offset);
        if (items == null || items.isEmpty()) return List.of();
        if (limit == null && offset == null) return items;
        int start = offset == null ? 0 : offset;
        if (start >= items.size()) return List.of();
        int end = limit == null ? items.size() : Math.min(items.size(), start + limit);
        return List.copyOf(items.subList(start, end));
    }

    static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }

    static void feed(MessageDigest md, String value) {
        if (value != null && !value.isEmpty()) {
            md.update(value.getBytes(StandardCharsets.UTF_8));
        }
        md.update((byte) 0x1f);
    }

    static void feed(MessageDigest md, Object value) {
        feed(md, value == null ? "" : value.toString());
    }

    static String finishEtag(MessageDigest md) {
        return "\"" + HexFormat.of().formatHex(md.digest()).substring(0, 32) + "\"";
    }
}
