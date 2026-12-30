package cn.wayuwa.wao.gateway.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.context.properties.source.MapConfigurationPropertySource;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.cloud.gateway.route.Route;
import org.springframework.cloud.gateway.route.RouteLocator;
import org.springframework.cloud.gateway.support.RouteMetadataUtils;
import org.springframework.http.HttpHeaders;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.reactive.server.WebTestClient;
import org.springframework.web.reactive.socket.WebSocketMessage;
import org.springframework.web.reactive.socket.client.ReactorNettyWebSocketClient;
import reactor.core.publisher.Mono;
import reactor.netty.DisposableServer;
import reactor.netty.http.server.HttpServer;

/**
 * 验证 {@code /livekit-rtc/**} 网关路由匹配、前缀剥离、WebSocket Upgrade/Connection/Subprotocol 透传与上游配置覆盖。
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {
                "spring.cloud.nacos.discovery.enabled=false",
                "server.ssl.enabled=false"
        })
class LiveKitGatewayRouteTest {

    private static final AtomicReference<String> LAST_HTTP_URI = new AtomicReference<>();
    private static final AtomicReference<String> LAST_WS_URI = new AtomicReference<>();
    private static final AtomicReference<String> LAST_WS_UPGRADE = new AtomicReference<>();
    private static final AtomicReference<String> LAST_WS_CONNECTION = new AtomicReference<>();
    private static final AtomicReference<String> LAST_WS_PROTOCOL = new AtomicReference<>();
    private static final AtomicReference<String> LAST_WS_FORWARDED_FOR = new AtomicReference<>();
    private static final AtomicReference<String> LAST_HTTP_FORWARDED_HOST = new AtomicReference<>();

    private static DisposableServer upstream;

    private static synchronized DisposableServer ensureUpstream() {
        if (upstream == null) {
            upstream = HttpServer.create()
                    .host("127.0.0.1")
                    .port(0)
                    .handle((req, res) -> {
                        String upgrade = req.requestHeaders().get("Upgrade");
                        if ("websocket".equalsIgnoreCase(upgrade)) {
                            LAST_WS_URI.set(req.uri());
                            LAST_WS_UPGRADE.set(upgrade);
                            LAST_WS_CONNECTION.set(req.requestHeaders().get("Connection"));
                            LAST_WS_PROTOCOL.set(req.requestHeaders().get("Sec-WebSocket-Protocol"));
                            LAST_WS_FORWARDED_FOR.set(req.requestHeaders().get("X-Forwarded-For"));
                            String subprotocol = req.requestHeaders().get("Sec-WebSocket-Protocol");
                            var spec = reactor.netty.http.server.WebsocketServerSpec.builder();
                            if (subprotocol != null && !subprotocol.isBlank()) {
                                spec.protocols(subprotocol);
                            }
                            return res.sendWebsocket((inbound, outbound) ->
                                    outbound.sendString(inbound.receive().asString().map(msg -> "echo:" + msg)),
                                    spec.build());
                        }
                        LAST_HTTP_URI.set(req.uri());
                        LAST_HTTP_FORWARDED_HOST.set(req.requestHeaders().get("X-Forwarded-Host"));
                        return res.status(200)
                                .header("Content-Type", "text/plain")
                                .sendString(Mono.just("validated:" + req.uri()));
                    })
                    .bindNow();
        }
        return upstream;
    }

    @DynamicPropertySource
    static void registerUpstream(DynamicPropertyRegistry registry) {
        int port = ensureUpstream().port();
        registry.add("wao.media.livekit.upstream-url", () -> "http://127.0.0.1:" + port);
    }

    @AfterAll
    static void shutdownUpstream() {
        if (upstream != null) {
            upstream.disposeNow();
            upstream = null;
        }
    }

    @LocalServerPort
    private int gatewayPort;

    @Autowired
    private RouteLocator routeLocator;

    @Autowired
    private LiveKitGatewayProperties liveKitGatewayProperties;

    @Test
    void defaultAndOverrideUpstreamUrlPropertiesWork() {
        var defaults = LiveKitGatewayProperties.defaults();
        assertThat(defaults.upstreamUrl()).isEqualTo("http://127.0.0.1:7880");
        assertThat(defaults.responseTimeoutMs()).isEqualTo(-1L);

        var blank = new Binder(new MapConfigurationPropertySource(Map.of("wao.media.livekit.upstream-url", "")))
                .bind("wao.media.livekit", LiveKitGatewayProperties.class)
                .orElse(LiveKitGatewayProperties.defaults());
        assertThat(blank.upstreamUrl()).isEqualTo("http://127.0.0.1:7880");

        var custom = new Binder(new MapConfigurationPropertySource(Map.of(
                "wao.media.livekit.upstream-url", "http://192.168.1.88:7880/")))
                .bind("wao.media.livekit", LiveKitGatewayProperties.class).get();
        assertThat(custom.upstreamUrl()).isEqualTo("http://192.168.1.88:7880");
        assertThat(liveKitGatewayProperties.upstreamUrl()).isEqualTo("http://127.0.0.1:" + upstream.port());
    }

    @Test
    void routeMatchesLiveKitPrefixWithHighPriorityAndLongSessionTimeoutMetadata() {
        List<Route> routes = routeLocator.getRoutes().collectList().block(Duration.ofSeconds(5));
        assertThat(routes).isNotNull();
        Route liveKitRoute = routes.stream()
                .filter(r -> LiveKitGatewayConfig.ROUTE_ID.equals(r.getId()))
                .findFirst()
                .orElseThrow();
        assertThat(liveKitRoute.getOrder()).isEqualTo(LiveKitGatewayConfig.ROUTE_ORDER);
        assertThat(liveKitRoute.getOrder()).isLessThan(0);
        assertThat(liveKitRoute.getUri()).isEqualTo(URI.create("http://127.0.0.1:" + upstream.port()));
        assertThat(liveKitRoute.getMetadata().get(RouteMetadataUtils.RESPONSE_TIMEOUT_ATTR)).isEqualTo(-1L);
    }

    @Test
    void stripsLiveKitPrefixAndPreservesQueryAndForwardedHeadersOnValidateRequest() {
        WebTestClient client = WebTestClient.bindToServer()
                .baseUrl("http://127.0.0.1:" + gatewayPort)
                .build();

        client.get()
                .uri("/livekit-rtc/rtc/validate?access_token=tok123&sdk=js&protocol=15")
                .exchange()
                .expectStatus().isOk()
                .expectBody(String.class)
                .isEqualTo("validated:/rtc/validate?access_token=tok123&sdk=js&protocol=15");

        assertThat(LAST_HTTP_URI.get()).isEqualTo("/rtc/validate?access_token=tok123&sdk=js&protocol=15");
        assertThat(LAST_HTTP_FORWARDED_HOST.get()).contains("127.0.0.1");
    }

    @Test
    void proxiesWebSocketUpgradeWithStrippedPrefixSubprotocolAndForwardedHeaders() {
        ReactorNettyWebSocketClient wsClient = new ReactorNettyWebSocketClient();
        HttpHeaders headers = new HttpHeaders();

        AtomicReference<String> received = new AtomicReference<>();
        URI uri = URI.create("ws://127.0.0.1:" + gatewayPort + "/livekit-rtc/rtc?access_token=ws-jwt-123&auto_subscribe=1");

        wsClient.execute(uri, headers, new org.springframework.web.reactive.socket.WebSocketHandler() {
            @Override
            public List<String> getSubProtocols() {
                return List.of("livekit-signal");
            }

            @Override
            public Mono<Void> handle(org.springframework.web.reactive.socket.WebSocketSession session) {
                return session.send(Mono.just(session.textMessage("ping-livekit")))
                        .thenMany(session.receive()
                                .map(WebSocketMessage::getPayloadAsText)
                                .take(1)
                                .doOnNext(received::set))
                        .then();
            }
        }).block(Duration.ofSeconds(10));

        assertThat(received.get()).isEqualTo("echo:ping-livekit");
        assertThat(LAST_WS_URI.get()).isEqualTo("/rtc?access_token=ws-jwt-123&auto_subscribe=1");
        assertThat(LAST_WS_UPGRADE.get()).isEqualToIgnoringCase("websocket");
        assertThat(LAST_WS_CONNECTION.get()).containsIgnoringCase("Upgrade");
        assertThat(LAST_WS_PROTOCOL.get()).isEqualTo("livekit-signal");
        assertThat(LAST_WS_FORWARDED_FOR.get()).isNotBlank();
    }
}
