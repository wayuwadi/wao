package cn.wayuwa.wao.common;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/** 已登录成员没有当前操作权限。 */
public class ForbiddenException extends RuntimeException {
    private final String errorCode;
    private final Map<String, Object> details;

    public ForbiddenException(String message) {
        super(message);
        this.errorCode = null;
        this.details = Collections.emptyMap();
    }

    public ForbiddenException(String errorCode, String message) {
        this(errorCode, message, null);
    }

    public ForbiddenException(String errorCode, String message, Map<String, Object> details) {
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
