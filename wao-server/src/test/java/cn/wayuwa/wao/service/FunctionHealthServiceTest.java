package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.domain.FunctionProductEntity;
import cn.wayuwa.wao.domain.FunctionUsageSummary;
import cn.wayuwa.wao.dto.FunctionIterationInput;
import cn.wayuwa.wao.mapper.FunctionIterationMapper;
import cn.wayuwa.wao.mapper.FunctionProductMapper;
import cn.wayuwa.wao.mapper.FunctionUsageEventMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.IntStream;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

class FunctionHealthServiceTest {
    @BeforeAll
    static void initTableInfo() {
        TableInfoHelper.initTableInfo(
                new MapperBuilderAssistant(new MybatisConfiguration(), ""), FunctionProductEntity.class);
    }

    private final FunctionProductMapper products = mock(FunctionProductMapper.class);
    private final FunctionUsageEventMapper usage = mock(FunctionUsageEventMapper.class);
    private final FunctionIterationMapper iterations = mock(FunctionIterationMapper.class);
    private final FunctionHealthService service = new FunctionHealthService(products, usage, iterations);

    @Test
    void emptySnapshotUsesDefaultOneWithoutInventingUsage() {
        when(usage.summarize(eq("member-a"), any())).thenReturn(List.of());
        when(products.selectList(any())).thenReturn(List.of());

        var overview = service.overview("member-a");

        assertThat(overview.recentOpens()).isZero();
        assertThat(overview.functions()).extracting("featureId")
                .contains("projects", "automation")
                .doesNotContain("crawler-capabilities", "account-resources", "infrastructure");
        assertThat(overview.functions()).allSatisfy(item -> {
            assertThat(item.score()).isEqualTo(1);
            assertThat(item.recentOpens()).isZero();
            assertThat(item.insightLevel()).isEqualTo("UNKNOWN");
            assertThat(item.insight()).contains("暂不建议下线");
        });
        verify(usage).summarize(eq("member-a"), any(LocalDateTime.class));
    }

    @Test
    void memberUsageCreatesGroundedLowAndHighPriorityHints() {
        FunctionUsageSummary navigation = summary("navigation", 40, 40);
        FunctionUsageSummary projects = summary("projects", 1, 1);
        when(usage.summarize(eq("member-a"), any())).thenReturn(List.of(navigation, projects));
        when(products.selectList(any())).thenReturn(List.of());

        var overview = service.overview("member-a");

        assertThat(overview.recentOpens()).isEqualTo(41);
        assertThat(item(overview, "navigation").insightLevel()).isEqualTo("HIGH");
        assertThat(item(overview, "projects").insightLevel()).isEqualTo("LOW");
        assertThat(item(overview, "projects").insight()).contains("优化入口", "是否合并或下线");
        assertThat(item(overview, "navigation").insight()).contains("缩短高频操作路径");
        assertThat(item(overview, "navigation").recentShare()).isBetween(97.5, 97.6);
    }

    @Test
    void zeroRecentUsageRecommendsPersonalHideAndCrossMemberReviewBeforeSunset() {
        when(usage.summarize(eq("member-a"), any())).thenReturn(List.of(summary("projects", 12, 0)));
        when(products.selectList(any())).thenReturn(List.of());

        var item = item(service.overview("member-a"), "projects");

        assertThat(item.insightLevel()).isEqualTo("LOW");
        assertThat(item.insight()).contains("从个人导航移除", "核对其他成员使用和业务依赖");
    }

    @Test
    void oneHighUsageFeatureDoesNotMakeEveryOtherFeatureLookLow() {
        when(usage.summarize(eq("member-a"), any())).thenReturn(List.of(
                summary("home", 20_000, 20_000), summary("calendar", 5, 5),
                summary("games", 4, 4), summary("projects", 3, 3)));
        when(products.selectList(any())).thenReturn(List.of());

        var item = item(service.overview("member-a"), "projects");

        assertThat(item.insightLevel()).isEqualTo("NORMAL");
        assertThat(item.insight()).contains("保持观察");
    }

    @Test
    void onlyKnownSuccessfulCommitScopesCanIncrementAndDuplicateIsIdempotent() {
        when(iterations.insertIgnore("run-1", "navigation", "abc", "feat(navigation): 改进工作台"))
                .thenReturn(1).thenReturn(0);
        var inputs = List.of(
                new FunctionIterationInput("abc", "navigation", "feat(navigation): 改进工作台"),
                new FunctionIterationInput("def", "deploy", "fix(deploy): 调整发布"));

        service.recordIterations("run-1", inputs);
        service.recordIterations("run-1", inputs);

        verify(products).incrementIteration("navigation");
        verify(products, never()).incrementIteration("deploy");
    }



    @Test
    void manualAdjustmentOnlyAcceptsOnePoint() {
        assertThatThrownBy(() -> service.adjust("member-a", "navigation", 2))
                .hasMessageContaining("只能调整 1 分");
    }

    @Test
    void loadProductStatesReturnsEmptyWithoutQueryWhenFeatureIdsEmpty() {
        assertThat(service.loadProductStates(null)).isEmpty();
        assertThat(service.loadProductStates(List.of())).isEmpty();
        assertThat(service.loadProductStates(List.of(" ", ""))).isEmpty();
        verifyNoInteractions(products);
    }

    @Test
    @SuppressWarnings("unchecked")
    void overviewAndLoadProductStatesProjectMinimalColumnsAndChunkOver500() {
        FunctionProductEntity navProduct = new FunctionProductEntity();
        navProduct.setFeatureId("navigation");
        navProduct.setIterationCount(58);
        navProduct.setManualAdjustment(1);
        when(usage.summarize(eq("member-a"), any())).thenReturn(List.of(summary("navigation", 10, 10)));
        when(products.selectList(any())).thenReturn(List.of(navProduct));

        var overview = service.overview("member-a");
        assertThat(item(overview, "navigation").score()).isEqualTo(60);
        verify(products, never()).selectBatchIds(any());
        ArgumentCaptor<LambdaQueryWrapper<FunctionProductEntity>> overviewCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(products, times(1)).selectList(overviewCaptor.capture());
        assertThat(overviewCaptor.getValue().getSqlSelect())
                .isEqualTo("feature_id,iteration_count,manual_adjustment");
        assertThat(List.of(overviewCaptor.getValue().getSqlSelect().split(",")))
                .doesNotContain("updated_at");

        List<String> featureIds = IntStream.range(0, 501).mapToObj(i -> "feature-" + i).toList();
        when(products.selectList(any())).thenAnswer(inv -> {
            LambdaQueryWrapper<FunctionProductEntity> wrapper = inv.getArgument(0);
            wrapper.getSqlSegment();
            List<FunctionProductEntity> rows = new ArrayList<>();
            for (Object param : wrapper.getParamNameValuePairs().values()) {
                FunctionProductEntity row = new FunctionProductEntity();
                row.setFeatureId(String.valueOf(param));
                row.setIterationCount(2);
                row.setManualAdjustment(0);
                rows.add(row);
            }
            return rows;
        });

        var states = service.loadProductStates(featureIds);
        assertThat(states).hasSize(501);
        assertThat(states.get("feature-500").getIterationCount()).isEqualTo(2);
        ArgumentCaptor<LambdaQueryWrapper<FunctionProductEntity>> chunkCaptor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(products, times(3)).selectList(chunkCaptor.capture());
        List<LambdaQueryWrapper<FunctionProductEntity>> chunkWrappers = chunkCaptor.getAllValues().subList(1, 3);
        assertThat(chunkWrappers.get(0).getParamNameValuePairs()).hasSize(FunctionHealthService.CHUNK_SIZE);
        assertThat(chunkWrappers.get(1).getParamNameValuePairs()).hasSize(1);
        for (LambdaQueryWrapper<FunctionProductEntity> wrapper : chunkWrappers) {
            assertThat(wrapper.getSqlSelect()).isEqualTo("feature_id,iteration_count,manual_adjustment");
        }
    }

    private FunctionUsageSummary summary(String id, long total, long recent) {
        FunctionUsageSummary result = new FunctionUsageSummary();
        result.setFeatureId(id);
        result.setTotalOpens(total);
        result.setRecentOpens(recent);
        result.setLastOpenedAt(LocalDateTime.now());
        return result;
    }

    private cn.wayuwa.wao.dto.FunctionHealthItemDto item(
            cn.wayuwa.wao.dto.FunctionHealthOverviewDto overview, String id) {
        return overview.functions().stream().filter(item -> item.featureId().equals(id)).findFirst().orElseThrow();
    }
}
