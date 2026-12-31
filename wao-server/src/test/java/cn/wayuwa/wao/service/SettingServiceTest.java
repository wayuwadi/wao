package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.IntStream;

import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.domain.SystemSettingEntity;
import cn.wayuwa.wao.mapper.SystemSettingMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import org.apache.ibatis.builder.MapperBuilderAssistant;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.invocation.InvocationOnMock;

class SettingServiceTest {

    @BeforeAll
    static void initTableInfo() {
        MapperBuilderAssistant assistant = new MapperBuilderAssistant(new MybatisConfiguration(), "");
        TableInfoHelper.initTableInfo(assistant, SystemSettingEntity.class);
    }

    private static final String TEST_KEY = "ZKp9ywcbuZOrQCrxx2kd+0N9VJfnzRNSQQZXMP/vXVw=";

    private final SystemSettingMapper mapper = mock(SystemSettingMapper.class);
    private final SettingService service = new SettingService(mapper, new VaultCryptoService(TEST_KEY));

    /** 让 mapper 表现得像一张真表：insert / updateById 写进 map，selectById 读回来。 */
    private Map<String, SystemSettingEntity> backedByMemory() {
        Map<String, SystemSettingEntity> rows = new HashMap<>();
        when(mapper.selectById(any())).thenAnswer((InvocationOnMock i) -> rows.get(i.getArgument(0).toString()));
        when(mapper.insert(any(SystemSettingEntity.class))).thenAnswer((InvocationOnMock i) -> {
            SystemSettingEntity e = i.getArgument(0);
            rows.put(e.getCfgKey(), e);
            return 1;
        });
        when(mapper.updateById(any(SystemSettingEntity.class))).thenAnswer((InvocationOnMock i) -> {
            SystemSettingEntity e = i.getArgument(0);
            rows.put(e.getCfgKey(), e);
            return 1;
        });
        return rows;
    }

    @Test
    void plainValueRoundTrips() {
        backedByMemory();

        service.put(SettingService.CHAT_SYNC_APP_ID, "cli_demo");

        assertThat(service.get(SettingService.CHAT_SYNC_APP_ID)).isEqualTo("cli_demo");
    }

    @Test
    void secretValueIsEncryptedAtRestButReadsBackAsPlaintext() {
        Map<String, SystemSettingEntity> rows = backedByMemory();

        service.put(SettingService.CHAT_SYNC_APP_SECRET, "super-secret-value");

        assertThat(rows.get(SettingService.CHAT_SYNC_APP_SECRET).getCfgValue())
                .startsWith("enc:")
                .doesNotContain("super-secret-value");
        assertThat(service.get(SettingService.CHAT_SYNC_APP_SECRET)).isEqualTo("super-secret-value");
    }

    @Test
    void putNullKeepsExistingValue() {
        backedByMemory();
        service.put(SettingService.CHAT_SYNC_APP_SECRET, "keep-me");

        service.put(SettingService.CHAT_SYNC_APP_SECRET, null);

        assertThat(service.get(SettingService.CHAT_SYNC_APP_SECRET)).isEqualTo("keep-me");
    }

    @Test
    void putNullOnUnknownKeyWritesNothing() {
        when(mapper.selectById(any())).thenReturn(null);

        service.put(SettingService.FEISHU_WEBHOOK_URL, null);

        verify(mapper, never()).insert(any(SystemSettingEntity.class));
    }

    @Test
    void getFallsBackWhenMissingOrBlank() {
        when(mapper.selectById(any())).thenReturn(null);

        assertThat(service.get(SettingService.CHAT_SYNC_CHAT_ID, "无")).isEqualTo("无");
        assertThat(service.getBoolean(SettingService.FEISHU_WEBHOOK_ENABLED)).isFalse();
    }

    @Test
    void maskKeepsOnlyHeadAndTail() {
        assertThat(SettingService.mask("fake0000000000000000000000secret")).isEqualTo("fake••••••cret");
        assertThat(SettingService.mask("short")).isEqualTo("••••");
        assertThat(SettingService.mask(null)).isEmpty();
    }

    @Test
    void getAllReturnsEmptyWithoutQueryWhenKeysEmptyOrNull() {
        assertThat(service.getAll(Set.of())).isEmpty();
        assertThat(service.getAll(null)).isEmpty();
        verifyNoInteractions(mapper);
    }

    @Test
    @SuppressWarnings("unchecked")
    void getAllProjectsMinimalColumnsChunksOver500AndDecryptsSecrets() {
        Map<String, SystemSettingEntity> rows = backedByMemory();
        service.put(SettingService.CHAT_SYNC_APP_ID, "cli_demo");
        service.put(SettingService.CHAT_SYNC_APP_SECRET, "super-secret-value");

        Set<String> keys = new LinkedHashSet<>();
        keys.add(SettingService.CHAT_SYNC_APP_ID);
        keys.add(SettingService.CHAT_SYNC_APP_SECRET);
        IntStream.range(0, 499).forEach(i -> keys.add("custom.key." + i));
        assertThat(keys).hasSize(501);

        when(mapper.selectList(any())).thenAnswer(inv -> {
            LambdaQueryWrapper<SystemSettingEntity> wrapper = inv.getArgument(0);
            wrapper.getSqlSegment();
            List<SystemSettingEntity> matched = new ArrayList<>();
            for (Object param : wrapper.getParamNameValuePairs().values()) {
                SystemSettingEntity found = rows.get(String.valueOf(param));
                if (found != null) {
                    matched.add(found);
                }
            }
            return matched;
        });

        Map<String, String> result = service.getAll(keys);

        assertThat(result).hasSize(501);
        assertThat(result.get(SettingService.CHAT_SYNC_APP_ID)).isEqualTo("cli_demo");
        assertThat(result.get(SettingService.CHAT_SYNC_APP_SECRET)).isEqualTo("super-secret-value");
        assertThat(result.get("custom.key.0")).isNull();
        assertThat(result.get("custom.key.498")).isNull();

        verify(mapper, never()).selectBatchIds(any());
        ArgumentCaptor<LambdaQueryWrapper<SystemSettingEntity>> captor =
                ArgumentCaptor.forClass(LambdaQueryWrapper.class);
        verify(mapper, times(2)).selectList(captor.capture());

        List<LambdaQueryWrapper<SystemSettingEntity>> wrappers = captor.getAllValues();
        assertThat(wrappers.get(0).getParamNameValuePairs()).hasSize(SettingService.CHUNK_SIZE);
        assertThat(wrappers.get(1).getParamNameValuePairs()).hasSize(1);
        for (LambdaQueryWrapper<SystemSettingEntity> wrapper : wrappers) {
            String sqlSelect = wrapper.getSqlSelect();
            assertThat(sqlSelect).isEqualTo("cfg_key,cfg_value");
            assertThat(List.of(sqlSelect.split(","))).doesNotContain("updated_at");
        }
    }
}
