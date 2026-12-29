package cn.wayuwa.wao.service;

import cn.wayuwa.wao.dto.MessageConversionDto;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;
import org.springframework.stereotype.Service;

/** 默认将远程派发状态写入 {@code V247} {@code im_message_conversion}，严格脱敏且不包含指令原文或本机路径。 */
@Service
public class ConversionTableOrcaStatusSink implements OrcaMessageStatusSink {
    private static final int MAX_LABEL_CHARS = 24;
    public static final int MAX_SUMMARY_CHARS = 60;
    private static final Pattern FORBIDDEN_META = Pattern.compile(
            "(?i)((?:https?|orca)://\\S*|\\b(?:orcawh_|wao_workspace_|wao_orca_relay_)\\S*|\\bbearer(?:\\s+\\S+)?\\b|\\borca_session_id(?:[:_-]\\S*)?|/users/\\S*|/home/\\S*|/var/\\S*|/tmp/\\S*|[a-z]:\\\\\\S*|(?<![A-Za-z0-9])sk-\\S*)");
    private static final Pattern SAFE_ERROR_CODE = Pattern.compile("^[A-Za-z0-9_.-]{1,32}$");

    private final ConversationConversionService conversions;

    public ConversionTableOrcaStatusSink(ConversationConversionService conversions) {
        this.conversions = conversions;
    }

    public static String targetIdFor(String dispatchId) {
        return "orca_" + dispatchId;
    }

    public static String sanitizeLabel(String raw) {
        if (raw == null) return "Orca";
        String cleaned = FORBIDDEN_META.matcher(raw)
                .replaceAll(" ")
                .replaceAll("[\\p{Cntrl}\\\\/]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
        if (cleaned.isEmpty()) return "Orca";
        int count = cleaned.codePointCount(0, cleaned.length());
        if (count <= MAX_LABEL_CHARS) return cleaned;
        return cleaned.substring(0, cleaned.offsetByCodePoints(0, MAX_LABEL_CHARS)).trim();
    }

    public static String sanitizeSummary(String raw) {
        if (raw == null) return null;
        String cleaned = FORBIDDEN_META.matcher(raw)
                .replaceAll(" ")
                .replaceAll("[\\p{Cntrl}]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
        if (cleaned.isEmpty()) return null;
        int count = cleaned.codePointCount(0, cleaned.length());
        if (count <= MAX_SUMMARY_CHARS) return cleaned;
        String truncated = cleaned.substring(0, cleaned.offsetByCodePoints(0, MAX_SUMMARY_CHARS)).trim();
        return truncated.isEmpty() ? null : truncated;
    }

    public static String sanitizeErrorCode(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim().toUpperCase(Locale.ROOT);
        if (trimmed.isEmpty()) return null;
        return SAFE_ERROR_CODE.matcher(trimmed).matches() ? trimmed : "FAILED";
    }

    @Override
    public List<MessageConversionDto> onQueued(
            String actorId, String roomId, List<Long> seqs, String dispatchId, String botName) {
        Map<String, Object> meta = Map.of("label", sanitizeLabel(botName));
        return conversions.recordBatch(actorId, roomId, seqs, "orca", targetIdFor(dispatchId), "queued", meta);
    }

    @Override
    public void onStatusChanged(String dispatchId, String nextStatus, String botName, String safeErrorCode) {
        String mappedStatus;
        String effectiveError = null;
        if ("expired".equalsIgnoreCase(nextStatus)) {
            mappedStatus = "failed";
            effectiveError = "EXPIRED";
        } else if ("failed".equalsIgnoreCase(nextStatus)) {
            mappedStatus = "failed";
            effectiveError = sanitizeErrorCode(safeErrorCode);
            if (effectiveError == null) effectiveError = "FAILED";
        } else if ("running".equalsIgnoreCase(nextStatus)) {
            mappedStatus = "running";
        } else if ("delivered".equalsIgnoreCase(nextStatus)) {
            mappedStatus = "delivered";
        } else if ("needs_you".equalsIgnoreCase(nextStatus)) {
            mappedStatus = "needs_you";
        } else if ("done".equalsIgnoreCase(nextStatus)) {
            mappedStatus = "done";
        } else if ("succeeded".equalsIgnoreCase(nextStatus)) {
            mappedStatus = "succeeded";
        } else {
            mappedStatus = "queued";
        }
        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("label", sanitizeLabel(botName));
        if (effectiveError != null) {
            meta.put("errorCode", effectiveError);
        }
        conversions.updateByTarget("orca", targetIdFor(dispatchId), mappedStatus, meta);
    }

    @Override
    public void onReceipt(
            String dispatchId,
            String nextStatus,
            String botName,
            String summary,
            String safeErrorCode,
            String doneAt) {
        String mappedStatus;
        String effectiveError = null;
        if ("failed".equalsIgnoreCase(nextStatus)) {
            mappedStatus = "failed";
            effectiveError = sanitizeErrorCode(safeErrorCode);
            if (effectiveError == null) effectiveError = "FAILED";
        } else if ("needs_you".equalsIgnoreCase(nextStatus)) {
            mappedStatus = "needs_you";
        } else if ("done".equalsIgnoreCase(nextStatus)) {
            mappedStatus = "done";
        } else {
            onStatusChanged(dispatchId, nextStatus, botName, safeErrorCode);
            return;
        }
        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("label", sanitizeLabel(botName));
        String cleanedSummary = sanitizeSummary(summary);
        if (cleanedSummary != null) {
            meta.put("summary", cleanedSummary);
        }
        if ("done".equals(mappedStatus) && doneAt != null && !doneAt.isBlank()) {
            meta.put("doneAt", doneAt.trim());
        }
        if (effectiveError != null) {
            meta.put("errorCode", effectiveError);
        }
        conversions.updateByTarget("orca", targetIdFor(dispatchId), mappedStatus, meta);
    }

    @Override
    public void onCancelled(String dispatchId) {
        conversions.updateByTarget("orca", targetIdFor(dispatchId), "revoked", null);
    }
}
