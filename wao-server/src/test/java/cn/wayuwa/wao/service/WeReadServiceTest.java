package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.domain.MemberWeReadBindingEntity;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBookDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadOverviewDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadPeerReadingDto;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.mapper.MemberWeReadBindingMapper;
import cn.wayuwa.wao.mapper.VoiceRecordingMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class WeReadServiceTest {

    private MemberWeReadBindingMapper bindingMapper;
    private VaultCryptoService crypto;
    private WeReadGatewayClient gateway;
    private DocMapper docMapper;
    private KnowledgeAccessService knowledgeAccess;
    private VoiceRecordingMapper voiceRecordingMapper;
    private ConversationMapper conversationMapper;
    private ConversationService conversationService;
    private ObjectMapper objectMapper;
    private Instant now;
    private WeReadService service;

    @BeforeEach
    void setUp() {
        bindingMapper = mock(MemberWeReadBindingMapper.class);
        crypto = mock(VaultCryptoService.class);
        gateway = mock(WeReadGatewayClient.class);
        docMapper = mock(DocMapper.class);
        knowledgeAccess = mock(KnowledgeAccessService.class);
        voiceRecordingMapper = mock(VoiceRecordingMapper.class);
        conversationMapper = mock(ConversationMapper.class);
        conversationService = mock(ConversationService.class);
        objectMapper = new ObjectMapper();
        now = Instant.parse("2026-12-31T08:00:00Z");

        service = new WeReadService(
                bindingMapper,
                crypto,
                gateway,
                docMapper,
                knowledgeAccess,
                voiceRecordingMapper,
                conversationMapper,
                conversationService,
                objectMapper,
                Clock.fixed(now, ZoneOffset.UTC));
    }

    @Test
    void getPeerReadingExposesOptionalBookFieldsFromLatestPublicBook() throws Exception {
        long recentSec = now.getEpochSecond() - 1800;
        WeReadBookDto publicBook = book(
                "book-public-1",
                "第一笔钱，别急着花完",
                "李明",
                "http://cdn.weread.qq.com/covers/first-money.jpg",
                87,
                recentSec,
                0,
                "http://weread.qq.com/web/reader/first-money");

        stubPeerBinding("m1", "m2", true, List.of(publicBook));

        WeReadPeerReadingDto result = service.getPeerReading("m1", "m2");

        assertThat(result.visible()).isTrue();
        assertThat(result.book()).isNotNull();
        assertThat(result.book().title()).isEqualTo("第一笔钱，别急着花完");
        assertThat(result.book().author()).isEqualTo("李明");
        assertThat(result.book().progress()).isEqualTo(87);
        assertThat(result.book().updatedAt()).isNotBlank();
        assertThat(result.book().bookId()).isEqualTo("book-public-1");
        assertThat(result.book().cover()).isEqualTo("https://cdn.weread.qq.com/covers/first-money.jpg");
        assertThat(result.book().readerLink()).isEqualTo("https://weread.qq.com/web/reader/first-money");
    }

    @Test
    void getPeerReadingStrictlyFiltersSecretBooksEvenWhenNewer() throws Exception {
        long newerSecretSec = now.getEpochSecond() - 300;
        long olderPublicSec = now.getEpochSecond() - 7200;

        WeReadBookDto secretBook = book(
                "book-secret-top",
                "私密心理日记",
                "匿名",
                "https://cdn.weread.qq.com/covers/secret.jpg",
                95,
                newerSecretSec,
                1,
                "https://weread.qq.com/web/reader/secret");
        WeReadBookDto publicBook = book(
                "book-public-2",
                "纳瓦尔宝典",
                "埃里克·乔根森",
                "https://cdn.weread.qq.com/covers/naval.jpg",
                68,
                olderPublicSec,
                0,
                "https://weread.qq.com/web/reader/naval");

        stubPeerBinding("m1", "m2", true, List.of(secretBook, publicBook));

        WeReadPeerReadingDto result = service.getPeerReading("m1", "m2");

        assertThat(result.visible()).isTrue();
        assertThat(result.book()).isNotNull();
        assertThat(result.book().bookId()).isEqualTo("book-public-2");
        assertThat(result.book().title()).isEqualTo("纳瓦尔宝典");
        assertThat(result.book().cover()).isEqualTo("https://cdn.weread.qq.com/covers/naval.jpg");
        assertThat(result.book().readerLink()).isEqualTo("https://weread.qq.com/web/reader/naval");
    }

    @Test
    void getPeerReadingReturnsHiddenWhenOnlySecretBooksExist() throws Exception {
        long recentSec = now.getEpochSecond() - 600;
        WeReadBookDto secretOnly = book(
                "book-secret-only",
                "绝密笔记",
                "本人",
                "https://cdn.weread.qq.com/covers/secret-only.jpg",
                40,
                recentSec,
                1,
                "https://weread.qq.com/web/reader/secret-only");

        stubPeerBinding("m1", "m2", true, List.of(secretOnly));

        WeReadPeerReadingDto result = service.getPeerReading("m1", "m2");

        assertThat(result.visible()).isFalse();
        assertThat(result.book()).isNull();
    }

    @Test
    void getPeerReadingReturnsHiddenWhenShareDisabledOrStaleOrNotDirectPeer() throws Exception {
        long recentSec = now.getEpochSecond() - 600;
        long staleSec = now.getEpochSecond() - WeReadService.PEER_READING_WINDOW_SEC - 60;

        WeReadBookDto recentPublic = book(
                "book-recent",
                "置身事内",
                "兰小欢",
                "",
                52,
                recentSec,
                0,
                "");
        WeReadBookDto stalePublic = book(
                "book-stale",
                "旧书",
                "作者",
                "",
                30,
                staleSec,
                0,
                "");

        stubPeerBinding("m1", "m2", false, List.of(recentPublic));
        assertThat(service.getPeerReading("m1", "m2").visible()).isFalse();

        stubPeerBinding("m1", "m2", true, List.of(stalePublic));
        assertThat(service.getPeerReading("m1", "m2").visible()).isFalse();

        when(conversationMapper.directPeers("m1")).thenReturn(List.of("m3"));
        assertThat(service.getPeerReading("m1", "m2").visible()).isFalse();
    }

    private void stubPeerBinding(
            String me,
            String peerId,
            boolean shareReadingEnabled,
            List<WeReadBookDto> books) throws Exception {
        when(conversationMapper.directPeers(me)).thenReturn(List.of(peerId));

        WeReadOverviewDto overview = new WeReadOverviewDto(
                false,
                null,
                3600,
                0,
                3,
                3,
                List.of(),
                books.size(),
                books.size(),
                0,
                0,
                books,
                books,
                List.of(),
                "2026-12-31T15:58:00",
                0);

        MemberWeReadBindingEntity entity = new MemberWeReadBindingEntity();
        entity.setMemberId(peerId);
        entity.setShareReadingEnabled(shareReadingEnabled);
        entity.setSummaryCacheJson(objectMapper.writeValueAsString(overview));
        entity.setSummarySyncedAt(LocalDateTime.ofInstant(now.minusSeconds(120), WeReadService.BUSINESS_ZONE));
        entity.setUpdatedAt(LocalDateTime.ofInstant(now.minusSeconds(120), WeReadService.BUSINESS_ZONE));

        when(bindingMapper.selectById(peerId)).thenReturn(entity);
    }

    private static WeReadBookDto book(
            String bookId,
            String title,
            String author,
            String cover,
            int progress,
            long readUpdateTime,
            int secret,
            String readerLink) {
        return new WeReadBookDto(
                bookId,
                title,
                author,
                cover,
                "社科",
                progress,
                7200,
                readUpdateTime,
                false,
                false,
                secret,
                0,
                0,
                0,
                0,
                readerLink,
                "");
    }
}
