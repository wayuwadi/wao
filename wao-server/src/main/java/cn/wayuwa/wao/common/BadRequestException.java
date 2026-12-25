package cn.wayuwa.wao.common;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/** 请求不合法（参数缺失、类型不支持、超出限制等），由 {@link GlobalExceptionHandler} 转成 400。 */
public class BadRequestException extends RuntimeException {
    private final String errorCode;
    private final Map<String, Object> details;

    public BadRequestException(String message) {
        super(message);
        this.errorCode = null;
        this.details = Collections.emptyMap();
    }

    public BadRequestException(String errorCode, String message) {
        this(errorCode, message, null);
    }

    public BadRequestException(String errorCode, String message, Map<String, Object> details) {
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
