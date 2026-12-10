package cn.wayuwa.wao.dto;

import cn.wayuwa.wao.common.BadRequestException;
import org.springframework.web.util.HtmlUtils;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.List;
import java.util.StringJoiner;

/** Supported Feishu v1 card elements for incoming group notifications. */
public record GroupWebhookCard(Header header, List<Element> elements) {
    public record Header(Text title) {}
    public record Text(String tag, String content) {}
    public record Element(String tag, Text text, List<Button> actions) {}
    public record Button(String tag, Text text, String url) {}
    public record Message(String body, String richBody) {}

    public Message render() {
        String title = plain(header == null ? null : header.title(), 200);
        if (elements == null || elements.isEmpty() || elements.size() > 12) {
            throw new BadRequestException("卡片需要 1 至 12 个元素");
        }
        StringJoiner body = new StringJoiner("\n").add(title);
        StringBuilder html = new StringBuilder("<p><strong>")
                .append(HtmlUtils.htmlEscape(title)).append("</strong></p>");
        for (Element element : elements) {
            if (element != null && "div".equals(element.tag())) {
                String paragraph = plain(element.text(), 4000);
                body.add(paragraph);
                html.append("<p>").append(HtmlUtils.htmlEscape(paragraph)).append("</p>");
            } else if (element != null && "action".equals(element.tag())) {
                if (element.actions() == null || element.actions().isEmpty() || element.actions().size() > 4) {
                    throw new BadRequestException("操作区需要 1 至 4 个链接按钮");
                }
                html.append("<p>");
                for (Button button : element.actions()) {
                    if (button == null || !"button".equals(button.tag())) throw new BadRequestException("仅支持链接按钮");
                    String label = plain(button.text(), 80);
                    String url = httpsUrl(button.url());
                    body.add(label + " " + url);
                    html.append("<a href=\"").append(HtmlUtils.htmlEscape(url)).append("\">")
                            .append(HtmlUtils.htmlEscape(label)).append("</a> ");
                }
                html.append("</p>");
            } else {
                throw new BadRequestException("仅支持 div 和 action 卡片元素");
            }
        }
        return new Message(body.toString(), html.toString());
    }

    private static String plain(Text text, int max) {
        if (text == null || !"plain_text".equals(text.tag()) || text.content() == null
                || text.content().isBlank() || text.content().length() > max) {
            throw new BadRequestException("请提供长度不超过 " + max + " 的 plain_text 卡片文字");
        }
        return text.content().strip();
    }

    private static String httpsUrl(String url) {
        if (url != null && url.length() <= 2048) {
            try {
                URI uri = new URI(url);
                if ("https".equalsIgnoreCase(uri.getScheme()) && uri.getHost() != null && uri.getRawUserInfo() == null) {
                    return url;
                }
            } catch (URISyntaxException ignored) {
                // Report URL errors in the same format as other invalid card fields.
            }
        }
        throw new BadRequestException("卡片按钮需要有效的 HTTPS 地址");
    }
}
