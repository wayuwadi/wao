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
    public static final int MAX_REPORT_SUMMARY_CHARS = 280;
    private static final int MAX_PR_URL_CHARS = 240;
    private static final Pattern SAFE_PR_URL = Pattern.compile("^https?://[^\\s\\p{Cntrl}]{4,232}$");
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
        return sanitizeSummary(raw, MAX_SUMMARY_CHARS);
    }

    public static String sanitizeReportSummary(String raw) {
        return sanitizeSummary(raw, MAX_REPORT_SUMMARY_CHARS);
    }

    private static String sanitizeSummary(String raw, int maxChars) {
        if (raw == null) return null;
        String cleaned = FORBIDDEN_META.matcher(raw)
                .replaceAll(" ")
                .replaceAll("[\\p{Cntrl}]+", " ")
                .replaceAll("\\s+", " ")
                .trim();
        if (cleaned.isEmpty()) return null;
        int count = cleaned.codePointCount(0, cleaned.length());
        if (count <= maxChars) return cleaned;
        String truncated = cleaned.substring(0, cleaned.offsetByCodePoints(0, maxChars)).trim();
        return truncated.isEmpty() ? null : truncated;
    }

    public static String sanitizePrUrl(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || trimmed.length() > MAX_PR_URL_CHARS) return null;
        return SAFE_PR_URL.matcher(trimmed).matches() ? trimmed : null;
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
        onReceipt(dispatchId, nextStatus, botName, summary, safeErrorCode, doneAt, false, null, null, "relay");
    }

    @Override
    public void onReceipt(
            String dispatchId,
            String nextStatus,
            String botName,
            String summary,
            String safeErrorCode,
            String doneAt,
            boolean autoNotify,
            String prUrl,
            Integer botItem,
            String source) {
        conversions.applyTargetReceipt(
                targetIdFor(dispatchId),
                nextStatus,
                sanitizeLabel(botName),
                summary,
                safeErrorCode,
                doneAt,
                autoNotify,
                prUrl,
                botItem,
                source);
    }

    @Override
    public void onCancelled(String dispatchId) {
        conversions.updateByTarget("orca", targetIdFor(dispatchId), "revoked", null);
    }
}
