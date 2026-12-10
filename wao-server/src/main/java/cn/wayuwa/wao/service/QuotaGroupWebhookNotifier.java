package cn.wayuwa.wao.service;

import java.net.URI;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import cn.wayuwa.wao.dto.GroupWebhookCard;
import cn.wayuwa.wao.dto.GroupWebhookCard.Button;
import cn.wayuwa.wao.dto.GroupWebhookCard.Element;
import cn.wayuwa.wao.dto.GroupWebhookCard.Header;
import cn.wayuwa.wao.dto.GroupWebhookCard.Text;
import cn.wayuwa.wao.feishu.FeishuWebhookNotifier.Card;
import com.fasterxml.jackson.databind.JsonNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.client.RestClient;

@Component
public class QuotaGroupWebhookNotifier {
    private static final Logger log = LoggerFactory.getLogger(QuotaGroupWebhookNotifier.class);
    private final RestClient client;
    private final boolean configured;
    private final URI endpoint;

    @Autowired
    public QuotaGroupWebhookNotifier(RestClient.Builder builder,
            @Value("${wao.notifications.quota-group-webhook-url:}") String url) {
        this(buildClient(builder), url);
    }

    QuotaGroupWebhookNotifier(RestClient client, String url) {
        this.client = client;
        this.configured = StringUtils.hasText(url);
        this.endpoint = configured ? endpoint(url.strip()) : null;
        if (endpoint != null) log.info("额度刷新通知使用 WAO 群机器人");
        else if (configured) log.warn("额度刷新通知的 WAO 群地址无效");
    }

    boolean configured() {
        return configured;
    }

    boolean send(Card card) {
        if (endpoint == null) return false;
        try {
            JsonNode result = client.post().uri(endpoint).contentType(MediaType.APPLICATION_JSON)
                    .body(Map.of("msg_type", "interactive", "card", payload(card)))
                    .retrieve().body(JsonNode.class);
            if (result != null && result.path("code").asInt(-1) == 0
                    && result.path("data").isIntegralNumber() && result.path("data").asLong() > 0) {
                log.info("额度刷新通知已通过 WAO 群机器人投递，消息序号 {}", result.path("data").asLong());
                return true;
            }
            log.warn("额度刷新通知未获 WAO 群确认，保留基线等待重试");
        } catch (RuntimeException ex) {
            log.warn("额度刷新通知投递到 WAO 群失败，保留基线等待重试：{}", ex.getClass().getSimpleName());
        }
        return false;
    }

    private static GroupWebhookCard payload(Card card) {
        List<Element> elements = new ArrayList<>();
        for (List<String> field : card.fields()) {
            elements.add(new Element("div", text(field.get(0) + "：" + field.get(1)), null));
        }
        elements.add(new Element("div", text(card.body().replace("**", "")), null));
        if (card.linkUrl() != null && card.linkUrl().startsWith("https://")) {
            elements.add(new Element("action", null, List.of(new Button("button", text(card.linkText()), card.linkUrl()))));
        }
        return new GroupWebhookCard(new Header(text(card.title())), elements);
    }

    private static Text text(String value) {
        return new Text("plain_text", value);
    }

    private static URI endpoint(String value) {
        try {
            URI uri = URI.create(value);
            if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null
                    && uri.getRawUserInfo() == null && uri.getRawQuery() == null && uri.getRawFragment() == null
                    && uri.getRawPath() != null && uri.getRawPath().matches("/api/public/group-hook/[a-f0-9]{64}")) {
                return uri;
            }
        } catch (IllegalArgumentException ignored) {
            // 地址包含凭据，只记录配置状态。
        }
        return null;
    }

    private static RestClient buildClient(RestClient.Builder builder) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(3));
        factory.setReadTimeout(Duration.ofSeconds(5));
        return builder.clone().requestFactory(factory).build();
    }
}
