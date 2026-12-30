package cn.wayuwa.wao.gateway.config;

import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.cloud.gateway.route.RouteLocator;
import org.springframework.cloud.gateway.route.builder.RouteLocatorBuilder;
import org.springframework.cloud.gateway.support.RouteMetadataUtils;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * LiveKit SFU 信令反向代理路由：
 * <ul>
 *   <li>匹配 {@code /livekit-rtc/**}，优先级（{@link #ROUTE_ORDER}）高于 SPA 回退与普通业务路由；</li>
 *   <li>不走 WAO Cookie/Session 登录拦截器（LiveKit 自行校验签名 HS256 JWT {@code access_token}）；</li>
 *   <li>通过 {@code StripPrefix=1} 剥离 {@code /livekit-rtc}，使 {@code /livekit-rtc/rtc?...} 与
 *       {@code /livekit-rtc/rtc/validate?...} 准确到达上游 {@code /rtc?...} 与 {@code /rtc/validate?...}；</li>
 *   <li>由 Spring Cloud Gateway 自动完成 WebSocket 升级（{@code Upgrade} / {@code Connection} /
 *       {@code Sec-WebSocket-Protocol}）、查询参数与 {@code X-Forwarded-*} 透传，并禁用长连接响应超时切断。</li>
 * </ul>
 */
@Configuration
@EnableConfigurationProperties(LiveKitGatewayProperties.class)
public class LiveKitGatewayConfig {

    public static final String ROUTE_ID = "wao-livekit-rtc";
    public static final String PATH_PATTERN = "/livekit-rtc/**";
    public static final int ROUTE_ORDER = -100;

    @Bean
    public RouteLocator liveKitRouteLocator(
            RouteLocatorBuilder builder,
            LiveKitGatewayProperties properties) {
        return builder.routes()
                .route(ROUTE_ID, route -> route
                        .order(ROUTE_ORDER)
                        .path(PATH_PATTERN)
                        .filters(filters -> filters.stripPrefix(1))
                        .metadata(RouteMetadataUtils.CONNECT_TIMEOUT_ATTR, properties.connectTimeoutMs())
                        .metadata(RouteMetadataUtils.RESPONSE_TIMEOUT_ATTR, properties.responseTimeoutMs())
                        .uri(properties.upstreamUrl()))
                .build();
    }
}
