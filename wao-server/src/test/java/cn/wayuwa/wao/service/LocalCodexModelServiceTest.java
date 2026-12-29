package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.api.condition.EnabledIfSystemProperty;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.util.ReflectionTestUtils;

class LocalCodexModelServiceTest {
    @TempDir Path directory;
    final ObjectMapper json = new ObjectMapper();
    final List<LocalCodexModelService.Model> models = List.of(
            new LocalCodexModelService.Model("gpt-6.1-sol", "GPT-6.1 Sol"),
            new LocalCodexModelService.Model("gpt-6-astra", "GPT-6 Astra"));
    LocalCodexModelService service() {
        return spy(new LocalCodexModelService(new MockEnvironment()
                .withProperty("wao.ai.local-notes.enabled", "true")
                .withProperty("wao.ai.local-notes.directory", directory.toString()), json));
    }
    @Test void discoversNewModelsAndRejectsHiddenOrMalformedRows() throws Exception {
        var result = LocalCodexModelService.normalize(json.readTree("""
            {"data":[{"model":"gpt-6.1-sol","displayName":"GPT-6.1 Sol","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"medium"},{"reasoningEffort":"high"}]},
            {"model":"gpt-future-model","displayName":"未来模型"},
            {"model":"hidden","hidden":true},{"model":"--unsafe flag"},{}]}
            """));
        assertThat(result).extracting(LocalCodexModelService.Model::id).containsExactly("gpt-6.1-sol", "gpt-future-model");
        assertThat(result.get(0).reasoningEfforts()).containsExactly("low", "medium", "high");
        assertThat(result.get(1).reasoningEfforts()).containsExactly("medium");
    }
    @Test void preservesExactSelectionAndDoesNotSilentlyFallback() throws Exception {
        var service = service(); doReturn(models).when(service).readModels();
        assertThat(service.validate("gpt-6.1-sol")).isEqualTo("gpt-6.1-sol");
        assertThat(service.validate(null)).isEqualTo("gpt-6-astra");
        assertThatThrownBy(() -> service.validate("gpt-no-longer-available")).hasMessageContaining("重新选择");
        verify(service, times(1)).readModels();
    }
    @Test void rejectsUnsupportedEffortForSelectedModel() throws Exception {
        var service = service();
        doReturn(List.of(new LocalCodexModelService.Model("gpt-6.1-sol", "GPT-6.1 Sol", List.of("low", "medium", "high"))))
                .when(service).readModels();
        assertThat(service.validateEffort("gpt-6.1-sol", null)).isEqualTo("medium");
        assertThat(service.validateEffort("gpt-6.1-sol", "high")).isEqualTo("high");
        assertThatThrownBy(() -> service.validateEffort("gpt-6.1-sol", "max")).hasMessageContaining("不支持");
    }
    @Test void failureRetainsLastSuccessIncludingAcrossRestartAndRecovers() throws Exception {
        var first = service(); doReturn(models).when(first).readModels();
        String at = first.catalog().updatedAt();
        var restarted = service(); doThrow(new IOException()).when(restarted).readModels();
        assertThat(restarted.catalog().stale()).isTrue();
        assertThat(restarted.catalog().updatedAt()).isEqualTo(at);
        assertThat(restarted.validate("gpt-6.1-sol")).isEqualTo("gpt-6.1-sol");
        doReturn(List.of(new LocalCodexModelService.Model("gpt-future-model", "未来模型"))).when(restarted).readModels();
        ReflectionTestUtils.setField(restarted, "nextRead", 0L);
        assertThat(restarted.catalog().stale()).isFalse();
        assertThat(restarted.validate("gpt-future-model")).isEqualTo("gpt-future-model");
    }
    @Test void initialFailureAndEmptyCatalogAreNotPresentedAsSuccess() throws Exception {
        var service = service(); doReturn(List.of()).when(service).readModels();
        assertThat(service.catalog().stale()).isTrue();
        assertThat(service.catalog().updatedAt()).isNull();
        assertThatThrownBy(() -> service.validate(null)).hasMessageContaining("本机 Codex");
    }
    @Test void disabledServiceDoesNotStartCodex() throws Exception {
        var service = spy(new LocalCodexModelService(new MockEnvironment(), json));
        assertThat(service.catalog().models()).isEmpty(); verify(service, never()).readModels();
    }
    @Test void runtimeFallbackWhenDefaultOrSavedModelMissingWhileStrictValidateStillRejects() throws Exception {
        var service = service();
        doReturn(List.of(
                new LocalCodexModelService.Model("gpt-5.4", "GPT-5.4", List.of("low", "medium", "high")),
                new LocalCodexModelService.Model("gpt-5.4-mini", "GPT-5.4 Mini", List.of("low", "medium"))))
                .when(service).readModels();

        var fromDefault = service.resolveForExecution(null, "medium");
        assertThat(fromDefault.model()).isEqualTo("gpt-5.4");
        assertThat(fromDefault.reasoningEffort()).isEqualTo("medium");
        assertThat(fromDefault.modelFallback()).isTrue();
        assertThat(fromDefault.effortFallback()).isFalse();

        var fromExpired = service.resolveForExecution("gpt-expired-legacy", "high");
        assertThat(fromExpired.model()).isEqualTo("gpt-5.4");
        assertThat(fromExpired.reasoningEffort()).isEqualTo("high");
        assertThat(fromExpired.modelFallback()).isTrue();
        assertThat(fromExpired.effortFallback()).isFalse();

        // 显式保存严格校验语义保持不变
        assertThatThrownBy(() -> service.validate(null)).hasMessageContaining("重新选择");
        assertThatThrownBy(() -> service.validate("gpt-expired-legacy")).hasMessageContaining("重新选择");
    }
    @Test void runtimeFallbackPrefersDefaultModelWhenSavedModelExpired() throws Exception {
        var service = service();
        doReturn(models).when(service).readModels();

        var resolved = service.resolveForExecution("gpt-expired-legacy", "medium");
        assertThat(resolved.model()).isEqualTo("gpt-6-astra");
        assertThat(resolved.modelFallback()).isTrue();
        assertThat(resolved.effortFallback()).isFalse();
        assertThatThrownBy(() -> service.validate("gpt-expired-legacy")).hasMessageContaining("重新选择");
    }
    @Test void runtimeRefreshesStaleCacheOnceAndMatchesOriginalModel() throws Exception {
        var service = service();
        doReturn(List.of(new LocalCodexModelService.Model("gpt-5.4", "GPT-5.4", List.of("medium"))))
                .doReturn(List.of(
                        new LocalCodexModelService.Model("gpt-5.4", "GPT-5.4", List.of("medium")),
                        new LocalCodexModelService.Model("gpt-6.1-sol", "GPT-6.1 Sol", List.of("low", "medium", "high"))))
                .when(service).readModels();

        assertThat(service.catalog().models()).extracting(LocalCodexModelService.Model::id).containsExactly("gpt-5.4");

        var resolved = service.resolveForExecution("gpt-6.1-sol", "high");
        assertThat(resolved.model()).isEqualTo("gpt-6.1-sol");
        assertThat(resolved.reasoningEffort()).isEqualTo("high");
        assertThat(resolved.modelFallback()).isFalse();
        assertThat(resolved.effortFallback()).isFalse();
        verify(service, times(2)).readModels();
    }
    @Test void runtimeEffortFallsBackToMediumOrFirstSupportedWhenUnsupported() throws Exception {
        var service = service();
        doReturn(List.of(
                new LocalCodexModelService.Model("gpt-5.4-fast", "GPT-5.4 Fast", List.of("low", "high")),
                new LocalCodexModelService.Model("gpt-5.4-pro", "GPT-5.4 Pro", List.of("low", "medium", "high"))))
                .when(service).readModels();

        // 目标模型支持 medium 时优先回退 medium
        var toMedium = service.resolveForExecution("gpt-5.4-pro", "xhigh");
        assertThat(toMedium.model()).isEqualTo("gpt-5.4-pro");
        assertThat(toMedium.reasoningEffort()).isEqualTo("medium");
        assertThat(toMedium.modelFallback()).isFalse();
        assertThat(toMedium.effortFallback()).isTrue();

        // 回退模型不含 medium 时取该模型首个支持值
        var toFirst = service.resolveForExecution(null, "xhigh");
        assertThat(toFirst.model()).isEqualTo("gpt-5.4-fast");
        assertThat(toFirst.reasoningEffort()).isEqualTo("low");
        assertThat(toFirst.modelFallback()).isTrue();
        assertThat(toFirst.effortFallback()).isTrue();

        // 显式保存思考深度严格校验保持不变
        assertThatThrownBy(() -> service.validateEffort("gpt-5.4-fast", "xhigh")).hasMessageContaining("不支持");
    }
    @Test @EnabledIfSystemProperty(named="wao.test.codex", matches=".+")
    void realLoggedInCodexCatalog() throws Exception {
        var service = new LocalCodexModelService(new MockEnvironment()
                .withProperty("wao.ai.local-notes.enabled", "true")
                .withProperty("wao.ai.local-notes.executable", System.getProperty("wao.test.codex"))
                .withProperty("wao.ai.local-notes.directory", directory.toString()), json);
        var catalog = service.catalog();
        assertThat(catalog.stale()).as(catalog.message()).isFalse();
        assertThat(catalog.models()).extracting(LocalCodexModelService.Model::id).contains("gpt-6.1-sol", "gpt-6-astra");
        assertThat(catalog.models().stream().filter(model -> model.id().equals("gpt-6.1-sol")).findFirst().orElseThrow()
                .reasoningEfforts()).contains("medium");
        System.out.println("CODEX_MODEL_IDS=" + catalog.models().stream().map(LocalCodexModelService.Model::id).toList());
    }
}
