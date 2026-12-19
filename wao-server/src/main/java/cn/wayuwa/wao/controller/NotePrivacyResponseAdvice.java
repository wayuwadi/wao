package cn.wayuwa.wao.controller;

import java.util.regex.Pattern;
import org.springframework.core.MethodParameter;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.converter.HttpMessageConverter;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.http.server.ServletServerHttpRequest;
import org.springframework.http.server.ServletServerHttpResponse;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.servlet.mvc.method.annotation.ResponseBodyAdvice;

/** 在 ResponseEntity 写出之前强制覆盖私有素材的历史公开缓存头。 */
@RestControllerAdvice
public class NotePrivacyResponseAdvice implements ResponseBodyAdvice<Object> {
    private static final Pattern PUBLIC_SHARES_PATH =
            Pattern.compile("/api/(?:docs|drawings)/[^/]+/public-shares(?:/[^/]+)?");
    private static final Pattern READONLY_REVALIDATED_ASSET_PATH =
            Pattern.compile("/api/(?:images/[^/]+/(?:raw|preview)|files/[^/]+/download)");

    @Override
    public boolean supports(MethodParameter parameter, Class<? extends HttpMessageConverter<?>> converter) {
        return true;
    }

    @Override
    public Object beforeBodyWrite(Object body, MethodParameter parameter, MediaType media,
            Class<? extends HttpMessageConverter<?>> converter, ServerHttpRequest request, ServerHttpResponse response) {
        String path = request.getURI().getPath();
        boolean privateNoteAsset = request instanceof ServletServerHttpRequest servlet
                && Boolean.TRUE.equals(servlet.getServletRequest().getAttribute("wao.private-note-asset"));
        if (path.startsWith("/api/share/") || PUBLIC_SHARES_PATH.matcher(path).matches() || privateNoteAsset) {
            boolean revalidatedPrivateAsset = privateNoteAsset
                    && "GET".equalsIgnoreCase(request.getMethod().name())
                    && READONLY_REVALIDATED_ASSET_PATH.matcher(path).matches()
                    && response.getHeaders().getETag() != null;
            String cacheControl = revalidatedPrivateAsset ? "private, no-cache" : "private, no-store";
            // MVC 写头时可能追加到拦截器已设置的 Servlet 响应，须同步覆盖底层旧值且避免重复写出同名头。
            if (response instanceof ServletServerHttpResponse servletResponse) {
                var raw = servletResponse.getServletResponse();
                raw.setHeader(HttpHeaders.CACHE_CONTROL, cacheControl);
                raw.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
                raw.setHeader("Referrer-Policy", "no-referrer");
                response.getHeaders().remove(HttpHeaders.CACHE_CONTROL);
                response.getHeaders().remove("X-Robots-Tag");
                response.getHeaders().remove("Referrer-Policy");
            } else {
                response.getHeaders().set(HttpHeaders.CACHE_CONTROL, cacheControl);
                response.getHeaders().set("X-Robots-Tag", "noindex, nofollow, noarchive");
                response.getHeaders().set("Referrer-Policy", "no-referrer");
            }
        }
        return body;
    }
}
