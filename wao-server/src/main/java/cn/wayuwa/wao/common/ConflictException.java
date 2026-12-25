package cn.wayuwa.wao.common;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/** 请求与已有唯一资源或账号绑定关系冲突。 */
public class ConflictException extends RuntimeException {
    private final String errorCode;
    private final Map<String, Object> details;

    public ConflictException(String message) {
        super(message);
        this.errorCode = null;
        this.details = Collections.emptyMap();
    }

    public ConflictException(String errorCode, String message) {
        this(errorCode, message, null);
    }

    public ConflictException(String errorCode, String message, Map<String, Object> details) {
        super(message);
        this.errorCode = errorCode;
        this.details = details == null || details.isEmpty()
                ? Collections.emptyMap()
                : Collections.unmodifiableMap(new LinkedHashMap<>(details));
    }

    public String errorCode() {
        return errorCode;
    }

    public Map<String, Object> details() {
        return details;
    }
}
