package cn.wayuwa.wao.common;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/** 资源不存在，映射为 HTTP 404 + 业务码 40400。 */
public class NotFoundException extends RuntimeException {
    private final String errorCode;
    private final Map<String, Object> details;

    public NotFoundException(String message) {
        super(message);
        this.errorCode = null;
        this.details = Collections.emptyMap();
    }

    public NotFoundException(String errorCode, String message) {
        this(errorCode, message, null);
    }

    public NotFoundException(String errorCode, String message, Map<String, Object> details) {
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
