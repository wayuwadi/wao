package cn.wayuwa.wao.service;

import java.util.List;

import cn.wayuwa.wao.dto.GroupWebhookCard;
import cn.wayuwa.wao.feishu.FeishuWebhookNotifier.Card;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.http.MediaType;
import org.springframework.test.web.client.MockRestServiceServer;
import org.springframework.web.client.RestClient;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.client.match.MockRestRequestMatchers.requestTo;
import static org.springframework.test.web.client.response.MockRestResponseCreators.withSuccess;

class QuotaGroupWebhookNotifierTest {
    @ParameterizedTest
    @CsvSource({"'{\"code\":0,\"data\":12}', true", "'{\"code\":0}', false", "'{\"code\":1,\"data\":12}', false"})
    void sendsACompatibleCardAndRequiresAMessageSequence(String response, boolean accepted) {
        String url = "https://wao.example/api/public/group-hook/" + "a".repeat(64);
        RestClient.Builder builder = RestClient.builder();
        MockRestServiceServer server = MockRestServiceServer.bindTo(builder).build();
        var notifier = new QuotaGroupWebhookNotifier(builder.build(), url);
        var json = new ObjectMapper();
        server.expect(requestTo(url)).andExpect(request -> {
            var sent = json.readTree(((org.springframework.mock.http.client.MockClientHttpRequest) request).getBodyAsString());
            assertThat(sent.path("msg_type").asText()).isEqualTo("interactive");
            var rendered = json.treeToValue(sent.path("card"), GroupWebhookCard.class).render();
            assertThat(rendered.body()).contains("Agy 额度已刷新", "额度来源：Agy", "2% → 100%", "查看首页额度")
                    .doesNotContain("**");
        }).andRespond(withSuccess(response, MediaType.APPLICATION_JSON));

        assertThat(notifier.send(new Card("Agy 额度已刷新", "green", List.of(List.of("额度来源", "Agy")),
                "- **Gemini**：2% → 100%", "查看首页额度", "https://wao.example/"))).isEqualTo(accepted);
        server.verify();
    }
}
