package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.time.LocalDate;
import java.util.Map;

import cn.wayuwa.wao.feishu.FeishuOpenApiClient;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

class FeishuChatSyncServiceTest {

    private static final LocalDate DAY = LocalDate.of(2026, 7, 25);

    private final SettingService settings = mock(SettingService.class);
    private final FeishuOpenApiClient feishu = mock(FeishuOpenApiClient.class);
    private final FeishuChatSyncService service = new FeishuChatSyncService(settings, feishu, new ObjectMapper());

    @Test
    void retiredEntryPointsNeverReadFeishuOrWriteKnowledge() {
        assertThatThrownBy(() -> service.syncDay(DAY)).hasMessageContaining("已停用");
        assertThat(service).isNotInstanceOf(JobHandler.class);
        assertThatThrownBy(() -> service.syncDaySilently(DAY, "chat", "kb", () -> {})).hasMessageContaining("已停用");
        assertThatThrownBy(() -> service.syncDays(DAY, DAY.plusDays(1))).hasMessageContaining("已停用");
        assertThatThrownBy(service::requireSyncAvailable).hasMessageContaining("已停用");
        verifyNoInteractions(settings, feishu);
    }

    @Test
    void taskCollectionConfigurationStillMasksSecret() {
        when(settings.getAll(any())).thenReturn(Map.of(
                SettingService.CHAT_SYNC_APP_ID, "app", SettingService.CHAT_SYNC_APP_SECRET, "secret-value",
                SettingService.CHAT_SYNC_CHAT_ID, "chat"));
        assertThat(service.config().appSecretSet()).isTrue();
        assertThat(service.config().appSecretMask()).doesNotContain("secret-value");
        assertThat(service.config().chatId()).isEqualTo("chat");
        verifyNoInteractions(feishu);
    }

}
