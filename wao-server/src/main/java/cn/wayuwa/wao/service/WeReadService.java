package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.common.VaultCryptoService;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.domain.MemberWeReadBindingEntity;
import cn.wayuwa.wao.domain.VoiceRecordingEntity;
import cn.wayuwa.wao.dto.WeReadDtos.DailyBarDto;
import cn.wayuwa.wao.dto.WeReadDtos.PeerReadingBookDto;
import cn.wayuwa.wao.dto.WeReadDtos.SaveWeReadBindingRequest;
import cn.wayuwa.wao.dto.WeReadDtos.ShareWeReadQuoteRequest;
import cn.wayuwa.wao.dto.WeReadDtos.ShareWeReadQuoteResponse;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadAlbumDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBindingDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBookDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBookMetaDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadBookNotesDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadChapterNotesDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadImportFileRequest;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadImportFileResponse;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadNoteItemDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadOverviewDto;
import cn.wayuwa.wao.dto.WeReadDtos.WeReadPeerReadingDto;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.mapper.MemberWeReadBindingMapper;
import cn.wayuwa.wao.mapper.VoiceRecordingMapper;
import cn.wayuwa.wao.service.WeReadGatewayClient.WeReadGatewayException;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.time.Clock;
import java.time.DayOfWeek;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.time.temporal.TemporalAdjusters;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * 微信读书官方 Skill（weread-v1）核心业务服务。
 *
 * <p>安全与业务契约：
 * 1. API Key 经 {@link VaultCryptoService} AES-256-GCM 静态加密存库，永不回传前端、永不落日志；
 * 2. 书架总数严格遵循官方口径 {@code books.length + albums.length + (mp 非空 ? 1 : 0)}；
 * 3. 阅读进度仅对最近前 5 本电子书调用 {@code /book/getprogress}，绝不对有声书专辑调用；
 * 4. 概览默认 10 分钟缓存、手动刷新每成员 30 秒冷却，异常时优雅降级返回历史快照；
 * 5. 私聊在读共享与金句分享严格在服务端拦截 {@code secret == 1} 私密书籍。
 */
@Service
public class WeReadService {

    public static final ZoneId BUSINESS_ZONE = ZoneId.of("Asia/Shanghai");
    public static final Duration OVERVIEW_CACHE_TTL = Duration.ofMinutes(10);
    public static final Duration MANUAL_REFRESH_COOLDOWN = Duration.ofSeconds(30);
    public static final Duration NOTES_CACHE_TTL = Duration.ofMinutes(15);
    public static final long PEER_READING_WINDOW_SEC = 7L * 24L * 3600L;

    private static final Logger log = LoggerFactory.getLogger(WeReadService.class);
    private static final int MAX_PROGRESS_BOOKS = 5;
    private static final int MAX_TOP_BOOKS = 3;
    private static final int MAX_PAGINATION_ROUNDS = 10;
    private static final Pattern API_KEY_PATTERN = Pattern.compile("^[\\x21-\\x7E]{8,512}$");
    private static final Pattern INVALID_FILENAME_CHARS = Pattern.compile("[\\\\/:*?\"<>|\\p{Cntrl}]+");
    private static final DateTimeFormatter ISO_LOCAL_FMT = DateTimeFormatter.ISO_LOCAL_DATE_TIME;
    private static final DateTimeFormatter DATE_FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd");
    private static final DateTimeFormatter DATETIME_FMT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");
    private static final String[] WEEKDAY_LABELS = {"一", "二", "三", "四", "五", "六", "日"};

    private final MemberWeReadBindingMapper bindingMapper;
    private final VaultCryptoService crypto;
    private final WeReadGatewayClient gateway;
    private final DocMapper docMapper;
    private final KnowledgeAccessService knowledgeAccess;
    private final VoiceRecordingMapper voiceRecordingMapper;
    private final ConversationMapper conversationMapper;
    private final ConversationService conversationService;
    private final ObjectMapper json;
    private final Clock clock;

    private final ConcurrentHashMap<String, Instant> lastManualRefresh = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, CachedNotes> notesCache = new ConcurrentHashMap<>();

    private record CachedNotes(WeReadBookNotesDto data, Instant fetchedAt) {}

    private record NotebookStat(int noteCount, int reviewCount, int bookmarkCount, int readingProgress) {
        int totalNoteCount() { return reviewCount + noteCount + bookmarkCount; }
    }

    @Autowired
    public WeReadService(
            MemberWeReadBindingMapper bindingMapper,
            VaultCryptoService crypto,
            WeReadGatewayClient gateway,
            DocMapper docMapper,
            KnowledgeAccessService knowledgeAccess,
            VoiceRecordingMapper voiceRecordingMapper,
            ConversationMapper conversationMapper,
            ConversationService conversationService,
            ObjectMapper json) {
        this(bindingMapper, crypto, gateway, docMapper, knowledgeAccess,
                voiceRecordingMapper, conversationMapper, conversationService, json, Clock.systemUTC());
    }

    public WeReadService(
            MemberWeReadBindingMapper bindingMapper,
            VaultCryptoService crypto,
            WeReadGatewayClient gateway,
            DocMapper docMapper,
            KnowledgeAccessService knowledgeAccess,
            VoiceRecordingMapper voiceRecordingMapper,
            ConversationMapper conversationMapper,
            ConversationService conversationService,
            ObjectMapper json,
            Clock clock) {
        this.bindingMapper = bindingMapper;
        this.crypto = crypto;
        this.gateway = gateway;
        this.docMapper = docMapper;
        this.knowledgeAccess = knowledgeAccess;
        this.voiceRecordingMapper = voiceRecordingMapper;
        this.conversationMapper = conversationMapper;
        this.conversationService = conversationService;
        this.json = json;
        this.clock = clock;
    }

    // ---------------- 1-3: 绑定 / 更新 / 解绑 ----------------

    public WeReadBindingDto getBinding(String memberId) {
        MemberWeReadBindingEntity entity = bindingMapper.selectOne(
                new LambdaQueryWrapper<MemberWeReadBindingEntity>()
                        .select(MemberWeReadBindingEntity::getMemberId,
                                MemberWeReadBindingEntity::getKeyHint,
                                MemberWeReadBindingEntity::getShareReadingEnabled,
                                MemberWeReadBindingEntity::getSummarySyncedAt)
                        .eq(MemberWeReadBindingEntity::getMemberId, memberId));
        if (entity == null) {
            return new WeReadBindingDto(false, null, true, null);
        }
        return toBindingDto(entity);
    }

    @Transactional
    public WeReadBindingDto saveBinding(String memberId, SaveWeReadBindingRequest request) {
        if (request == null) {
            throw new BadRequestException("绑定请求不能为空");
        }
        MemberWeReadBindingEntity existing = bindingMapper.selectById(memberId);
        LocalDateTime now = LocalDateTime.ofInstant(clock.instant(), BUSINESS_ZONE);
        String rawKey = request.apiKey() == null ? "" : request.apiKey().trim();

        if (!rawKey.isEmpty()) {
            if (!API_KEY_PATTERN.matcher(rawKey).matches()) {
                throw new BadRequestException("微信读书 API Key 格式无效，请检查后重试");
            }
            // 先校验官方网关连通性与 Key 有效性，通过后再加密落库
            try {
                gateway.call(rawKey, "/user", Map.of());
            } catch (WeReadGatewayException ex) {
                throw new BadRequestException("校验微信读书 API Key 失败：" + ex.getMessage());
            }

            VaultCryptoService.Encrypted encrypted = crypto.encrypt(rawKey);
            String keyHint = buildKeyHint(rawKey);

            if (existing == null) {
                MemberWeReadBindingEntity created = new MemberWeReadBindingEntity();
                created.setMemberId(memberId);
                created.setApiKeyCipher(encrypted.ciphertext());
                created.setApiKeyNonce(encrypted.nonce());
                created.setKeyHint(keyHint);
                // 老板拍板：首次绑定默认开启私聊在读共享
                created.setShareReadingEnabled(
                        request.shareReadingEnabled() != null ? request.shareReadingEnabled() : Boolean.TRUE);
                created.setSummaryCacheJson(null);
                created.setSummarySyncedAt(null);
                created.setUpdatedAt(now);
                bindingMapper.insert(created);
                clearMemberMemoryCaches(memberId);
                return toBindingDto(created);
            }

            existing.setApiKeyCipher(encrypted.ciphertext());
            existing.setApiKeyNonce(encrypted.nonce());
            existing.setKeyHint(keyHint);
            if (request.shareReadingEnabled() != null) {
                existing.setShareReadingEnabled(request.shareReadingEnabled());
            }
            existing.setSummaryCacheJson(null);
            existing.setSummarySyncedAt(null);
            existing.setUpdatedAt(now);
            bindingMapper.updateById(existing);
            clearMemberMemoryCaches(memberId);
            return toBindingDto(existing);
        }

        if (existing == null) {
            throw new BadRequestException("请先填写微信读书 API Key 完成绑定");
        }
        if (request.shareReadingEnabled() != null) {
            existing.setShareReadingEnabled(request.shareReadingEnabled());
            existing.setUpdatedAt(now);
            bindingMapper.updateById(existing);
        }
        return toBindingDto(existing);
    }

    @Transactional
    public void deleteBinding(String memberId) {
        bindingMapper.hardDeleteByMemberId(memberId);
        clearMemberMemoryCaches(memberId);
    }

    // ---------------- 4: 阅读概览（10m 缓存 / 30s 冷却 / 降级快照） ----------------

    public WeReadOverviewDto getOverview(String memberId, boolean refresh) {
        MemberWeReadBindingEntity binding = bindingMapper.selectById(memberId);
        if (binding == null) {
            throw new NotFoundException("尚未绑定微信读书");
        }
        return getOverviewWithBinding(memberId, binding, refresh);
    }

    private WeReadOverviewDto getOverviewWithBinding(
            String memberId, MemberWeReadBindingEntity binding, boolean refresh) {
        Instant now = clock.instant();
        WeReadOverviewDto cached = readCachedOverview(binding.getSummaryCacheJson());

        if (!refresh && cached != null && binding.getSummarySyncedAt() != null) {
            Instant syncedAt = binding.getSummarySyncedAt().atZone(BUSINESS_ZONE).toInstant();
            if (!now.isBefore(syncedAt) && Duration.between(syncedAt, now).compareTo(OVERVIEW_CACHE_TTL) < 0) {
                return withMeta(cached, false, null, cooldownRemainingSec(memberId, now));
            }
        }

        if (refresh) {
            int remaining = cooldownRemainingSec(memberId, now);
            if (remaining > 0 && cached != null) {
                return withMeta(cached, cached.stale(), cached.error(), remaining);
            }
            lastManualRefresh.put(memberId, now);
        }

        String apiKey;
        try {
            apiKey = crypto.decrypt(binding.getApiKeyCipher(), binding.getApiKeyNonce());
        } catch (RuntimeException ex) {
            log.warn("解密成员微信读书 API Key 失败: memberId={}", memberId);
            return degradedOverview(cached, "凭据解密失败，请重新绑定微信读书 API Key", cooldownRemainingSec(memberId, now));
        }

        try {
            WeReadOverviewDto fresh = fetchOverviewFromGateway(apiKey, now);
            LocalDateTime syncedLocal = LocalDateTime.ofInstant(now, BUSINESS_ZONE);
            binding.setSummaryCacheJson(json.writeValueAsString(fresh));
            binding.setSummarySyncedAt(syncedLocal);
            binding.setUpdatedAt(syncedLocal);
            bindingMapper.updateById(binding);
            return withMeta(fresh, false, null, cooldownRemainingSec(memberId, now));
        } catch (WeReadGatewayException ex) {
            return degradedOverview(cached, ex.getMessage(), cooldownRemainingSec(memberId, now));
        } catch (Exception ex) {
            log.warn("拉取微信读书概览异常: memberId={}, reason={}", memberId, WeReadGatewayClient.sanitize(ex.getMessage()));
            return degradedOverview(cached, "微信读书数据同步失败，当前展示历史快照", cooldownRemainingSec(memberId, now));
        }
    }

    // ---------------- 5: 单书按章节分组划线与想法（15m 缓存） ----------------

    public WeReadBookNotesDto getBookNotes(String memberId, String bookId, boolean refresh) {
        if (bookId == null || bookId.isBlank()) {
            throw new BadRequestException("缺少书籍标识");
        }
        String normalizedBookId = bookId.trim();
        MemberWeReadBindingEntity binding = bindingMapper.selectById(memberId);
        if (binding == null) {
            throw new NotFoundException("尚未绑定微信读书");
        }

        String cacheKey = memberId + ":" + normalizedBookId;
        Instant now = clock.instant();
        CachedNotes cached = notesCache.get(cacheKey);
        if (!refresh && cached != null && Duration.between(cached.fetchedAt(), now).compareTo(NOTES_CACHE_TTL) < 0) {
            return cached.data();
        }

        WeReadOverviewDto cachedOverview = readCachedOverview(binding.getSummaryCacheJson());
        WeReadBookDto knownBook = findBookInOverview(cachedOverview, normalizedBookId);

        String apiKey;
        try {
            apiKey = crypto.decrypt(binding.getApiKeyCipher(), binding.getApiKeyNonce());
        } catch (RuntimeException ex) {
            log.warn("解密成员微信读书 API Key 失败: memberId={}", memberId);
            return fallbackNotes(cached, knownBook, normalizedBookId, "凭据解密失败，请重新绑定微信读书 API Key");
        }

        try {
            WeReadBookNotesDto fresh = fetchBookNotesFromGateway(apiKey, normalizedBookId, knownBook);
            notesCache.put(cacheKey, new CachedNotes(fresh, now));
            return fresh;
        } catch (WeReadGatewayException ex) {
            return fallbackNotes(cached, knownBook, normalizedBookId, ex.getMessage());
        } catch (Exception ex) {
            log.warn("拉取单书笔记异常: memberId={}, bookId={}, reason={}",
                    memberId, normalizedBookId, WeReadGatewayClient.sanitize(ex.getMessage()));
            return fallbackNotes(cached, knownBook, normalizedBookId, "划线与想法拉取失败，请稍后重试");
        }
    }

    // ---------------- 6: WAO 文档 / 小记 / 录音纪要一键送到微信读书 ----------------

    public WeReadImportFileResponse importFile(String memberId, WeReadImportFileRequest request) {
        if (request == null || request.sourceType() == null || request.sourceId() == null
                || request.sourceType().isBlank() || request.sourceId().isBlank()) {
            throw new BadRequestException("缺少导入来源类型或内容编号");
        }
        MemberWeReadBindingEntity binding = bindingMapper.selectById(memberId);
        if (binding == null) {
            throw new BadRequestException("请先在设置中绑定微信读书 API Key");
        }

        String sourceType = request.sourceType().trim().toLowerCase(Locale.ROOT);
        String sourceId = request.sourceId().trim();
        RenderedImportContent rendered = switch (sourceType) {
            case "doc" -> renderDocForImport(memberId, sourceId, false);
            case "note" -> renderDocForImport(memberId, sourceId, true);
            case "voice_recording" -> renderVoiceRecordingForImport(memberId, sourceId);
            default -> throw new BadRequestException("不支持的导入类型：" + sourceType);
        };

        String apiKey = crypto.decrypt(binding.getApiKeyCipher(), binding.getApiKeyNonce());
        String fileName = safeFileStem(rendered.title()) + ".md";

        JsonNode resp;
        try {
            resp = gateway.call(apiKey, "/file/import", Map.of(
                    "fileName", fileName,
                    "format", "markdown",
                    "content", rendered.markdown()
            ));
        } catch (WeReadGatewayException ex) {
            if (ex.errcode() == -2447) {
                throw new BadRequestException("微信读书正在导入该文件，请稍后在书架查看");
            }
            throw new BadRequestException("送到微信读书失败：" + ex.getMessage());
        }

        int status = resp.path("status").asInt(-1);
        if (status != 0 && status != 1 && status != 3) {
            String errmsg = WeReadGatewayClient.sanitize(resp.path("errmsg").asText(""));
            throw new BadRequestException(errmsg.isBlank()
                    ? "微信读书文件导入未成功（status=" + status + "）"
                    : "送到微信读书失败：" + errmsg);
        }
        return new WeReadImportFileResponse(true, rendered.title());
    }

    // ---------------- 7: 私聊对方「最近在读」（严格过滤 secret == 1） ----------------

    public WeReadPeerReadingDto getPeerReading(String me, String peerMemberId) {
        if (peerMemberId == null || peerMemberId.isBlank() || peerMemberId.trim().equals(me)) {
            return new WeReadPeerReadingDto(false, null);
        }
        String peerId = peerMemberId.trim();
        List<String> directPeers = conversationMapper.directPeers(me);
        if (directPeers == null || !directPeers.contains(peerId)) {
            return new WeReadPeerReadingDto(false, null);
        }

        MemberWeReadBindingEntity peerBinding = bindingMapper.selectById(peerId);
        if (peerBinding == null || !Boolean.TRUE.equals(peerBinding.getShareReadingEnabled())) {
            return new WeReadPeerReadingDto(false, null);
        }

        WeReadOverviewDto overview;
        try {
            overview = getOverviewWithBinding(peerId, peerBinding, false);
        } catch (RuntimeException ex) {
            overview = readCachedOverview(peerBinding.getSummaryCacheJson());
        }
        if (overview == null || overview.books() == null || overview.books().isEmpty()) {
            return new WeReadPeerReadingDto(false, null);
        }

        long cutoffEpochSec = clock.instant().getEpochSecond() - PEER_READING_WINDOW_SEC;
        WeReadBookDto latestPublic = overview.books().stream()
                .filter(Objects::nonNull)
                .filter(book -> book.secret() != 1)
                .filter(book -> book.readUpdateTime() >= cutoffEpochSec)
                .max(Comparator.comparingLong(WeReadBookDto::readUpdateTime))
                .orElse(null);

        if (latestPublic == null) {
            return new WeReadPeerReadingDto(false, null);
        }
        return new WeReadPeerReadingDto(true, new PeerReadingBookDto(
                latestPublic.title(),
                latestPublic.author(),
                latestPublic.progress(),
                formatEpochDateTime(latestPublic.readUpdateTime()),
                latestPublic.bookId(),
                normalizeCoverUrl(latestPublic.cover()),
                normalizeReaderUrl(latestPublic.readerLink())
        ));
    }

    // ---------------- 8: 分享金句卡到聊天（严格拦截 secret == 1 返 403） ----------------

    @Transactional
    public ShareWeReadQuoteResponse shareQuote(String me, ShareWeReadQuoteRequest request) {
        if (request == null) {
            throw new BadRequestException("分享请求不能为空");
        }
        String roomId = trimToEmpty(request.roomId());
        String bookId = trimToEmpty(request.bookId());
        String bookTitle = trimToEmpty(request.bookTitle());
        String chapterTitle = trimToEmpty(request.chapterTitle());
        String quote = trimToEmpty(request.quote());
        String thought = trimToEmpty(request.thought());

        if (roomId.isEmpty() || bookId.isEmpty() || bookTitle.isEmpty() || quote.isEmpty()) {
            throw new BadRequestException("请提供完整的会话、书籍与书摘内容");
        }
        if (quote.length() > 4000 || thought.length() > 2000 || bookTitle.length() > 200 || chapterTitle.length() > 200) {
            throw new BadRequestException("分享内容超过长度限制");
        }

        // 服务端强制校验目标 bookId 的 secret 状态，私密书直接 403 拦截
        if (isBookSecretForMember(me, bookId)) {
            throw new ForbiddenException("私密书籍不可分享至聊天");
        }

        StringBuilder body = new StringBuilder();
        body.append("📖 书摘分享 · 《").append(bookTitle).append("》");
        if (!chapterTitle.isEmpty()) {
            body.append(" · ").append(chapterTitle);
        }
        body.append("\n「").append(quote).append("」");
        if (!thought.isEmpty()) {
            body.append("\n想法：").append(thought);
        }

        Map<String, Object> meta = new LinkedHashMap<>();
        meta.put("kind", "weread_quote");
        meta.put("bookTitle", bookTitle);
        if (!chapterTitle.isEmpty()) {
            meta.put("chapterTitle", chapterTitle);
        }
        meta.put("quote", quote);
        if (!thought.isEmpty()) {
            meta.put("thought", thought);
        }

        String metaJson;
        try {
            metaJson = json.writeValueAsString(meta);
        } catch (IOException ex) {
            throw new IllegalStateException("序列化金句卡片失败", ex);
        }

        long seq = conversationService.sendWithMeta(me, roomId, body.toString(), metaJson);
        return new ShareWeReadQuoteResponse(true, roomId, seq);
    }

    // ---------------- 内部实现：官方网关聚合与解析 ----------------

    private WeReadOverviewDto fetchOverviewFromGateway(String apiKey, Instant now) {
        JsonNode weeklyData = gateway.call(apiKey, "/readdata/detail", Map.of(
                "mode", "weekly",
                "baseTime", 0
        ));
        JsonNode shelfData = gateway.call(apiKey, "/shelf/sync", Map.of());
        Map<String, NotebookStat> notebookStats = fetchAllNotebookStats(apiKey);

        long weeklyDurationSec = Math.max(0L, weeklyData.path("totalReadTime").asLong(0L));
        int weeklyActiveDays = Math.max(0, weeklyData.path("readDays").asInt(0));
        long weeklyCompareSec = computeWeeklyCompareSec(weeklyData, weeklyDurationSec);
        List<DailyBarDto> dailyBars = buildDailyBars(weeklyData, now);
        int streakDays = computeStreakDays(weeklyData, dailyBars, weeklyActiveDays, now);

        JsonNode booksNode = shelfData.path("books");
        JsonNode albumsNode = shelfData.path("albums");
        JsonNode mpNode = shelfData.path("mp");

        int ebookCount = booksNode.isArray() ? booksNode.size() : 0;
        int albumCount = albumsNode.isArray() ? albumsNode.size() : 0;
        int mpCount = isMpPresent(mpNode) ? 1 : 0;
        // 严格遵循腾讯官方 shelf.md 书架总数口径
        int shelfTotalCount = ebookCount + albumCount + mpCount;

        List<JsonNode> rawBooks = new ArrayList<>(ebookCount);
        if (booksNode.isArray()) {
            for (JsonNode b : booksNode) {
                if (b != null && b.isObject() && !b.path("bookId").asText("").isBlank()) {
                    rawBooks.add(b);
                }
            }
        }
        rawBooks.sort(Comparator.comparingLong((JsonNode b) -> b.path("readUpdateTime").asLong(0L)).reversed());

        // 仅对最近阅读的前 5 本电子书调用 /book/getprogress（绝不对 albums 调用）
        Map<String, JsonNode> progressByBookId = new HashMap<>();
        int limit = Math.min(MAX_PROGRESS_BOOKS, rawBooks.size());
        for (int i = 0; i < limit; i++) {
            String bookId = rawBooks.get(i).path("bookId").asText("");
            if (bookId.isBlank()) continue;
            try {
                JsonNode progResp = gateway.call(apiKey, "/book/getprogress", Map.of("bookId", bookId));
                progressByBookId.put(bookId, progResp);
            } catch (WeReadGatewayException ex) {
                log.debug("拉取单书进度失败已降级: bookId={}, reason={}", bookId, ex.getMessage());
            }
        }

        List<WeReadBookDto> books = new ArrayList<>(rawBooks.size());
        for (JsonNode b : rawBooks) {
            String bookId = b.path("bookId").asText("");
            NotebookStat nb = notebookStats.get(bookId);
            JsonNode progResp = progressByBookId.get(bookId);
            JsonNode progBook = progResp != null && progResp.path("book").isObject() ? progResp.path("book") : progResp;

            int progress = extractProgress(progBook, nb, b.path("finishReading").asInt(0) == 1);
            long readingTimeSec = extractReadingTimeSec(progBook);
            long readUpdateTime = Math.max(
                    b.path("readUpdateTime").asLong(0L),
                    progBook != null ? progBook.path("updateTime").asLong(0L) : 0L
            );

            int noteCount = nb != null ? nb.noteCount() : 0;
            int reviewCount = nb != null ? nb.reviewCount() : 0;
            int bookmarkCount = nb != null ? nb.bookmarkCount() : 0;
            int totalNoteCount = nb != null ? nb.totalNoteCount() : 0;

            books.add(new WeReadBookDto(
                    bookId,
                    b.path("title").asText("未命名书籍"),
                    b.path("author").asText(""),
                    normalizeCoverUrl(b.path("cover").asText("")),
                    b.path("category").asText(""),
                    progress,
                    readingTimeSec,
                    readUpdateTime,
                    b.path("finishReading").asInt(0) == 1,
                    b.path("isTop").asInt(0) == 1,
                    b.path("secret").asInt(0) == 1 ? 1 : 0,
                    noteCount,
                    reviewCount,
                    bookmarkCount,
                    totalNoteCount,
                    normalizeReaderUrl(b.path("readerLink").asText("")),
                    normalizeReaderUrl(b.path("deepLink").asText(""))
            ));
        }

        List<WeReadBookDto> topBooks = books.stream().limit(MAX_TOP_BOOKS).toList();
        List<WeReadAlbumDto> albums = parseShelfAlbums(albumsNode);
        return new WeReadOverviewDto(
                false,
                null,
                weeklyDurationSec,
                weeklyCompareSec,
                weeklyActiveDays,
                streakDays,
                dailyBars,
                shelfTotalCount,
                ebookCount,
                albumCount,
                mpCount,
                topBooks,
                books,
                albums,
                formatInstant(now),
                0
        );
    }

    private static List<WeReadAlbumDto> parseShelfAlbums(JsonNode albumsNode) {
        if (albumsNode == null || !albumsNode.isArray() || albumsNode.isEmpty()) {
            return List.of();
        }
        List<WeReadAlbumDto> albums = new ArrayList<>(albumsNode.size());
        int fallbackIdx = 0;
        for (JsonNode entry : albumsNode) {
            if (entry == null || !entry.isObject()) continue;
            JsonNode info = entry.path("albumInfo").isObject() ? entry.path("albumInfo") : entry;
            JsonNode extra = entry.path("albumInfoExtra").isObject() ? entry.path("albumInfoExtra") : entry;
            String albumId = firstNonBlank(
                    info.path("albumId").asText(""),
                    entry.path("albumId").asText(""),
                    firstNonBlank(info.path("bookId").asText(""), entry.path("bookId").asText(""), ""));
            if (albumId.isBlank()) {
                albumId = "album-" + (++fallbackIdx);
            }
            String title = firstNonBlank(
                    info.path("name").asText(""),
                    info.path("title").asText(""),
                    firstNonBlank(entry.path("title").asText(""), entry.path("name").asText(""), "未命名有声书"));
            String author = firstNonBlank(
                    info.path("author").asText(""),
                    info.path("anchor").asText(""),
                    firstNonBlank(info.path("speaker").asText(""), entry.path("author").asText(""), ""));
            String cover = normalizeCoverUrl(firstNonBlank(
                    info.path("cover").asText(""),
                    entry.path("cover").asText(""),
                    ""));
            int secret = (extra.path("secret").asInt(0) == 1
                    || info.path("secret").asInt(0) == 1
                    || entry.path("secret").asInt(0) == 1) ? 1 : 0;
            String readerLink = normalizeReaderUrl(firstNonBlank(
                    info.path("readerLink").asText(""),
                    entry.path("readerLink").asText(""),
                    firstNonBlank(info.path("url").asText(""), entry.path("url").asText(""), "")));
            String deepLink = normalizeReaderUrl(firstNonBlank(
                    info.path("deepLink").asText(""),
                    entry.path("deepLink").asText(""),
                    ""));
            long readUpdateTime = Math.max(
                    Math.max(extra.path("readUpdateTime").asLong(0L), extra.path("updateTime").asLong(0L)),
                    Math.max(
                            Math.max(info.path("readUpdateTime").asLong(0L), info.path("updateTime").asLong(0L)),
                            Math.max(entry.path("readUpdateTime").asLong(0L), entry.path("updateTime").asLong(0L))
                    )
            );
            albums.add(new WeReadAlbumDto(albumId, title, author, cover, secret, readerLink, deepLink, readUpdateTime));
        }
        albums.sort(Comparator.comparingLong(WeReadAlbumDto::readUpdateTime).reversed());
        return albums;
    }

    private Map<String, NotebookStat> fetchAllNotebookStats(String apiKey) {
        Map<String, NotebookStat> stats = new HashMap<>();
        Long lastSort = null;
        for (int round = 0; round < MAX_PAGINATION_ROUNDS; round++) {
            Map<String, Object> params = new LinkedHashMap<>();
            params.put("count", 100);
            if (lastSort != null) {
                params.put("lastSort", lastSort);
            }
            JsonNode resp;
            try {
                resp = gateway.call(apiKey, "/user/notebooks", params);
            } catch (WeReadGatewayException ex) {
                log.debug("拉取笔记本概览失败已降级: round={}, reason={}", round, ex.getMessage());
                break;
            }
            JsonNode list = resp.path("books");
            if (!list.isArray() || list.isEmpty()) break;

            Long nextCursor = null;
            for (JsonNode item : list) {
                String bookId = item.path("bookId").asText("");
                if (!bookId.isBlank()) {
                    int noteCount = Math.max(0, item.path("noteCount").asInt(0));
                    int reviewCount = Math.max(0, item.path("reviewCount").asInt(0));
                    int bookmarkCount = Math.max(0, item.path("bookmarkCount").asInt(0));
                    int progress = clampProgress(item.path("readingProgress").asInt(0));
                    stats.put(bookId, new NotebookStat(noteCount, reviewCount, bookmarkCount, progress));
                }
                if (item.has("sort") && item.path("sort").isNumber()) {
                    nextCursor = item.path("sort").asLong();
                }
            }
            boolean hasMore = resp.path("hasMore").asInt(0) == 1;
            if (!hasMore || nextCursor == null || Objects.equals(nextCursor, lastSort)) {
                break;
            }
            lastSort = nextCursor;
        }
        return stats;
    }

    private WeReadBookNotesDto fetchBookNotesFromGateway(String apiKey, String bookId, WeReadBookDto knownBook) {
        JsonNode bookmarkResp = gateway.call(apiKey, "/book/bookmarklist", Map.of("bookId", bookId));
        List<JsonNode> allReviews = new ArrayList<>();
        int synckey = 0;
        for (int round = 0; round < MAX_PAGINATION_ROUNDS; round++) {
            Map<String, Object> params = new LinkedHashMap<>();
            params.put("bookid", bookId);
            params.put("synckey", synckey);
            params.put("count", 100);
            JsonNode reviewResp;
            try {
                reviewResp = gateway.call(apiKey, "/review/list/mine", params);
            } catch (WeReadGatewayException ex) {
                log.debug("拉取个人想法失败已降级: bookId={}, reason={}", bookId, ex.getMessage());
                break;
            }
            JsonNode reviewsNode = reviewResp.path("reviews");
            if (reviewsNode.isArray()) {
                for (JsonNode r : reviewsNode) {
                    allReviews.add(r);
                }
            }
            boolean hasMore = reviewResp.path("hasMore").asInt(0) == 1;
            int nextSyncKey = reviewResp.path("synckey").asInt(synckey);
            if (!hasMore || nextSyncKey <= synckey) {
                break;
            }
            synckey = nextSyncKey;
        }

        // 章节元数据映射
        Map<Integer, String> chapterTitles = new HashMap<>();
        Map<Integer, Integer> chapterOrder = new HashMap<>();
        JsonNode chaptersNode = bookmarkResp.path("chapters");
        if (chaptersNode.isArray()) {
            int fallbackIdx = 0;
            for (JsonNode ch : chaptersNode) {
                int uid = ch.path("chapterUid").asInt(0);
                String title = ch.path("title").asText("").trim();
                int idx = ch.has("chapterIdx") ? ch.path("chapterIdx").asInt(fallbackIdx) : fallbackIdx;
                if (uid > 0) {
                    chapterTitles.put(uid, title.isEmpty() ? ("第 " + idx + " 章") : title);
                    chapterOrder.put(uid, idx);
                }
                fallbackIdx++;
            }
        }

        record RawItem(int chapterUid, String chapterTitleHint, long createTime, WeReadNoteItemDto item) {}
        Map<Integer, List<RawItem>> grouped = new LinkedHashMap<>();

        JsonNode updatedNode = bookmarkResp.path("updated");
        if (updatedNode.isArray()) {
            for (JsonNode bm : updatedNode) {
                String markText = bm.path("markText").asText("").trim();
                if (markText.isEmpty()) continue;
                int chapterUid = bm.path("chapterUid").asInt(0);
                long createTime = bm.path("createTime").asLong(0L);
                String id = bm.path("bookmarkId").asText("");
                if (id.isBlank()) id = "bm-" + chapterUid + "-" + createTime + "-" + Math.abs(markText.hashCode());
                grouped.computeIfAbsent(chapterUid, k -> new ArrayList<>()).add(new RawItem(
                        chapterUid,
                        null,
                        createTime,
                        new WeReadNoteItemDto(id, "highlight", markText, null, formatEpochDate(createTime))
                ));
            }
        }

        for (JsonNode wrapper : allReviews) {
            JsonNode rev = wrapper.has("review") && wrapper.path("review").isObject() ? wrapper.path("review") : wrapper;
            String content = rev.path("content").asText("").trim();
            String markText = rev.path("abstract").asText("").trim();
            if (content.isEmpty() && markText.isEmpty()) continue;
            int chapterUid = rev.path("chapterUid").asInt(0);
            String chapterName = rev.path("chapterName").asText("").trim();
            if (chapterUid > 0 && !chapterName.isEmpty()) {
                chapterTitles.putIfAbsent(chapterUid, chapterName);
                if (rev.has("chapterIdx")) {
                    chapterOrder.putIfAbsent(chapterUid, rev.path("chapterIdx").asInt(Integer.MAX_VALUE - 1));
                }
            }
            long createTime = rev.path("createTime").asLong(0L);
            String id = rev.path("reviewId").asText("");
            if (id.isBlank()) id = "rev-" + chapterUid + "-" + createTime + "-" + Math.abs(content.hashCode());
            grouped.computeIfAbsent(chapterUid, k -> new ArrayList<>()).add(new RawItem(
                    chapterUid,
                    chapterName,
                    createTime,
                    new WeReadNoteItemDto(id, "thought", markText, content, formatEpochDate(createTime))
            ));
        }

        List<Integer> sortedChapterUids = new ArrayList<>(grouped.keySet());
        sortedChapterUids.sort(Comparator
                .comparingInt((Integer uid) -> uid == 0 ? Integer.MAX_VALUE : chapterOrder.getOrDefault(uid, Integer.MAX_VALUE - 1))
                .thenComparingInt(Integer::intValue));

        List<WeReadChapterNotesDto> chapters = new ArrayList<>(sortedChapterUids.size());
        for (int uid : sortedChapterUids) {
            List<RawItem> rawItems = grouped.get(uid);
            rawItems.sort(Comparator.comparingLong(RawItem::createTime).reversed());
            String title = uid == 0
                    ? "全书书评与想法"
                    : chapterTitles.getOrDefault(uid, rawItems.stream()
                            .map(RawItem::chapterTitleHint)
                            .filter(s -> s != null && !s.isBlank())
                            .findFirst()
                            .orElse("未分章节"));
            chapters.add(new WeReadChapterNotesDto(
                    uid,
                    title,
                    rawItems.stream().map(RawItem::item).toList()
            ));
        }

        JsonNode bookNode = bookmarkResp.path("book");
        WeReadBookMetaDto meta = new WeReadBookMetaDto(
                bookId,
                firstNonBlank(knownBook != null ? knownBook.title() : null, bookNode.path("title").asText(""), "未命名书籍"),
                firstNonBlank(knownBook != null ? knownBook.author() : null, bookNode.path("author").asText(""), ""),
                normalizeCoverUrl(firstNonBlank(knownBook != null ? knownBook.cover() : null, bookNode.path("cover").asText(""), "")),
                knownBook != null ? knownBook.progress() : 0,
                knownBook != null ? knownBook.readingTimeSec() : 0L,
                knownBook != null ? knownBook.secret() : (bookNode.path("secret").asInt(0) == 1 ? 1 : 0),
                normalizeReaderUrl(firstNonBlank(
                        knownBook != null ? knownBook.readerLink() : null,
                        bookNode.path("readerLink").asText(""),
                        firstNonBlank(
                                knownBook != null ? knownBook.deepLink() : null,
                                bookNode.path("deepLink").asText(""),
                                "")))
        );

        return new WeReadBookNotesDto(meta, chapters, false, null);
    }

    private boolean isBookSecretForMember(String memberId, String bookId) {
        CachedNotes cachedNotes = notesCache.get(memberId + ":" + bookId);
        if (cachedNotes != null && cachedNotes.data() != null && cachedNotes.data().book() != null) {
            if (cachedNotes.data().book().secret() == 1) {
                return true;
            }
        }
        MemberWeReadBindingEntity binding = bindingMapper.selectById(memberId);
        if (binding == null) {
            return false;
        }
        WeReadOverviewDto overview = readCachedOverview(binding.getSummaryCacheJson());
        WeReadBookDto match = findBookInOverview(overview, bookId);
        if (match == null) {
            try {
                overview = getOverviewWithBinding(memberId, binding, false);
                match = findBookInOverview(overview, bookId);
            } catch (RuntimeException ignored) {
                // 概览拉取失败时以已有信息为准
            }
        }
        return match != null && match.secret() == 1;
    }

    // ---------------- 内部实现：WAO 内容渲染 ----------------

    private record RenderedImportContent(String title, String markdown) {}

    private RenderedImportContent renderDocForImport(String memberId, String docId, boolean requireNote) {
        DocEntity doc = docMapper.selectById(docId);
        if (doc == null || doc.getDeletedAt() != null) {
            throw new NotFoundException(requireNote ? "小记不存在" : "文档不存在");
        }
        boolean isNoteDoc = KnowledgeService.NOTES_KB_ID.equals(doc.getKbId());
        if (requireNote) {
            if (!isNoteDoc || !memberId.equals(doc.getAuthorId())) {
                throw new ForbiddenException("无权访问该小记");
            }
        } else {
            if (!knowledgeAccess.documentVisible(doc, memberId)) {
                throw new ForbiddenException("无权访问该文档");
            }
        }

        String fallbackTitle = requireNote ? "WAO 随手小记" : "WAO 知识库文档";
        String title = firstNonBlank(doc.getTitle(), fallbackTitle, fallbackTitle);
        String body = extractDocMarkdown(doc);
        if (body.isBlank()) {
            throw new BadRequestException("当前内容为空，无法送到微信读书");
        }
        String markdown = "# " + title + "\n\n" + body.trim() + "\n";
        return new RenderedImportContent(title, markdown);
    }

    private RenderedImportContent renderVoiceRecordingForImport(String memberId, String recordingId) {
        VoiceRecordingEntity rec = voiceRecordingMapper.selectById(recordingId);
        if (rec == null) {
            throw new NotFoundException("录音纪要不存在");
        }
        if (!memberId.equals(rec.getOwnerMemberId())) {
            throw new ForbiddenException("无权访问该录音纪要");
        }

        String title = firstNonBlank(rec.getTitle(), "WAO 录音纪要", "WAO 录音纪要");
        StringBuilder sb = new StringBuilder();
        sb.append("# ").append(title).append("\n\n");

        if (rec.getEditableMarkdown() != null && !rec.getEditableMarkdown().isBlank()) {
            sb.append(rec.getEditableMarkdown().trim()).append("\n");
        } else {
            String summary = extractVoiceAnalysisSummary(rec.getWaoAnalysisJson());
            if (!summary.isBlank()) {
                sb.append("## AI 纪要提炼\n\n").append(summary).append("\n\n");
            }
            if (rec.getTranscriptText() != null && !rec.getTranscriptText().isBlank()) {
                sb.append("## 完整转写\n\n").append(rec.getTranscriptText().trim()).append("\n");
            }
        }
        String markdown = sb.toString().trim();
        if (markdown.equals("# " + title)) {
            throw new BadRequestException("录音纪要正文为空，无法送到微信读书");
        }
        return new RenderedImportContent(title, markdown + "\n");
    }

    private String extractDocMarkdown(DocEntity doc) {
        if (doc.getContentMarkdown() != null && !doc.getContentMarkdown().isBlank()) {
            return doc.getContentMarkdown();
        }
        if (doc.getContentJson() != null && !doc.getContentJson().isBlank()) {
            try {
                JsonNode root = json.readTree(doc.getContentJson());
                StringBuilder sb = new StringBuilder();
                collectTextFromTipTap(root, sb);
                String extracted = sb.toString().trim();
                if (!extracted.isEmpty()) return extracted;
            } catch (IOException ignored) {
                // fallback to blocksJson
            }
        }
        if (doc.getBlocksJson() != null && !doc.getBlocksJson().isBlank()) {
            try {
                JsonNode blocks = json.readTree(doc.getBlocksJson());
                StringBuilder sb = new StringBuilder();
                if (blocks.isArray()) {
                    for (JsonNode block : blocks) {
                        String text = block.path("text").asText("").trim();
                        if (text.isEmpty()) text = block.path("content").asText("").trim();
                        if (!text.isEmpty()) {
                            String type = block.path("type").asText("");
                            if ("h1".equals(type)) sb.append("# ").append(text).append("\n\n");
                            else if ("h2".equals(type)) sb.append("## ").append(text).append("\n\n");
                            else if ("h3".equals(type)) sb.append("### ").append(text).append("\n\n");
                            else if ("quote".equals(type)) sb.append("> ").append(text).append("\n\n");
                            else sb.append(text).append("\n\n");
                        }
                    }
                }
                return sb.toString().trim();
            } catch (IOException ignored) {
                // ignore malformed blocks
            }
        }
        return "";
    }

    private void collectTextFromTipTap(JsonNode node, StringBuilder sb) {
        if (node == null) return;
        if (node.isObject()) {
            String type = node.path("type").asText("");
            if ("text".equals(type)) {
                sb.append(node.path("text").asText(""));
                return;
            }
            if ("hardBreak".equals(type)) {
                sb.append("\n");
                return;
            }
            JsonNode content = node.path("content");
            if (content.isArray()) {
                for (JsonNode child : content) {
                    collectTextFromTipTap(child, sb);
                }
                if (Set.of("paragraph", "heading", "blockquote", "listItem", "codeBlock").contains(type)) {
                    sb.append("\n\n");
                }
            }
        } else if (node.isArray()) {
            for (JsonNode child : node) {
                collectTextFromTipTap(child, sb);
            }
        }
    }

    private String extractVoiceAnalysisSummary(String analysisJson) {
        if (analysisJson == null || analysisJson.isBlank()) return "";
        try {
            JsonNode root = json.readTree(analysisJson);
            StringBuilder sb = new StringBuilder();
            String headline = root.path("summary").asText("").trim();
            if (!headline.isEmpty()) sb.append(headline).append("\n\n");
            JsonNode sections = root.path("sections");
            if (sections.isArray()) {
                for (JsonNode section : sections) {
                    String heading = section.path("title").asText("").trim();
                    if (!heading.isEmpty()) sb.append("### ").append(heading).append("\n");
                    JsonNode items = section.path("items");
                    if (items.isArray()) {
                        for (JsonNode item : items) {
                            String line = item.isTextual() ? item.asText("") : firstNonBlank(
                                    item.path("text").asText(""),
                                    item.path("title").asText(""),
                                    item.path("content").asText(""));
                            if (!line.isBlank()) sb.append("- ").append(line.trim()).append("\n");
                        }
                    }
                    sb.append("\n");
                }
            }
            return sb.toString().trim();
        } catch (IOException ignored) {
            return "";
        }
    }

    // ---------------- 工具方法 ----------------

    static String buildKeyHint(String apiKey) {
        String key = apiKey.trim();
        if (key.length() <= 6) {
            return "***" + key.substring(Math.max(0, key.length() - 2));
        }
        String prefix = key.substring(0, Math.min(4, key.length() - 4));
        String suffix = key.substring(key.length() - 4);
        String hint = prefix + "***" + suffix;
        return hint.length() > 16 ? hint.substring(0, 16) : hint;
    }

    private static boolean isMpPresent(JsonNode mpNode) {
        if (mpNode == null || mpNode.isMissingNode() || mpNode.isNull()) return false;
        if (mpNode.isObject()) return mpNode.size() > 0;
        if (mpNode.isArray()) return mpNode.size() > 0;
        if (mpNode.isTextual()) return !mpNode.asText("").isBlank();
        return true;
    }

    private static long computeWeeklyCompareSec(JsonNode weeklyData, long weeklyDurationSec) {
        if (weeklyData.has("compareSec") && weeklyData.path("compareSec").isNumber()) {
            return weeklyData.path("compareSec").asLong(0L);
        }
        if (weeklyData.has("compare") && weeklyData.path("compare").isNumber() && weeklyDurationSec > 0) {
            double ratio = weeklyData.path("compare").asDouble(0.0);
            if (Double.isFinite(ratio) && (1.0 + ratio) > 0.01) {
                double prev = weeklyDurationSec / (1.0 + ratio);
                return Math.round(weeklyDurationSec - prev);
            }
        }
        return 0L;
    }

    private static List<DailyBarDto> buildDailyBars(JsonNode weeklyData, Instant now) {
        LocalDate monday;
        long baseTime = weeklyData.path("baseTime").asLong(0L);
        if (baseTime > 0L) {
            monday = Instant.ofEpochSecond(baseTime).atZone(BUSINESS_ZONE).toLocalDate()
                    .with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
        } else {
            monday = now.atZone(BUSINESS_ZONE).toLocalDate()
                    .with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY));
        }

        Map<LocalDate, Long> durationByDate = new HashMap<>();
        JsonNode readTimes = weeklyData.path("readTimes");
        if (readTimes.isObject()) {
            var fields = readTimes.fields();
            while (fields.hasNext()) {
                var entry = fields.next();
                try {
                    long epoch = Long.parseLong(entry.getKey().trim());
                    long sec = Math.max(0L, entry.getValue().asLong(0L));
                    LocalDate day = Instant.ofEpochSecond(epoch).atZone(BUSINESS_ZONE).toLocalDate();
                    durationByDate.merge(day, sec, Long::sum);
                } catch (NumberFormatException ignored) {
                    // ignore non-numeric bucket keys
                }
            }
        }

        List<DailyBarDto> bars = new ArrayList<>(7);
        for (int i = 0; i < 7; i++) {
            LocalDate day = monday.plusDays(i);
            long sec = durationByDate.getOrDefault(day, 0L);
            bars.add(new DailyBarDto(DATE_FMT.format(day), WEEKDAY_LABELS[i], sec));
        }
        return bars;
    }

    private static int computeStreakDays(JsonNode weeklyData, List<DailyBarDto> bars, int activeDays, Instant now) {
        if (weeklyData.has("streakDays") && weeklyData.path("streakDays").isNumber()) {
            return Math.max(0, weeklyData.path("streakDays").asInt(0));
        }
        LocalDate today = now.atZone(BUSINESS_ZONE).toLocalDate();
        int todayIdx = -1;
        for (int i = 0; i < bars.size(); i++) {
            if (bars.get(i).date().equals(DATE_FMT.format(today))) {
                todayIdx = i;
                break;
            }
        }
        if (todayIdx < 0) {
            todayIdx = bars.size() - 1;
        }
        int cursor = todayIdx;
        if (cursor > 0 && bars.get(cursor).durationSec() < 60) {
            cursor--;
        }
        int streak = 0;
        while (cursor >= 0 && bars.get(cursor).durationSec() >= 60) {
            streak++;
            cursor--;
        }
        return streak > 0 ? streak : Math.min(activeDays, 7);
    }

    private static int extractProgress(JsonNode progBook, NotebookStat nb, boolean finishReading) {
        if (progBook != null && progBook.has("progress") && progBook.path("progress").isNumber()) {
            return clampProgress(progBook.path("progress").asInt(0));
        }
        if (nb != null && nb.readingProgress() > 0) {
            return clampProgress(nb.readingProgress());
        }
        return finishReading ? 100 : 0;
    }

    private static long extractReadingTimeSec(JsonNode progBook) {
        if (progBook == null) return 0L;
        if (progBook.has("readingTime") && progBook.path("readingTime").isNumber()) {
            return Math.max(0L, progBook.path("readingTime").asLong(0L));
        }
        if (progBook.has("recordReadingTime") && progBook.path("recordReadingTime").isNumber()) {
            return Math.max(0L, progBook.path("recordReadingTime").asLong(0L));
        }
        return 0L;
    }

    private static int clampProgress(int raw) {
        return Math.max(0, Math.min(100, raw));
    }

    private int cooldownRemainingSec(String memberId, Instant now) {
        Instant last = lastManualRefresh.get(memberId);
        if (last == null) return 0;
        long elapsedSec = Duration.between(last, now).getSeconds();
        long remaining = MANUAL_REFRESH_COOLDOWN.getSeconds() - elapsedSec;
        return remaining > 0 ? (int) remaining : 0;
    }

    private void clearMemberMemoryCaches(String memberId) {
        lastManualRefresh.remove(memberId);
        String prefix = memberId + ":";
        notesCache.keySet().removeIf(key -> key.startsWith(prefix));
    }

    private WeReadOverviewDto readCachedOverview(String cacheJson) {
        if (cacheJson == null || cacheJson.isBlank()) return null;
        try {
            return json.readValue(cacheJson, WeReadOverviewDto.class);
        } catch (IOException ex) {
            return null;
        }
    }

    private static WeReadBookDto findBookInOverview(WeReadOverviewDto overview, String bookId) {
        if (overview == null || overview.books() == null) return null;
        for (WeReadBookDto b : overview.books()) {
            if (b != null && bookId.equals(b.bookId())) {
                return b;
            }
        }
        return null;
    }

    private static WeReadOverviewDto withMeta(WeReadOverviewDto src, boolean stale, String error, int cooldownRemainingSec) {
        return new WeReadOverviewDto(
                stale,
                error,
                src.weeklyDurationSec(),
                src.weeklyCompareSec(),
                src.weeklyActiveDays(),
                src.streakDays(),
                src.dailyBars(),
                src.shelfTotalCount(),
                src.ebookCount(),
                src.albumCount(),
                src.mpCount(),
                src.topBooks(),
                src.books(),
                src.albums(),
                src.syncedAt(),
                cooldownRemainingSec
        );
    }

    private WeReadOverviewDto degradedOverview(WeReadOverviewDto cached, String error, int cooldownRemainingSec) {
        String safeError = WeReadGatewayClient.sanitize(error);
        if (cached != null) {
            return withMeta(cached, true, safeError, cooldownRemainingSec);
        }
        return new WeReadOverviewDto(
                true,
                safeError,
                0L,
                0L,
                0,
                0,
                buildDailyBars(json.createObjectNode(), clock.instant()),
                0,
                0,
                0,
                0,
                List.of(),
                List.of(),
                List.of(),
                null,
                cooldownRemainingSec
        );
    }

    private static WeReadBookNotesDto fallbackNotes(
            CachedNotes cached, WeReadBookDto knownBook, String bookId, String error) {
        String safeError = WeReadGatewayClient.sanitize(error);
        if (cached != null && cached.data() != null) {
            return new WeReadBookNotesDto(cached.data().book(), cached.data().chapters(), true, safeError);
        }
        WeReadBookMetaDto meta = new WeReadBookMetaDto(
                bookId,
                knownBook != null ? knownBook.title() : "未命名书籍",
                knownBook != null ? knownBook.author() : "",
                knownBook != null ? knownBook.cover() : "",
                knownBook != null ? knownBook.progress() : 0,
                knownBook != null ? knownBook.readingTimeSec() : 0L,
                knownBook != null ? knownBook.secret() : 0,
                knownBook != null ? knownBook.readerLink() : ""
        );
        return new WeReadBookNotesDto(meta, List.of(), true, safeError);
    }

    private static WeReadBindingDto toBindingDto(MemberWeReadBindingEntity entity) {
        return new WeReadBindingDto(
                true,
                entity.getKeyHint(),
                !Boolean.FALSE.equals(entity.getShareReadingEnabled()),
                entity.getSummarySyncedAt() == null ? null : ISO_LOCAL_FMT.format(entity.getSummarySyncedAt())
        );
    }

    private static String safeFileStem(String title) {
        String cleaned = INVALID_FILENAME_CHARS.matcher(title == null ? "" : title.trim()).replaceAll(" ").trim();
        if (cleaned.isEmpty()) return "WAO文档";
        return cleaned.length() > 80 ? cleaned.substring(0, 80).trim() : cleaned;
    }

    public static String normalizeCoverUrl(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return "";
        if (trimmed.startsWith("//")) {
            return "https:" + trimmed;
        }
        String lower = trimmed.toLowerCase(Locale.ROOT);
        if (lower.startsWith("http://")) {
            return "https://" + trimmed.substring(7);
        }
        if (lower.startsWith("https://")) {
            return trimmed;
        }
        return "";
    }

    public static String normalizeReaderUrl(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return "";
        if (trimmed.startsWith("//")) {
            return "https:" + trimmed;
        }
        String lower = trimmed.toLowerCase(Locale.ROOT);
        if (lower.startsWith("http://")) {
            return "https://" + trimmed.substring(7);
        }
        if (lower.startsWith("https://") || lower.startsWith("weread://")) {
            return trimmed;
        }
        return "";
    }

    private static String firstNonBlank(String a, String b, String c) {
        if (a != null && !a.isBlank()) return a.trim();
        if (b != null && !b.isBlank()) return b.trim();
        return c == null ? "" : c.trim();
    }

    private static String trimToEmpty(String s) {
        return s == null ? "" : s.trim();
    }

    private static String formatInstant(Instant instant) {
        return ISO_LOCAL_FMT.format(LocalDateTime.ofInstant(instant, BUSINESS_ZONE));
    }

    private static String formatEpochDate(long epochSec) {
        if (epochSec <= 0L) return "";
        return DATE_FMT.format(Instant.ofEpochSecond(epochSec).atZone(BUSINESS_ZONE));
    }

    private static String formatEpochDateTime(long epochSec) {
        if (epochSec <= 0L) return "";
        return DATETIME_FMT.format(Instant.ofEpochSecond(epochSec).atZone(BUSINESS_ZONE));
    }
}
