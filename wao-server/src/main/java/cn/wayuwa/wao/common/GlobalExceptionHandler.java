package cn.wayuwa.wao.common;

import org.springframework.http.ResponseEntity;

import cn.wayuwa.wao.auth.FeishuLoginException;
import cn.wayuwa.wao.feishu.FeishuApiException;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.validation.FieldError;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestControllerAdvice;

@RestControllerAdvice
public class GlobalExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    @ExceptionHandler(GoneException.class)
    @ResponseStatus(HttpStatus.GONE)
    public ApiResponse<Void> handleGone(GoneException exception) {
        return ApiResponse.fail(41000, exception.getMessage());
    }

    @ExceptionHandler(org.springframework.web.servlet.resource.NoResourceFoundException.class)
    @ResponseStatus(HttpStatus.NOT_FOUND)
    public ApiResponse<Void> handleMissingRoute(org.springframework.web.servlet.resource.NoResourceFoundException exception) {
        return ApiResponse.fail(40400, "接口不存在或功能已下线");
    }

    @ExceptionHandler(NotFoundException.class)
    @ResponseStatus(HttpStatus.NOT_FOUND)
    public ApiResponse<Object> handleNotFound(NotFoundException exception) {
        return structuredFail(40400, exception.getMessage(), exception.errorCode(), exception.details());
    }

    @ExceptionHandler(BadRequestException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ApiResponse<Object> handleBadRequest(BadRequestException exception) {
        return structuredFail(40000, exception.getMessage(), exception.errorCode(), exception.details());
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ApiResponse<Void> handleValidation(MethodArgumentNotValidException exception) {
        String message = Optional.ofNullable(exception.getBindingResult().getFieldError())
                .map(FieldError::getDefaultMessage)
                .orElse("请求参数不合法");
        return ApiResponse.fail(40001, message);
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ApiResponse<Void> handleUnreadableJson(HttpMessageNotReadableException exception) {
        return ApiResponse.fail(40002, "请求体不是合法 JSON");
    }

    @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
    @ResponseStatus(HttpStatus.UNSUPPORTED_MEDIA_TYPE)
    public ApiResponse<Void> handleUnsupportedMediaType(HttpMediaTypeNotSupportedException exception) {
        return ApiResponse.fail(41500, "不支持该请求 Content-Type");
    }

    @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
    public ResponseEntity<ApiResponse<Void>> handleMethodNotSupported(
            HttpRequestMethodNotSupportedException exception) {
        ResponseEntity.BodyBuilder builder = ResponseEntity.status(HttpStatus.METHOD_NOT_ALLOWED)
                .contentType(MediaType.APPLICATION_JSON);
        Set<HttpMethod> supported = exception.getSupportedHttpMethods();
        if (supported != null && !supported.isEmpty()) {
            builder.allow(supported.toArray(HttpMethod[]::new));
        }
        return builder.body(ApiResponse.fail(40500, "当前接口不支持该请求方法"));
    }

    @ExceptionHandler(UnauthorizedException.class)
    @ResponseStatus(HttpStatus.UNAUTHORIZED)
    public ApiResponse<Void> handleUnauthorized(UnauthorizedException exception) {
        return ApiResponse.fail(40100, exception.getMessage());
    }

    @ExceptionHandler(ForbiddenException.class)
    @ResponseStatus(HttpStatus.FORBIDDEN)
    public ApiResponse<Object> handleForbidden(ForbiddenException exception) {
        return structuredFail(40300, exception.getMessage(), exception.errorCode(), exception.details());
    }

    @ExceptionHandler(ConflictException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    public ApiResponse<Object> handleConflict(ConflictException exception) {
        return structuredFail(40900, exception.getMessage(), exception.errorCode(), exception.details());
    }

    @ExceptionHandler(ServiceUnavailableException.class)
    @ResponseStatus(HttpStatus.SERVICE_UNAVAILABLE)
    public ApiResponse<Object> handleServiceUnavailable(ServiceUnavailableException exception) {
        return structuredFail(50300, exception.getMessage(), exception.errorCode(), exception.details());
    }

    @ExceptionHandler(DataIntegrityViolationException.class)
    @ResponseStatus(HttpStatus.CONFLICT)
    public ApiResponse<Void> handleDataConflict(DataIntegrityViolationException exception) {
        // 只记类名时，任何唯一键冲突在日志里都长得一模一样，排查只能去翻库；带上根因就能直接看出撞的是哪张表哪个键。
        log.warn("Data integrity conflict: {}", exception.getMostSpecificCause().getMessage(), exception);
        return ApiResponse.fail(40901, "数据刚刚被其他请求占用，请刷新后重试");
    }

    @ExceptionHandler(IllegalArgumentException.class)
    @ResponseStatus(HttpStatus.BAD_REQUEST)
    public ApiResponse<Void> handleBadRequest(IllegalArgumentException exception) {
        return ApiResponse.fail(40000, exception.getMessage());
    }

    @ExceptionHandler(FeishuLoginException.class)
    @ResponseStatus(HttpStatus.BAD_GATEWAY)
    public ApiResponse<Void> handleFeishuLogin(FeishuLoginException exception) {
        log.warn("Feishu login failed: {}", exception.getMessage());
        return ApiResponse.fail(50201, exception.getMessage());
    }

    @ExceptionHandler(FeishuApiException.class)
    @ResponseStatus(HttpStatus.BAD_GATEWAY)
    public ApiResponse<Void> handleFeishuApi(FeishuApiException exception) {
        log.warn("Feishu open API call failed: {}", exception.getMessage());
        return ApiResponse.fail(50203, exception.getMessage());
    }

    @ExceptionHandler(org.springframework.web.server.ResponseStatusException.class)
    public ResponseEntity<ApiResponse<Void>> responseStatus(org.springframework.web.server.ResponseStatusException ex) {
        return ResponseEntity.status(ex.getStatusCode())
                .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                .body(ApiResponse.fail(ex.getStatusCode().value() * 100,
                        ex.getReason() == null ? "请求暂不可用" : ex.getReason()));
    }

    @ExceptionHandler(Exception.class)
    @ResponseStatus(HttpStatus.INTERNAL_SERVER_ERROR)
    public ApiResponse<Void> handleUnexpected(Exception exception) {
        log.error("Unhandled application error", exception);
        return ApiResponse.fail(50000, "系统繁忙，请稍后重试");
    }

    private static ApiResponse<Object> structuredFail(
            int code, String message, String errorCode, Map<String, Object> details) {
        if (errorCode == null || errorCode.isBlank()) {
            return ApiResponse.fail(code, message);
        }
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("errorCode", errorCode);
        if (details != null && !details.isEmpty()) {
            data.putAll(details);
        }
        return ApiResponse.fail(code, message, data);
    }
}
