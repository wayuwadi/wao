package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.MessageConversionDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedAttachmentDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedDispatchDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedMessageDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CompleteRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreateDispatchRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.CreateDispatchResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatRequest;
import cn.wayuwa.wao.dto.OrcaRelayDtos.HeartbeatResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.NodesResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaBotDirectoryItemDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaDispatchDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaNodeBotDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaNodeDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaSharedTargetDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaTargetsResponse;
import cn.wayuwa.wao.dto.OrcaRelayDtos.ReceiptRequest;
import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.mapper.ConversationMapper.SharedOrcaTwinRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.AttachmentRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.AttachmentSizeRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.DispatchRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.MessageRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.NodeRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.RoomHeader;
import cn.wayuwa.wao.service.GroupOrcaTwinService.NodeOnlineSummary;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.time.temporal.ChronoUnit;
import java.util.Locale;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.IdentityHashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/** 属主个人 Orca 执行节点与远程派发接力队列服务。严格按 member_id 隔离。 */
@Service
public class MemberOrcaRelayService {
    private static final Logger log = LoggerFactory.getLogger(MemberOrcaRelayService.class);
    private static final int MAX_BOTS = 50;
    public static final int MAX_SEQS = 60;
    public static final int MAX_ATTACHMENTS = 60;
    public static final long MAX_TOTAL_ATTACHMENT_BYTES = 200L * 1024 * 1024;
    private static final int MAX_RAW_ATTACHMENTS_SCAN = 500;
    public static final int MAX_INSTRUCTION_CHARS = 2000;
    public static final String DISPATCH_KIND_AUTO_EVOLVE = "auto_evolve";
    public static final String DISPATCH_KIND_AUTO_EVOLVE_STOP = "auto_evolve_stop";
    private static final String AUTO_EVOLVE_ROOM_SENTINEL = "00000000000000000000000000000000";
    private static final int MAX_SNAPSHOT_BYTES = 256 * 1024;
    private static final Duration ONLINE_THRESHOLD = Duration.ofSeconds(90);
    private static final Duration STALE_THRESHOLD = Duration.ofMinutes(5);
    private static final Duration DISPATCH_TTL = Duration.ofHours(12);
    private static final Duration LEASE_DURATION = Duration.ofSeconds(180);

    private static final Pattern DEVICE_ID_RE = Pattern.compile("^[A-Za-z0-9_-]{8,64}$");
    private static final Pattern CLIENT_REQ_RE = Pattern.compile("^[A-Za-z0-9_-]{8,64}$");
    private static final Pattern BOT_ID_RE = Pattern.compile("^[A-Za-z0-9_-]{1,128}$");
    private static final Pattern CHAT_ID_RE = Pattern.compile("^[A-Za-z0-9_-]{1,128}$");
    private static final Pattern ATT_KEY_RE = Pattern.compile("^\\d+:\\d+$");
    private static final Pattern HASH_RE = Pattern.compile("^[a-fA-F0-9]{64}$");
    private static final Pattern FORBIDDEN_SECRET_RE = Pattern.compile(
            "(?i)(/users/|/home/|\\borcawh_|\\bbearer\\s+|\\bsk-)");

    private static final TypeReference<List<OrcaNodeBotDto>> BOTS_TYPE = new TypeReference<>() {};
    private static final TypeReference<List<Long>> SEQS_TYPE = new TypeReference<>() {};
    private static final TypeReference<List<String>> STRINGS_TYPE = new TypeReference<>() {};

    private final MemberOrcaRelayMapper mapper;
    private final ConversationMapper conversations;
    private final ConversationConversionMapper conversionMapper;
    private final OrcaMessageStatusSink statusSink;
    private final ObjectMapper json;
    @Autowired(required = false)
    private ApplicationEventPublisher events;
    @Autowired(required = false)
    private GroupOrcaTwinService groupOrcaTwins;

    public MemberOrcaRelayService(
            MemberOrcaRelayMapper mapper,
            ConversationMapper conversations,
            ConversationConversionMapper conversionMapper,
            OrcaMessageStatusSink statusSink,
            ObjectMapper json) {
        this.mapper = mapper;
        this.conversations = conversations;
        this.conversionMapper = conversionMapper;
        this.statusSink = statusSink;
        this.json = json;
    }

    @Transactional
    public HeartbeatResponse heartbeat(String actor, HeartbeatRequest req) {
        requireActor(actor);
        String deviceId = requireDeviceId(req.deviceId());
        String label = truncate(req.deviceLabel(), 80, "执行节点");
        String platform = truncate(req.platform(), 24, "macos");
        String version = truncate(req.appVersion(), 40, "");
        String botsJson = encodeSanitizedBots(req.bots());
        String snapshotJson = sanitizeSnapshotJson(req.needsYouSnapshotJson());
        String snapshotHash = snapshotJson == null ? null : normalizeSnapshotHash(req.snapshotHash());
        LocalDateTime now = LocalDateTime.now();
        reconcileExpired(actor, now);
        mapper.upsertNode(actor, deviceId, label, platform, version,
                req.orcaInstalled(), req.orcaRunning(), botsJson, snapshotJson, snapshotHash, now);
        long pending = mapper.countPendingDispatches(actor, deviceId, now);
        return new HeartbeatResponse(pending, now);
    }

    @Transactional(readOnly = true)
    public NodesResponse listNodes(String actor) {
        requireActor(actor);
        LocalDateTime now = LocalDateTime.now();
        List<OrcaNodeDto> nodes = mapper.findNodesByMember(actor).stream()
                .map(row -> toNodeDto(row, now))
                .toList();
        return new NodesResponse(now, nodes);
    }

    /**
     * 返回「转到 Orca」目标目录：当前成员本人已注册执行节点，以及聊天中已授权给当前成员的他人共享数字分身（脱敏，绝不暴露属主设备标识或宿主机名）。
     */
    @Transactional(readOnly = true)
    public OrcaTargetsResponse listTargets(String actor, String rawRoomId) {
        requireActor(actor);
        String roomId = StringUtils.hasText(rawRoomId) ? rawRoomId.trim() : null;
        if (roomId != null) {
            Access actorAccess = conversations.access(roomId, actor);
            if (actorAccess == null || actorAccess.topic()) {
                throw new NotFoundException("ORCA_ROOM_NOT_FOUND", "会话不存在或已退出");
            }
        }
        LocalDateTime now = LocalDateTime.now();
        List<OrcaNodeDto> nodes = mapper.findNodesByMember(actor).stream()
                .map(row -> toNodeDto(row, now))
                .toList();

        List<SharedOrcaTwinRow> rawTwins = conversations.findSharedOrcaTwinsForMember(actor);
        if (rawTwins == null || rawTwins.isEmpty()) {
            return new OrcaTargetsResponse(now, nodes, List.of());
        }

        Map<String, Boolean> ownerInCurrentRoomCache = new HashMap<>();
        List<SharedOrcaTwinRow> eligible = new ArrayList<>();
        LinkedHashSet<String> ownerIds = new LinkedHashSet<>();
        for (SharedOrcaTwinRow row : rawTwins) {
            if (row == null
                    || !GroupOrcaTwinService.BOT_KIND_ORCA_TWIN.equals(row.botKind())
                    || !StringUtils.hasText(row.ownerMemberId())
                    || actor.equals(row.ownerMemberId())
                    || !StringUtils.hasText(row.orcaBotId())) {
                continue;
            }
            List<String> allowedIds = readJson(row.allowedMemberIdsJson(), STRINGS_TYPE, List.of());
            if (!GroupOrcaTwinService.isAuthorized(actor, row.ownerMemberId(), row.invokePolicy(), allowedIds)) {
                continue;
            }
            if (roomId != null && !roomId.equals(row.sourceRoomId())) {
                boolean ownerInRoom = ownerInCurrentRoomCache.computeIfAbsent(row.ownerMemberId(), ownerId -> {
                    Access ownerAccess = conversations.access(roomId, ownerId);
                    return ownerAccess != null && !ownerAccess.topic();
                });
                if (!ownerInRoom) {
                    continue;
                }
            }
            eligible.add(row);
            ownerIds.add(row.ownerMemberId());
        }
        if (eligible.isEmpty()) {
            return new OrcaTargetsResponse(now, nodes, List.of());
        }

        Map<String, List<NodeRow>> nodesByOwner = new HashMap<>();
        List<NodeRow> loadedNodes = mapper.findNodesByMembers(ownerIds);
        if (loadedNodes != null) {
            for (NodeRow node : loadedNodes) {
                if (node != null && node.memberId() != null) {
                    nodesByOwner.computeIfAbsent(node.memberId(), ignored -> new ArrayList<>()).add(node);
                }
            }
        }
        Map<NodeRow, Map<String, OrcaNodeBotDto>> parsedBotsByNode = new IdentityHashMap<>();

        Comparator<OrcaSharedTargetDto> rank = (a, b) -> {
            if (a.inCurrentRoom() != b.inCurrentRoom()) {
                return a.inCurrentRoom() ? -1 : 1;
            }
            if (a.paused() != b.paused()) {
                return a.paused() ? 1 : -1;
            }
            int stateDiff = onlineStateRank(b.onlineState()) - onlineStateRank(a.onlineState());
            if (stateDiff != 0) return stateDiff;
            int nameDiff = a.botName().compareTo(b.botName());
            if (nameDiff != 0) return nameDiff;
            return a.groupBotId().compareTo(b.groupBotId());
        };

        Map<String, OrcaSharedTargetDto> deduped = new LinkedHashMap<>();
        for (SharedOrcaTwinRow row : eligible) {
            List<NodeRow> ownerNodes = nodesByOwner.getOrDefault(row.ownerMemberId(), List.of());
            NodeOnlineSummary summary = GroupOrcaTwinService.resolveBotOnlineSummary(
                    ownerNodes, row.orcaBotId(), row.preferredNodeId(), now, parsedBotsByNode, json);
            boolean inCurrentRoom = roomId != null && roomId.equals(row.sourceRoomId());
            String sourceRoomTitle = StringUtils.hasText(row.sourceRoomTitle())
                    ? row.sourceRoomTitle().trim()
                    : (row.sourceDirect() ? "私聊" : "群聊");
            String ownerName = StringUtils.hasText(row.ownerName())
                    ? row.ownerName().trim()
                    : row.ownerMemberId();
            String botName = StringUtils.hasText(row.name()) ? row.name().trim() : row.orcaBotId();
            OrcaSharedTargetDto dto = new OrcaSharedTargetDto(
                    row.id(),
                    row.orcaBotId(),
                    botName,
                    row.ownerMemberId(),
                    ownerName,
                    row.sourceRoomId(),
                    sourceRoomTitle,
                    inCurrentRoom,
                    row.paused(),
                    summary.online(),
                    summary.onlineState());
            String key = row.ownerMemberId() + "\0" + row.orcaBotId();
            OrcaSharedTargetDto existing = deduped.get(key);
            if (existing == null || rank.compare(dto, existing) < 0) {
                deduped.put(key, dto);
            }
        }
        List<OrcaSharedTargetDto> sharedTargets = deduped.values().stream()
                .sorted(rank)
                .toList();
        return new OrcaTargetsResponse(now, nodes, sharedTargets);
    }

    /** 聚合当前成员名下多节点注册的可用 Orca Bot 目录（按未暂停、在线状态、最新心跳去重择优）。 */
    @Transactional(readOnly = true)
    public List<OrcaBotDirectoryItemDto> listBots(String actor) {
        requireActor(actor);
        LocalDateTime now = LocalDateTime.now();
        List<OrcaNodeDto> nodes = mapper.findNodesByMember(actor).stream()
                .map(row -> toNodeDto(row, now))
                .toList();
        record BotHostCandidate(OrcaNodeDto node, OrcaNodeBotDto bot, int order) {}
        Comparator<BotHostCandidate> rank = (a, b) -> {
            if (a.bot().paused() != b.bot().paused()) {
                return a.bot().paused() ? 1 : -1;
            }
            int stateDiff = onlineStateRank(b.node().onlineState()) - onlineStateRank(a.node().onlineState());
            if (stateDiff != 0) return stateDiff;
            LocalDateTime aSeen = a.node().lastSeenAt();
            LocalDateTime bSeen = b.node().lastSeenAt();
            if (aSeen != null && bSeen != null && !aSeen.equals(bSeen)) {
                return bSeen.compareTo(aSeen);
            }
            return Integer.compare(a.order(), b.order());
        };
        Map<String, BotHostCandidate> bestByBotId = new LinkedHashMap<>();
        int seq = 0;
        for (OrcaNodeDto node : nodes) {
            if (node.bots() == null) continue;
            for (OrcaNodeBotDto bot : node.bots()) {
                if (bot == null || !StringUtils.hasText(bot.id()) || !StringUtils.hasText(bot.name())) continue;
                BotHostCandidate candidate = new BotHostCandidate(node, bot, seq++);
                BotHostCandidate existing = bestByBotId.get(bot.id());
                if (existing == null || rank.compare(candidate, existing) < 0) {
                    bestByBotId.put(bot.id(), candidate);
                }
            }
        }
        return bestByBotId.values().stream()
                .sorted(rank)
                .map(item -> new OrcaBotDirectoryItemDto(
                        item.bot().id(),
                        item.bot().name(),
                        item.node().deviceId(),
                        item.node().deviceLabel(),
                        item.node().platform(),
                        item.node().onlineState(),
                        item.bot().paused(),
                        item.bot().specialty(),
                        item.bot().hasHomeChat()))
                .toList();
    }

    private static int onlineStateRank(String state) {
        if ("online".equals(state)) return 3;
        if ("sleeping_or_stale".equals(state)) return 2;
        return 1;
    }

    public record AutoEvolveDispatchResult(String dispatchId, boolean dispatched, boolean orcaOnline, String notice) {
        public static AutoEvolveDispatchResult offline(String notice) {
            return new AutoEvolveDispatchResult(null, false, false, notice);
        }
    }

    /** 检查当前成员名下是否存在在线的本机 Orca 执行节点。 */
    @Transactional(readOnly = true)
    public boolean hasOnlineNode(String actor) {
        requireActor(actor);
        LocalDateTime now = LocalDateTime.now();
        return mapper.findNodesByMember(actor).stream()
                .map(row -> toNodeDto(row, now))
                .anyMatch(node -> "online".equals(node.onlineState()));
    }

    /**
     * 复用既有个人 Orca 中继队列下发自进化启动或急停指令（0 新守护进程、0 新令牌体系）。
     * 本机 Orca 桌面端离线时优雅返回离线提示，不抛 500。
     */
    @Transactional
    public AutoEvolveDispatchResult dispatchAutoEvolve(
            String actor, String dispatchKind, String instruction, String clientReqId) {
        requireActor(actor);
        LocalDateTime now = LocalDateTime.now();
        reconcileExpired(actor, now);
        List<OrcaBotDirectoryItemDto> bots = listBots(actor);
        OrcaBotDirectoryItemDto target = bots.stream()
                .filter(b -> !b.paused() && "online".equals(b.onlineState()))
                .filter(b -> b.botName().contains("娃哥") || b.botName().toLowerCase(Locale.ROOT).contains("wao"))
                .findFirst()
                .orElseGet(() -> bots.stream()
                        .filter(b -> !b.paused() && "online".equals(b.onlineState()))
                        .findFirst()
                        .orElse(null));
        if (target == null) {
            boolean anyOnline = hasOnlineNode(actor);
            String msg = anyOnline
                    ? "当前在线的 Orca 节点未检测到可用个人域 WAO 协调 Bot，任务已记录但暂未下发。"
                    : "需本机 Orca 桌面端在线承接：当前未检测到在线节点，任务已记录但暂未下发。";
            return new AutoEvolveDispatchResult(null, false, anyOnline, msg);
        }

        String safeClientReqId = truncate(clientReqId, 64, "ae_" + newId().substring(0, 24));
        DispatchRow existing = mapper.findByClientRequestId(actor, safeClientReqId);
        if (existing != null) {
            return new AutoEvolveDispatchResult(existing.id(), true, true, null);
        }

        String id = newId();
        LocalDateTime expiresAt = now.plus(DISPATCH_TTL);
        String safeInstruction = truncate(instruction, MAX_INSTRUCTION_CHARS, "");
        try {
            mapper.insertDispatch(
                    id,
                    actor,
                    safeClientReqId,
                    target.nodeId(),
                    target.botId(),
                    truncate(target.botName(), 120, target.botId()),
                    "home",
                    AUTO_EVOLVE_ROOM_SENTINEL,
                    "[]",
                    false,
                    null,
                    safeInstruction,
                    expiresAt,
                    now,
                    dispatchKind,
                    null);
        } catch (DuplicateKeyException dup) {
            DispatchRow raced = mapper.findByClientRequestId(actor, safeClientReqId);
            if (raced != null) {
                return new AutoEvolveDispatchResult(raced.id(), true, true, null);
            }
            throw dup;
        }
        DispatchRow created = mapper.findByIdAndMember(id, actor);
        publishQueued(actor, created, List.of());
        return new AutoEvolveDispatchResult(id, true, true, null);
    }

    @Transactional
    public void deleteNode(String actor, String deviceId) {
        requireActor(actor);
        String cleanId = deviceId == null ? "" : deviceId.trim();
        if (!DEVICE_ID_RE.matcher(cleanId).matches()) {
            throw new NotFoundException("执行节点不存在");
        }
        if (mapper.deleteNode(actor, cleanId) != 1) {
            throw new NotFoundException("执行节点不存在");
        }
    }

    @Transactional
    public CreateDispatchResponse createDispatch(String actor, CreateDispatchRequest req) {
        requireActor(actor);
        String clientReqId = req.clientRequestId() == null ? "" : req.clientRequestId().trim();
        if (!CLIENT_REQ_RE.matcher(clientReqId).matches()) {
            throw new BadRequestException("ORCA_REQUEST_ID_INVALID", "派发幂等标识无效，请重试");
        }
        String groupBotId = StringUtils.hasText(req.groupBotId()) ? req.groupBotId().trim() : null;
        if (groupBotId != null) {
            return createSharedTwinDispatch(actor, req, clientReqId, groupBotId);
        }
        LocalDateTime now = LocalDateTime.now();
        reconcileExpired(actor, now);
        DispatchRow existing = mapper.findByClientRequestId(actor, clientReqId);
        if (existing != null) {
            return new CreateDispatchResponse(toDispatchDto(existing, actor), List.of());
        }

        String roomId = req.roomId() == null ? "" : req.roomId().trim();
        Access access = conversations.access(roomId, actor);
        if (access == null || access.topic()) {
            throw new NotFoundException("ORCA_ROOM_NOT_FOUND", "会话不存在或已退出");
        }

        List<Long> seqs = validateSeqs(roomId, access, req.seqs());
        String botId = req.botId() == null ? "" : req.botId().trim();
        if (!BOT_ID_RE.matcher(botId).matches() || "access-request".equals(botId)) {
            throw new BadRequestException("ORCA_BOT_INVALID", "目标 Orca Bot 标识无效");
        }
        String botName = truncate(req.botName(), 120, "");
        if (botName.isEmpty()) {
            throw new BadRequestException("ORCA_BOT_REQUIRED", "请选择目标 Orca Bot");
        }
        String mode = validateDispatchMode(req.mode());
        String targetNodeId = StringUtils.hasText(req.targetNodeId()) ? req.targetNodeId().trim() : null;
        if (targetNodeId != null) {
            if (!DEVICE_ID_RE.matcher(targetNodeId).matches()) {
                throw new NotFoundException("ORCA_NODE_NOT_FOUND", "目标执行节点不存在或已被移除，请刷新节点列表后重试");
            }
            if (mapper.findNode(actor, targetNodeId) == null) {
                throw new NotFoundException("ORCA_NODE_NOT_FOUND", "目标执行节点不存在或已被移除，请刷新节点列表后重试");
            }
        }
        String instruction = validateInstruction(req.instruction());
        boolean includeQuotes = req.includeQuotes() == null || req.includeQuotes();
        List<String> selectedAttachments = normalizeSelectedAttachments(req.selectedAttachments());
        validateSelectedAttachmentBytes(roomId, seqs, selectedAttachments);
        String selectedAttJson = selectedAttachments == null ? null : writeJson(selectedAttachments);
        String id = newId();
        LocalDateTime expiresAt = now.plus(DISPATCH_TTL);

        try {
            mapper.insertDispatch(id, actor, clientReqId, targetNodeId, botId, botName, mode,
                    roomId, writeJson(seqs), includeQuotes, selectedAttJson, instruction, expiresAt, now,
                    "handoff", null);
        } catch (DuplicateKeyException dup) {
            DispatchRow raced = mapper.findByClientRequestId(actor, clientReqId);
            if (raced != null) return new CreateDispatchResponse(toDispatchDto(raced, actor), List.of());
            throw dup;
        }
        List<MessageConversionDto> convs = statusSink.onQueued(actor, roomId, seqs, id, botName);
        DispatchRow created = mapper.findByIdAndMember(id, actor);
        publishQueued(actor, created, seqs);
        return new CreateDispatchResponse(toDispatchDto(created, actor), convs);
    }

    private CreateDispatchResponse createSharedTwinDispatch(
            String actor, CreateDispatchRequest req, String clientReqId, String groupBotId) {
        String roomId = req.roomId() == null ? "" : req.roomId().trim();
        Access actorAccess = conversations.access(roomId, actor);
        if (actorAccess == null || actorAccess.topic()) {
            throw new NotFoundException("ORCA_ROOM_NOT_FOUND", "会话不存在或已退出");
        }

        SharedOrcaTwinRow twin = conversations.findOrcaTwinById(groupBotId);
        if (twin == null
                || twin.sourceDissolved()
                || "topic".equals(twin.sourceRoomKind())
                || !GroupOrcaTwinService.BOT_KIND_ORCA_TWIN.equals(twin.botKind())
                || !StringUtils.hasText(twin.ownerMemberId())
                || !StringUtils.hasText(twin.orcaBotId())) {
            throw new NotFoundException("ORCA_SHARED_BOT_NOT_FOUND", "共享数字分身不存在或已移出");
        }

        // 校验发起人与属主均仍是分身所属源会话的有效成员，防止伪造 groupBotId 盗用其他会话的私有分身。
        Access sourceActorAccess = roomId.equals(twin.sourceRoomId())
                ? actorAccess
                : conversations.access(twin.sourceRoomId(), actor);
        if (sourceActorAccess == null || sourceActorAccess.topic()) {
            throw new NotFoundException("ORCA_SHARED_BOT_NOT_FOUND", "共享数字分身不存在或已移出");
        }
        String ownerMemberId = twin.ownerMemberId();
        boolean isOwner = actor.equals(ownerMemberId);
        Access sourceOwnerAccess = isOwner
                ? sourceActorAccess
                : conversations.access(twin.sourceRoomId(), ownerMemberId);
        if (sourceOwnerAccess == null || sourceOwnerAccess.topic()) {
            throw new NotFoundException("ORCA_SHARED_BOT_NOT_FOUND", "共享数字分身不存在或已移出");
        }

        List<String> allowedIds = readJson(twin.allowedMemberIdsJson(), STRINGS_TYPE, List.of());
        if (!GroupOrcaTwinService.isAuthorized(actor, ownerMemberId, twin.invokePolicy(), allowedIds)) {
            throw new ForbiddenException("ORCA_SHARED_BOT_FORBIDDEN", "你当前无权使用该共享数字分身");
        }
        if (twin.paused()) {
            throw new ConflictException("ORCA_SHARED_BOT_PAUSED", "该数字分身已被主人暂停");
        }

        String boundBotId = twin.orcaBotId().trim();
        if (!BOT_ID_RE.matcher(boundBotId).matches() || "access-request".equals(boundBotId)) {
            throw new BadRequestException("ORCA_BOT_INVALID", "目标 Orca Bot 标识无效");
        }
        if (StringUtils.hasText(req.botId()) && !boundBotId.equals(req.botId().trim())) {
            throw new BadRequestException("ORCA_BOT_MISMATCH", "目标机器人与共享数字分身绑定不一致");
        }
        String boundNodeId = StringUtils.hasText(twin.preferredNodeId()) ? twin.preferredNodeId().trim() : null;
        if (StringUtils.hasText(req.targetNodeId())) {
            String reqNodeId = req.targetNodeId().trim();
            if (!isOwner) {
                throw new BadRequestException("ORCA_TARGET_NODE_FORBIDDEN", "共享数字分身不支持手动指定执行节点");
            }
            if (boundNodeId != null && !boundNodeId.equals(reqNodeId)) {
                throw new BadRequestException("ORCA_TARGET_NODE_MISMATCH", "目标执行节点与数字分身绑定不一致");
            }
        }

        // 双成员与消息可见性硬校验：确认分身属主同样在当前会话中，且所有选中消息与附件均晚于属主入群序号。
        Access ownerAccess = isOwner ? actorAccess : conversations.access(roomId, ownerMemberId);
        if (ownerAccess == null || ownerAccess.topic()) {
            throw new ForbiddenException("ORCA_OWNER_NOT_IN_ROOM", "该机器人所属成员不在当前会话中，无法投递消息");
        }
        List<Long> seqs = validateSeqs(roomId, actorAccess, req.seqs());
        for (Long seq : seqs) {
            if (seq <= ownerAccess.joinedSeq() || seq > ownerAccess.lastSeq()) {
                throw new ForbiddenException(
                        "ORCA_MESSAGE_NOT_VISIBLE_TO_OWNER",
                        "部分所选消息早于该机器人所属成员加入当前会话的时间，无法投递");
            }
        }

        String mode = validateDispatchMode(req.mode());
        String instruction = validateInstruction(req.instruction());
        boolean includeQuotes = req.includeQuotes() == null || req.includeQuotes();
        List<String> selectedAttachments = normalizeSelectedAttachments(req.selectedAttachments());
        if (selectedAttachments != null) {
            for (String key : selectedAttachments) {
                long attSeq = Long.parseLong(key.substring(0, key.indexOf(':')));
                if (attSeq <= actorAccess.joinedSeq() || attSeq > actorAccess.lastSeq()) {
                    throw new NotFoundException("ORCA_MESSAGE_NOT_VISIBLE", "所选附件对应消息不可见");
                }
                if (attSeq <= ownerAccess.joinedSeq() || attSeq > ownerAccess.lastSeq()) {
                    throw new ForbiddenException(
                            "ORCA_MESSAGE_NOT_VISIBLE_TO_OWNER",
                            "部分所选附件早于该机器人所属成员加入当前会话的时间，无法投递");
                }
            }
        }
        validateSelectedAttachmentBytes(roomId, seqs, selectedAttachments);

        String storedClientReqId = isOwner ? clientReqId : sharedClientRequestId(actor, clientReqId);
        LocalDateTime now = LocalDateTime.now();
        reconcileExpired(ownerMemberId, now);
        DispatchRow existing = mapper.findByClientRequestId(ownerMemberId, storedClientReqId);
        if (existing != null && (actor.equals(existing.memberId()) || actor.equals(existing.requesterMemberId()))) {
            return new CreateDispatchResponse(toDispatchDto(existing, actor), List.of());
        }

        String botName = truncate(twin.name(), 120, boundBotId);
        String selectedAttJson = selectedAttachments == null ? null : writeJson(selectedAttachments);
        String id = newId();
        LocalDateTime expiresAt = now.plus(DISPATCH_TTL);

        try {
            mapper.insertGroupDispatch(
                    id,
                    ownerMemberId,
                    storedClientReqId,
                    boundNodeId,
                    boundBotId,
                    botName,
                    mode,
                    roomId,
                    writeJson(seqs),
                    includeQuotes,
                    selectedAttJson,
                    instruction,
                    expiresAt,
                    now,
                    "handoff",
                    null,
                    twin.id(),
                    actor,
                    null,
                    null);
        } catch (DuplicateKeyException dup) {
            DispatchRow raced = mapper.findByClientRequestId(ownerMemberId, storedClientReqId);
            if (raced != null && (actor.equals(raced.memberId()) || actor.equals(raced.requesterMemberId()))) {
                return new CreateDispatchResponse(toDispatchDto(raced, actor), List.of());
            }
            throw dup;
        }
        List<MessageConversionDto> convs = statusSink.onQueued(actor, roomId, seqs, id, botName);
        DispatchRow created = mapper.findByIdAndMember(id, ownerMemberId);
        publishQueued(ownerMemberId, created, seqs);
        return new CreateDispatchResponse(toDispatchDto(created, actor), convs);
    }

    private static String validateDispatchMode(String rawMode) {
        String mode = StringUtils.hasText(rawMode) ? rawMode.trim() : "home";
        if (!"home".equals(mode) && !"new_chat".equals(mode)) {
            throw new BadRequestException("ORCA_MODE_INVALID", "不支持的投递模式");
        }
        return mode;
    }

    private static String validateInstruction(String rawInstruction) {
        String instruction = rawInstruction == null ? null : rawInstruction.trim();
        if (instruction != null && instruction.isEmpty()) instruction = null;
        if (instruction != null) {
            int instructionLen = instruction.codePointCount(0, instruction.length());
            if (instructionLen > MAX_INSTRUCTION_CHARS) {
                throw new BadRequestException(
                        "ORCA_INSTRUCTION_TOO_LONG",
                        "补充指令超出字数上限（最多 " + MAX_INSTRUCTION_CHARS + " 字，当前 " + instructionLen + " 字）",
                        Map.of("max", MAX_INSTRUCTION_CHARS, "current", instructionLen));
            }
        }
        return instruction;
    }

    private static String sharedClientRequestId(String requesterId, String clientReqId) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest((requesterId + "\0" + clientReqId).getBytes(StandardCharsets.UTF_8));
            return "sh_" + HexFormat.of().formatHex(digest).substring(0, 61);
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 不可用", ex);
        }
    }

    @Transactional
    public List<OrcaDispatchDto> listDispatches(String actor, String roomId, int limit) {
        requireActor(actor);
        reconcileExpired(actor, LocalDateTime.now());
        int bounded = Math.max(1, Math.min(limit, 50));
        String room = StringUtils.hasText(roomId) ? roomId.trim() : null;
        return mapper.listByMember(actor, room, bounded).stream()
                .map(row -> toDispatchDto(row, actor))
                .toList();
    }

    @Transactional
    public OrcaDispatchDto getDispatch(String actor, String dispatchId) {
        requireActor(actor);
        reconcileExpired(actor, LocalDateTime.now());
        DispatchRow row = mapper.findByIdAndParticipant(dispatchId, actor);
        if (row == null) throw new NotFoundException("派发记录不存在");
        return toDispatchDto(row, actor);
    }

    @Transactional
    public OrcaDispatchDto cancel(String actor, String dispatchId) {
        requireActor(actor);
        LocalDateTime now = LocalDateTime.now();
        reconcileExpired(actor, now);
        DispatchRow row = mapper.findByIdAndParticipant(dispatchId, actor);
        if (row == null) throw new NotFoundException("派发记录不存在");
        if (GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION.equals(row.dispatchKind()) && groupOrcaTwins != null) {
            groupOrcaTwins.cancelByOwner(actor, row);
            DispatchRow updated = mapper.findByIdAndParticipant(dispatchId, actor);
            return toDispatchDto(updated == null ? row : updated, actor);
        }
        if ("cancelled".equals(row.status())) return toDispatchDto(row, actor);
        if (!"queued".equals(row.status())) {
            throw new ConflictException("执行节点已开始投递或任务已结束，无法撤回");
        }
        if (mapper.cancelQueued(dispatchId, actor, now) != 1) {
            throw new ConflictException("执行节点已开始投递或任务已结束，无法撤回");
        }
        statusSink.onCancelled(dispatchId);
        return toDispatchDto(mapper.findByIdAndParticipant(dispatchId, actor), actor);
    }

    @Transactional
    public ClaimedDispatchDto claim(String actor, ClaimRequest req) {
        requireActor(actor);
        String deviceId = requireDeviceId(req.deviceId());
        LocalDateTime now = LocalDateTime.now();
        reconcileExpired(actor, now);
        if (!req.orcaRunning()) return null;

        Set<String> availableBots = new LinkedHashSet<>();
        if (req.availableBotIds() != null) {
            for (String botId : req.availableBotIds()) {
                if (botId != null && BOT_ID_RE.matcher(botId.trim()).matches()) {
                    availableBots.add(botId.trim());
                }
            }
            if (availableBots.isEmpty()) return null;
        }
        NodeRow claimingNode = mapper.findNode(actor, deviceId);
        String claimingNodeLabel = claimingNode == null ? null : claimingNode.deviceLabel();
        List<DispatchRow> candidates = mapper.findClaimCandidates(
                actor, deviceId, now, req.availableBotIds() == null ? null : availableBots);
        for (DispatchRow candidate : candidates) {
            if (req.availableBotIds() != null && !availableBots.contains(candidate.botId())) continue;
            boolean isGroupMention = GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION.equals(candidate.dispatchKind());
            boolean isAutoEvolve = DISPATCH_KIND_AUTO_EVOLVE.equals(candidate.dispatchKind())
                    || DISPATCH_KIND_AUTO_EVOLVE_STOP.equals(candidate.dispatchKind());
            String leaseToken = newId();
            LocalDateTime leaseUntil = now.plus(isGroupMention ? GroupOrcaTwinService.GROUP_MENTION_LEASE : LEASE_DURATION);
            if (mapper.tryClaim(candidate.id(), actor, deviceId, leaseToken, leaseUntil, now) != 1) {
                continue;
            }
            if (isAutoEvolve) {
                DispatchRow claimed = mapper.findByIdAndMember(candidate.id(), actor);
                return new ClaimedDispatchDto(
                        toDispatchDto(claimed, actor),
                        leaseToken,
                        candidate.instruction(),
                        "WAO 自进化",
                        false,
                        List.of(),
                        List.of(),
                        List.of(),
                        null);
            }
            RoomHeader header = mapper.selectRoomHeader(candidate.roomId(), actor);
            List<Long> seqs = readSeqs(candidate.seqsJson());
            List<MessageRow> messages = header == null || seqs.isEmpty()
                    ? List.of()
                    : mapper.selectActiveMessagesBySeqs(candidate.roomId(), actor, seqs);
            if (header == null || messages.isEmpty()) {
                mapper.completeRunning(candidate.id(), actor, leaseToken, "failed",
                        "MSG_RECALLED", "原消息已撤回或已无法访问", null, now, now);
                if (isGroupMention && groupOrcaTwins != null) {
                    groupOrcaTwins.onFailedViaComplete(candidate, "MSG_RECALLED", "原消息已撤回或已无法访问", now);
                } else {
                    statusSink.onStatusChanged(candidate.id(), "failed", candidate.botName(), "MSG_RECALLED");
                }
                continue;
            }
            List<Long> activeSeqs = messages.stream().map(MessageRow::seq).toList();
            Set<Long> quoteSeqs = new LinkedHashSet<>();
            if (candidate.includeQuotes()) {
                for (MessageRow msg : messages) {
                    if (msg.replySeq() != null && msg.replySeq() > 0 && !activeSeqs.contains(msg.replySeq())) {
                        quoteSeqs.add(msg.replySeq());
                    }
                }
            }
            List<MessageRow> quotedRows = quoteSeqs.isEmpty()
                    ? List.of()
                    : mapper.selectActiveMessagesBySeqs(candidate.roomId(), actor, quoteSeqs);
            Set<Long> attSeqs = new LinkedHashSet<>(activeSeqs);
            if (candidate.includeQuotes()) {
                for (MessageRow quoted : quotedRows) {
                    attSeqs.add(quoted.seq());
                }
            }
            List<AttachmentRow> attachments = attSeqs.isEmpty()
                    ? List.of()
                    : mapper.selectAttachmentsBySeqs(candidate.roomId(), attSeqs);

            if (isGroupMention && groupOrcaTwins != null) {
                groupOrcaTwins.onClaimed(candidate, claimingNodeLabel, now);
            } else {
                statusSink.onStatusChanged(candidate.id(), "running", candidate.botName(), null);
            }
            DispatchRow claimed = mapper.findByIdAndMember(candidate.id(), actor);
            cn.wayuwa.wao.dto.OrcaRelayDtos.GroupMentionContextDto groupMention =
                    (isGroupMention && groupOrcaTwins != null)
                            ? groupOrcaTwins.buildClaimedContext(claimed, activeSeqs)
                            : null;
            return new ClaimedDispatchDto(
                    toDispatchDto(claimed, actor),
                    leaseToken,
                    candidate.instruction(),
                    header.title() == null || header.title().isBlank() ? (header.direct() ? "私聊" : "群聊") : header.title(),
                    header.direct(),
                    messages.stream().map(this::toClaimedMessage).toList(),
                    attachments.stream().map(a -> new ClaimedAttachmentDto(a.seq(), a.idx(), a.fileName(), a.mediaType())).toList(),
                    quotedRows.stream().map(this::toClaimedMessage).toList(),
                    groupMention);
        }
        return null;
    }

    @Transactional
    public OrcaDispatchDto complete(String actor, String dispatchId, CompleteRequest req) {
        requireActor(actor);
        requireDeviceId(req.deviceId());
        String leaseToken = req.leaseToken() == null ? "" : req.leaseToken().trim();
        if (leaseToken.length() != 32) throw new BadRequestException("租约凭证无效");
        LocalDateTime now = LocalDateTime.now();
        DispatchRow existing = mapper.findByIdAndMember(dispatchId, actor);
        if (existing == null) throw new NotFoundException("派发记录不存在");
        String status;
        if (req.succeeded()) {
            String rawNext = req.nextStatus() == null ? "" : req.nextStatus().trim().toLowerCase(Locale.ROOT);
            if (rawNext.isEmpty() || "succeeded".equals(rawNext)) {
                status = "succeeded";
            } else if ("delivered".equals(rawNext)) {
                status = "delivered";
            } else {
                throw new BadRequestException("不支持的投递完成状态");
            }
        } else {
            status = "failed";
        }
        String errorCode = req.succeeded() ? null : ConversionTableOrcaStatusSink.sanitizeErrorCode(req.errorCode());
        if (!req.succeeded() && errorCode == null) errorCode = "FAILED";
        String errorMsg = req.succeeded() ? null : truncate(req.errorMessage(), 240, "执行失败");
        String resultChatId = req.succeeded() ? normalizeChatId(req.resultChatId()) : null;
        LocalDateTime finishedAt = "delivered".equals(status) ? null : now;
        if (mapper.completeRunning(dispatchId, actor, leaseToken, status, errorCode, errorMsg, resultChatId, finishedAt, now) != 1) {
            throw new ConflictException("派发租约已失效或任务已完成");
        }
        if (GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION.equals(existing.dispatchKind())) {
            if (!req.succeeded() && groupOrcaTwins != null) {
                groupOrcaTwins.onFailedViaComplete(existing, errorCode, errorMsg, now);
            }
        } else {
            statusSink.onStatusChanged(dispatchId, status, existing.botName(), errorCode);
        }
        return toDispatchDto(mapper.findByIdAndMember(dispatchId, actor), actor);
    }

    /** 幂等写入 Orca 任务执行回执（queued / delivered / running / needs_you / done / failed），并批量同步关联会话胶囊、SSE 与可选自动回聊汇报。 */
    @Transactional
    public OrcaDispatchDto receipt(String actor, String dispatchId, ReceiptRequest req) {
        requireActor(actor);
        if (!StringUtils.hasText(dispatchId)) throw new NotFoundException("派发记录不存在");
        if (req == null || !StringUtils.hasText(req.status())) {
            throw new BadRequestException("回执状态不能为空");
        }
        String status = req.status().trim().toLowerCase(Locale.ROOT);
        if (!Set.of("queued", "delivered", "running", "needs_you", "done", "failed").contains(status)) {
            throw new BadRequestException("不支持的 Orca 回执状态");
        }
        DispatchRow existing = mapper.findByIdAndMember(dispatchId.trim(), actor);
        if (existing == null) throw new NotFoundException("派发记录不存在");
        if ("cancelled".equals(existing.status())) {
            throw new ConflictException("该派发已取消，无法写入回执");
        }
        LocalDateTime now = LocalDateTime.now();
        LocalDateTime finishedAt = ("done".equals(status) || "failed".equals(status)) ? now : null;
        String errorCode = null;
        if ("failed".equals(status)) {
            errorCode = ConversionTableOrcaStatusSink.sanitizeErrorCode(req.errorCode());
            if (errorCode == null) errorCode = "FAILED";
        }
        if (mapper.updateReceipt(existing.id(), actor, status, errorCode, finishedAt, now) != 1) {
            throw new ConflictException("该派发已取消，无法写入回执");
        }
        String doneAt = "done".equals(status)
                ? DateTimeFormatter.ISO_OFFSET_DATE_TIME.format(OffsetDateTime.now().truncatedTo(ChronoUnit.SECONDS))
                : null;
        if (!GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION.equals(existing.dispatchKind())) {
            boolean autoNotify = Boolean.TRUE.equals(req.autoNotify());
            String source = StringUtils.hasText(req.source()) ? req.source().trim() : "relay";
            statusSink.onReceipt(
                    existing.id(),
                    status,
                    existing.botName(),
                    req.summary(),
                    errorCode,
                    doneAt,
                    autoNotify,
                    req.prUrl(),
                    req.botItem(),
                    source);
        }
        return toDispatchDto(mapper.findByIdAndMember(existing.id(), actor), actor);
    }

    /**
     * 校验派发作用域附件下载权限：必须属于当前成员、处于未过期 running 租约、leaseToken 恒定时间匹配，
     * 且请求的 (seq, idx) 严格落在该次派发关联的消息/引用及已选附件清单内。
     *
     * @return 校验通过后返回该派发对应的会话 roomId
     */
    @Transactional
    public String authorizeDispatchAttachment(
            String actor, String dispatchId, String leaseToken, long seq, int idx) {
        requireActor(actor);
        if (!StringUtils.hasText(dispatchId)) {
            throw new NotFoundException("派发记录不存在");
        }
        String trimmedLease = leaseToken == null ? "" : leaseToken.trim();
        if (trimmedLease.length() != 32) {
            throw new ForbiddenException("派发租约凭证无效");
        }
        if (seq <= 0 || idx < 0) {
            throw new BadRequestException("附件参数无效");
        }
        LocalDateTime now = LocalDateTime.now();
        reconcileExpired(actor, now);
        DispatchRow row = mapper.findByIdAndMember(dispatchId.trim(), actor);
        if (row == null) {
            throw new NotFoundException("派发记录不存在");
        }
        if (!"running".equals(row.status())
                || row.leaseToken() == null
                || row.leaseUntil() == null
                || !row.leaseUntil().isAfter(now)
                || !MessageDigest.isEqual(
                        row.leaseToken().getBytes(StandardCharsets.UTF_8),
                        trimmedLease.getBytes(StandardCharsets.UTF_8))) {
            throw new ForbiddenException("派发租约无效或已过期");
        }
        RoomHeader header = mapper.selectRoomHeader(row.roomId(), actor);
        if (header == null) {
            throw new NotFoundException("会话不存在或已无法访问");
        }
        List<Long> dispatchSeqs = readSeqs(row.seqsJson());
        List<MessageRow> messages = dispatchSeqs.isEmpty()
                ? List.of()
                : mapper.selectActiveMessagesBySeqs(row.roomId(), actor, dispatchSeqs);
        if (messages.isEmpty()) {
            throw new NotFoundException("派发关联消息已撤回或不存在");
        }
        Set<Long> allowedSeqs = new LinkedHashSet<>();
        for (MessageRow msg : messages) {
            allowedSeqs.add(msg.seq());
        }
        if (row.includeQuotes()) {
            Set<Long> quoteSeqs = new LinkedHashSet<>();
            for (MessageRow msg : messages) {
                if (msg.replySeq() != null && msg.replySeq() > 0 && !allowedSeqs.contains(msg.replySeq())) {
                    quoteSeqs.add(msg.replySeq());
                }
            }
            if (!quoteSeqs.isEmpty()) {
                for (MessageRow quoted : mapper.selectActiveMessagesBySeqs(row.roomId(), actor, quoteSeqs)) {
                    allowedSeqs.add(quoted.seq());
                }
            }
        }
        if (!allowedSeqs.contains(seq)) {
            throw new NotFoundException("附件不在本次派发范围内");
        }
        if (row.selectedAttachmentsJson() != null) {
            List<String> selected = readJson(row.selectedAttachmentsJson(), STRINGS_TYPE, List.of());
            if (!selected.contains(seq + ":" + idx)) {
                throw new NotFoundException("附件未包含在本次派发清单中");
            }
        }
        return row.roomId();
    }

    private void reconcileExpired(String actor, LocalDateTime now) {
        if (groupOrcaTwins != null) {
            try {
                groupOrcaTwins.reconcileExpiredGroupMentions(now);
            } catch (RuntimeException ex) {
                log.warn("Reconciling expired group mentions failed during relay operation for {}: {}",
                        actor, ex.getMessage(), ex);
            }
        }
        for (DispatchRow row : mapper.findExpiredQueued(actor, now)) {
            if (row == null || GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION.equals(row.dispatchKind())) continue;
            try {
                if (mapper.markExpiredQueued(row.id(), row.memberId(), now) == 1 && !"topic_turn".equals(row.dispatchKind())) {
                    statusSink.onStatusChanged(row.id(), "expired", row.botName(), "EXPIRED");
                }
            } catch (RuntimeException ex) {
                log.warn("Failed to reconcile expired queued dispatch {} for {}: {}",
                        row.id(), actor, ex.getMessage(), ex);
            }
        }
        for (DispatchRow row : mapper.findExpiredLeases(actor, now)) {
            if (row == null || GroupOrcaTwinService.DISPATCH_KIND_GROUP_MENTION.equals(row.dispatchKind())) continue;
            try {
                if (mapper.markLeaseExpired(row.id(), row.memberId(), now) == 1 && !"topic_turn".equals(row.dispatchKind())) {
                    statusSink.onStatusChanged(row.id(), "failed", row.botName(), "LEASE_EXPIRED");
                }
            } catch (RuntimeException ex) {
                log.warn("Failed to reconcile expired lease dispatch {} for {}: {}",
                        row.id(), actor, ex.getMessage(), ex);
            }
        }
    }

    private List<Long> validateSeqs(String roomId, Access access, List<Long> rawSeqs) {
        if (rawSeqs == null || rawSeqs.isEmpty()) {
            throw new BadRequestException("ORCA_MESSAGES_EMPTY", "请选择至少一条消息");
        }
        List<Long> unique = rawSeqs.stream().filter(s -> s != null && s > 0).distinct().sorted().toList();
        if (unique.isEmpty()) {
            throw new BadRequestException("ORCA_MESSAGES_EMPTY", "请选择至少一条消息");
        }
        if (unique.size() > MAX_SEQS) {
            throw new BadRequestException(
                    "ORCA_MESSAGES_LIMIT_EXCEEDED",
                    "消息条数超限（最多 " + MAX_SEQS + " 条，当前 " + unique.size() + " 条），请减少勾选后重试",
                    Map.of("max", MAX_SEQS, "current", unique.size()));
        }
        for (Long seq : unique) {
            if (seq <= access.joinedSeq() || seq > access.lastSeq()) {
                throw new NotFoundException("ORCA_MESSAGE_NOT_VISIBLE", "所选消息不可见，可能早于入群时间或不存在");
            }
        }
        if (conversionMapper.countActiveMessages(roomId, unique) != unique.size()) {
            throw new NotFoundException("ORCA_MESSAGE_RECALLED", "部分所选消息已撤回或不存在，请刷新会话后重试");
        }
        return unique;
    }

    private String encodeSanitizedBots(List<OrcaNodeBotDto> rawBots) {
        List<OrcaNodeBotDto> safe = new ArrayList<>();
        if (rawBots != null) {
            for (OrcaNodeBotDto bot : rawBots) {
                if (bot == null || safe.size() >= MAX_BOTS) continue;
                String id = bot.id() == null ? "" : bot.id().trim();
                String name = truncate(bot.name(), 80, "");
                if (!BOT_ID_RE.matcher(id).matches() || "access-request".equals(id) || name.isEmpty()) continue;
                safe.add(new OrcaNodeBotDto(id, name, truncate(bot.agent(), 40, ""),
                        bot.paused(), truncate(bot.specialty(), 120, ""), bot.hasHomeChat()));
            }
        }
        return writeJson(safe);
    }

    private List<String> normalizeSelectedAttachments(List<String> raw) {
        if (raw == null) return null;
        if (raw.size() > MAX_RAW_ATTACHMENTS_SCAN) {
            throw new BadRequestException(
                    "ORCA_ATTACHMENTS_LIMIT_EXCEEDED",
                    "附件数量超限（最多 " + MAX_ATTACHMENTS + " 个，当前 " + raw.size() + " 个），请减少勾选后重试",
                    Map.of("max", MAX_ATTACHMENTS, "current", raw.size()));
        }
        List<String> safe = new ArrayList<>();
        Set<String> seen = new LinkedHashSet<>();
        for (String item : raw) {
            if (item == null) continue;
            String trimmed = item.trim();
            if (!ATT_KEY_RE.matcher(trimmed).matches()) {
                throw new BadRequestException("ORCA_ATTACHMENT_FORMAT_INVALID", "附件选择格式无效");
            }
            if (seen.add(trimmed)) safe.add(trimmed);
        }
        if (safe.size() > MAX_ATTACHMENTS) {
            throw new BadRequestException(
                    "ORCA_ATTACHMENTS_LIMIT_EXCEEDED",
                    "附件数量超限（最多 " + MAX_ATTACHMENTS + " 个，当前 " + safe.size() + " 个），请减少勾选后重试",
                    Map.of("max", MAX_ATTACHMENTS, "current", safe.size()));
        }
        return safe;
    }

    private void validateSelectedAttachmentBytes(String roomId, List<Long> seqs, List<String> selectedAttachments) {
        Set<Long> querySeqs = new LinkedHashSet<>();
        Set<String> selectedKeys = null;
        if (selectedAttachments != null) {
            if (selectedAttachments.isEmpty()) return;
            selectedKeys = new LinkedHashSet<>(selectedAttachments);
            for (String key : selectedAttachments) {
                int colon = key.indexOf(':');
                if (colon > 0) {
                    try {
                        long seq = Long.parseLong(key.substring(0, colon));
                        if (seq > 0) querySeqs.add(seq);
                    } catch (NumberFormatException ignored) {
                        // already validated by ATT_KEY_RE
                    }
                }
            }
        } else {
            querySeqs.addAll(seqs);
        }
        if (querySeqs.isEmpty()) return;
        List<AttachmentSizeRow> rows = mapper.selectAttachmentSizesBySeqs(roomId, querySeqs);
        Map<String, Long> sizeByKey = new LinkedHashMap<>();
        for (AttachmentSizeRow row : rows) {
            String key = row.seq() + ":" + row.idx();
            long bytes = Math.max(0L, row.byteSize());
            sizeByKey.merge(key, bytes, Math::max);
        }
        long totalBytes = 0L;
        if (selectedKeys != null) {
            for (String key : selectedKeys) {
                totalBytes += sizeByKey.getOrDefault(key, 0L);
            }
        } else {
            for (long bytes : sizeByKey.values()) {
                totalBytes += bytes;
            }
        }
        checkTotalAttachmentBytes(totalBytes, MAX_TOTAL_ATTACHMENT_BYTES);
    }

    static void checkTotalAttachmentBytes(long totalBytes, long maxTotalBytes) {
        if (totalBytes > maxTotalBytes) {
            long maxMb = Math.max(1L, maxTotalBytes / (1024L * 1024L));
            long currentMb = Math.max(1L, (totalBytes + (1024L * 1024L) - 1L) / (1024L * 1024L));
            throw new BadRequestException(
                    "ORCA_ATTACHMENTS_SIZE_EXCEEDED",
                    "单次附带附件总大小超限（最多 " + maxMb + " MB，当前约 " + currentMb + " MB），请减少勾选后重试",
                    Map.of("maxBytes", maxTotalBytes, "currentBytes", totalBytes, "maxMb", maxMb, "currentMb", currentMb));
        }
    }

    private static String sanitizeSnapshotJson(String raw) {
        if (!StringUtils.hasText(raw)) return null;
        if (raw.length() > MAX_SNAPSHOT_BYTES) throw new BadRequestException("快照体积超过上限");
        if (FORBIDDEN_SECRET_RE.matcher(raw).find()) {
            throw new BadRequestException("快照不得包含本机路径或密钥信息");
        }
        return raw;
    }

    private static String normalizeSnapshotHash(String raw) {
        if (!StringUtils.hasText(raw)) return null;
        String trimmed = raw.trim();
        return HASH_RE.matcher(trimmed).matches() ? trimmed.toLowerCase() : null;
    }

    private OrcaNodeDto toNodeDto(NodeRow row, LocalDateTime now) {
        Duration elapsed = Duration.between(row.lastSeenAt(), now);
        String onlineState;
        if (!row.orcaRunning() || elapsed.compareTo(STALE_THRESHOLD) >= 0) {
            onlineState = "offline";
        } else if (elapsed.compareTo(ONLINE_THRESHOLD) < 0) {
            onlineState = "online";
        } else {
            onlineState = "sleeping_or_stale";
        }
        List<OrcaNodeBotDto> bots = readJson(row.botsJson(), BOTS_TYPE, List.of());
        return new OrcaNodeDto(row.deviceId(), row.deviceLabel(), row.platform(), row.appVersion(),
                row.orcaInstalled(), row.orcaRunning(), onlineState, row.lastSeenAt(), bots);
    }

    private OrcaDispatchDto toDispatchDto(DispatchRow row, String viewer) {
        List<Long> seqs = readSeqs(row.seqsJson());
        List<String> selected = row.selectedAttachmentsJson() == null
                ? null
                : readJson(row.selectedAttachmentsJson(), STRINGS_TYPE, List.of());
        String dispatchKind = StringUtils.hasText(row.dispatchKind()) ? row.dispatchKind() : "handoff";
        boolean isOwner = viewer == null || viewer.equals(row.memberId());
        String targetNodeId = isOwner ? row.targetNodeId() : null;
        String claimedNodeId = isOwner ? row.claimedNodeId() : null;
        String targetChatId = isOwner ? row.targetChatId() : null;
        String resultChatId = isOwner ? row.resultChatId() : null;
        String errorMessage = isOwner ? row.errorMessage() : sanitizeNonOwnerErrorMessage(row.errorMessage());
        return new OrcaDispatchDto(row.id(), targetNodeId, claimedNodeId,
                row.botId(), row.botName(), row.mode(), row.roomId(), seqs, row.includeQuotes(),
                selected, row.status(), row.errorCode(), errorMessage,
                row.createdAt(), row.updatedAt(), row.expiresAt(), row.finishedAt(),
                dispatchKind, targetChatId, resultChatId, row.groupBotId(), row.statusMessageSeq());
    }

    private static String sanitizeNonOwnerErrorMessage(String raw) {
        if (!StringUtils.hasText(raw)) return null;
        String sanitized = OrcaTwinContentSanitizer.sanitize(raw).text();
        if (sanitized.isEmpty() || FORBIDDEN_SECRET_RE.matcher(sanitized).find()) {
            return "执行失败";
        }
        return truncate(sanitized, 240, "执行失败");
    }

    private void publishQueued(String memberId, DispatchRow row, List<Long> seqs) {
        if (events == null || row == null) return;
        events.publishEvent(new OrcaDispatchQueuedEvent(
                memberId,
                row.id(),
                row.targetNodeId(),
                StringUtils.hasText(row.dispatchKind()) ? row.dispatchKind() : "handoff",
                row.botId(),
                row.botName(),
                row.roomId(),
                seqs == null ? List.of() : List.copyOf(seqs),
                System.currentTimeMillis()));
    }

    public static String normalizeChatId(String raw) {
        if (!StringUtils.hasText(raw)) return null;
        String trimmed = raw.trim();
        if (trimmed.startsWith("chat:")) trimmed = trimmed.substring(5);
        if (trimmed.startsWith("orca_session_id:")) trimmed = trimmed.substring("orca_session_id:".length());
        if (!CHAT_ID_RE.matcher(trimmed).matches() || "access-request".equals(trimmed)) return null;
        return trimmed;
    }

    private ClaimedMessageDto toClaimedMessage(MessageRow m) {
        return new ClaimedMessageDto(m.seq(), m.senderId(), m.author(), m.body(), m.richBody(),
                m.replySeq(), m.quote(), m.quoteAuthor(), m.quoteFileName(), m.quoteMediaType(),
                m.quoteFileIdx(), m.fileName(), m.mediaType(), m.createdAt());
    }

    private List<Long> readSeqs(String raw) {
        return readJson(raw, SEQS_TYPE, List.of());
    }

    private <T> T readJson(String raw, TypeReference<T> type, T fallback) {
        if (!StringUtils.hasText(raw)) return fallback;
        try {
            T parsed = json.readValue(raw, type);
            return parsed == null ? fallback : parsed;
        } catch (Exception ignored) {
            return fallback;
        }
    }

    private String writeJson(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (Exception ex) {
            throw new IllegalStateException("序列化 Orca 队列数据失败", ex);
        }
    }

    private static void requireActor(String actor) {
        if (!StringUtils.hasText(actor)) throw new ForbiddenException("请先登录");
    }

    private static String requireDeviceId(String raw) {
        String id = raw == null ? "" : raw.trim();
        if (!DEVICE_ID_RE.matcher(id).matches()) throw new BadRequestException("设备标识无效");
        return id;
    }

    private static String truncate(String raw, int maxChars, String fallback) {
        if (raw == null) return fallback;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return fallback;
        int count = trimmed.codePointCount(0, trimmed.length());
        return count <= maxChars ? trimmed : trimmed.substring(0, trimmed.offsetByCodePoints(0, maxChars));
    }

    private static String newId() {
        return UUID.randomUUID().toString().replace("-", "");
    }
}
