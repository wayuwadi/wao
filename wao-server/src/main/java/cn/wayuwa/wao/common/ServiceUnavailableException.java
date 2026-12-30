package cn.wayuwa.wao.common;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/** 依赖能力未启用或暂不可用，由 {@link GlobalExceptionHandler} 转成 HTTP 503。 */
public class ServiceUnavailableException extends RuntimeException {
    private final String errorCode;
    private final Map<String, Object> details;

    public ServiceUnavailableException(String message) {
        this(null, message, null);
    }

    public ServiceUnavailableException(String errorCode, String message) {
        this(errorCode, message, null);
    }

    public ServiceUnavailableException(String errorCode, String message, Map<String, Object> details) {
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
