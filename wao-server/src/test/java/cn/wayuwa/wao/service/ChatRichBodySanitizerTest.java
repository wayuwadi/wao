package cn.wayuwa.wao.service;

import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class ChatRichBodySanitizerTest {

    @Test
    void stripsXssTagsInlineStyleEventHandlersAndDangerousProtocols() {
        String dirty = "<p style=\"color:red;font-size:99px\" onclick=\"alert(1)\">正文</p>"
                + "<script>alert('xss')</script>"
                + "<iframe src=\"https://evil.test\" srcdoc=\"<script>1</script>\">evil</iframe>"
                + "<svg onload=\"alert(2)\"><path d=\"M0 0\"/></svg>"
                + "<img src=\"x\" onerror=\"alert(3)\">"
                + "<a href=\"javascript:alert(4)\" onmouseover=\"x()\">js链接</a>"
                + "<a href=\"java&#x09;script:alert(5)\">混淆js</a>"
                + "<a href=\"&#106;avascript:alert(6)\">实体js</a>"
                + "<a href=\"data:text/html,<script>1</script>\">data链接</a>"
                + "<a href=\"vbscript:msgbox(1)\">vb链接</a>";

        String clean = ChatRichBodySanitizer.sanitize(dirty);

        assertThat(clean)
                .isEqualTo("<p>正文</p><a>js链接</a><a>混淆js</a><a>实体js</a><a>data链接</a><a>vb链接</a>");
        assertThat(clean).doesNotContainIgnoringCase("script");
        assertThat(clean).doesNotContainIgnoringCase("iframe");
        assertThat(clean).doesNotContainIgnoringCase("svg");
        assertThat(clean).doesNotContainIgnoringCase("style");
        assertThat(clean).doesNotContainIgnoringCase("onclick");
        assertThat(clean).doesNotContainIgnoringCase("onerror");
        assertThat(clean).doesNotContainIgnoringCase("javascript:");
        assertThat(clean).doesNotContainIgnoringCase("alert(");
    }

    @Test
    void preservesAllowedTagsValidEnumsLinksImageChipsAndCustomEmoji() {
        String valid = "<h1>一级</h1><h2>二级</h2><h3>三级</h3>"
                + "<p><strong>加粗</strong><b>粗</b><em>斜体</em><i>斜</i><u>下划线</u><s>删除线</s></p>"
                + "<p><span data-chat-size=\"SM\" data-chat-color=\"Blue\">大蓝字</span>"
                + "<span data-chat-size=\"md\" data-chat-color=\"gray\">灰</span>"
                + "<span data-chat-size=\"lg\" data-chat-color=\"red\">红</span>"
                + "<span data-chat-color=\"orange\">橙</span>"
                + "<span data-chat-color=\"green\">绿</span>"
                + "<span data-chat-color=\"purple\">紫</span></p>"
                + "<ul><li>无序</li></ul><ol><li>有序</li></ol>"
                + "<blockquote>引用<br>换行</blockquote>"
                + "<pre><code>const x = 1;</code></pre><hr>"
                + "<a href=\"https://example.com/a?x=1&amp;y=2\">外链</a>"
                + "<a href=\"http://example.org\">HTTP</a>"
                + "<span data-chat-attachment=\"0\" aria-label=\"shot.png\"></span>"
                + "<span data-chat-attachment-key=\"k_1-2\" aria-label=\"draft.png\"></span>"
                + "<span data-chat-emoji=\"BLUSH\" aria-label=\"呲牙\">😁</span>";

        String clean = ChatRichBodySanitizer.sanitize(valid);

        assertThat(clean).contains("<h1>一级</h1><h2>二级</h2><h3>三级</h3>");
        assertThat(clean).contains("<span data-chat-size=\"sm\" data-chat-color=\"blue\">大蓝字</span>");
        assertThat(clean).contains("<span data-chat-size=\"md\" data-chat-color=\"gray\">灰</span>");
        assertThat(clean).contains("<span data-chat-size=\"lg\" data-chat-color=\"red\">红</span>");
        assertThat(clean).contains("<span data-chat-color=\"orange\">橙</span>");
        assertThat(clean).contains("<span data-chat-color=\"green\">绿</span>");
        assertThat(clean).contains("<span data-chat-color=\"purple\">紫</span>");
        assertThat(clean).contains("<ul><li>无序</li></ul><ol><li>有序</li></ol>");
        assertThat(clean).contains("<blockquote>引用<br>换行</blockquote>");
        assertThat(clean).contains("<pre><code>const x = 1;</code></pre><hr>");
        assertThat(clean).contains("<a href=\"https://example.com/a?x=1&amp;y=2\">外链</a>");
        assertThat(clean).contains("<a href=\"http://example.org\">HTTP</a>");
        assertThat(clean).contains("<span data-chat-attachment=\"0\" aria-label=\"shot.png\"></span>");
        assertThat(clean).contains("<span data-chat-attachment-key=\"k_1-2\" aria-label=\"draft.png\"></span>");
        assertThat(clean).contains("<span data-chat-emoji=\"BLUSH\" aria-label=\"呲牙\">😁</span>");
    }

    @Test
    void stripsInvalidEnumsAndNonWhitelistedAttributesAndTags() {
        String dirty = "<div class=\"box\" id=\"x\">"
                + "<span data-chat-size=\"xl\" data-chat-color=\"#ff0000\" data-private=\"secret\">非法枚举</span>"
                + "<span data-chat-size=\"18px\" data-chat-color=\"pink\">越界</span>"
                + "<p href=\"https://example.com\" data-chat-attachment=\"0\" data-chat-emoji=\"OK\">错位属性</p>"
                + "<span data-chat-attachment=\"abc\">非法图号</span>"
                + "<h4>降级标签</h4>"
                + "<!-- secret comment -->"
                + "</div>";

        String clean = ChatRichBodySanitizer.sanitize(dirty);

        assertThat(clean).isEqualTo(
                "<span>非法枚举</span><span>越界</span><p>错位属性</p><span>非法图号</span>降级标签");
    }

    @Test
    void returnsEmptyForBlankOrPureScriptPayloadAndClosesUnclosedTags() {
        assertThat(ChatRichBodySanitizer.sanitize(null)).isEmpty();
        assertThat(ChatRichBodySanitizer.sanitize("   ")).isEmpty();
        assertThat(ChatRichBodySanitizer.sanitize("<script>alert(1)</script><style>body{}</style>")).isEmpty();
        assertThat(ChatRichBodySanitizer.sanitize("<p><strong>未闭合")).isEqualTo("<p><strong>未闭合</strong></p>");
    }
}
