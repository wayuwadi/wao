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
import cn.wayuwa.wao.dto.OrcaRelayDtos.ClaimedTopicContextDto;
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
import cn.wayuwa.wao.mapper.ConversationConversionMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.mapper.ConversationTopicMapper;
import cn.wayuwa.wao.mapper.ConversationTopicMapper.TopicMetaRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.AttachmentRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.DispatchRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.MessageRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.NodeRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.RoomHeader;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Duration;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/** 属主个人 Orca 执行节点与远程派发接力队列服务。严格按 member_id 隔离。 */
@Service
public class MemberOrcaRelayService {
    private static final int MAX_BOTS = 50;
    private static final int MAX_SEQS = 60;
    private static final int MAX_ATTACHMENTS = 60;
    private static final int MAX_INSTRUCTION_CHARS = 2000;
    private static final int MAX_SNAPSHOT_BYTES = 256 * 1024;
    private static final Duration ONLINE_THRESHOLD = Duration.ofSeconds(90);
    private static final Duration STALE_THRESHOLD = Duration.ofMinutes(5);
    private static final Duration DISPATCH_TTL = Duration.ofHours(12);
    private static final Duration LEASE_DURATION = Duration.ofSeconds(90);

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
    private ConversationTopicMapper topicMapper;
    @Autowired(required = false)
    private ApplicationEventPublisher events;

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

    @Transactional(readOnly = true)
    public boolean hasOnlineNodeForBot(String memberId, String botId) {
        if (!StringUtils.hasText(memberId)) return false;
        LocalDateTime now = LocalDateTime.now();
        for (NodeRow row : mapper.findNodesByMember(memberId)) {
            OrcaNodeDto dto = toNodeDto(row, now);
            if (!"online".equals(dto.onlineState())) continue;
            if (!StringUtils.hasText(botId)) return true;
            boolean hasBot = dto.bots().stream().anyMatch(b -> botId.equals(b.id()) && !b.paused());
            if (hasBot) return true;
        }
        return false;
    }

    @Transactional
    public OrcaDispatchDto enqueueTopicTurn(
            String ownerMemberId,
            String clientRequestId,
            String targetNodeId,
            String botId,
            String botName,
            String topicRoomId,
            List<Long> seqs,
            String targetChatId,
            String instruction) {
        requireActor(ownerMemberId);
        String reqId = clientRequestId == null ? "" : clientRequestId.trim();
        if (!CLIENT_REQ_RE.matcher(reqId).matches()) {
            throw new BadRequestException("派发幂等标识无效");
        }
        LocalDateTime now = LocalDateTime.now();
        reconcileExpired(ownerMemberId, now);
        DispatchRow existing = mapper.findByClientRequestId(ownerMemberId, reqId);
        if (existing != null) return toDispatchDto(existing);

        if (seqs == null || seqs.isEmpty()) {
            throw new BadRequestException("没有需要同步到 Orca 的话题消息");
        }
        List<Long> uniqueSeqs = seqs.stream().filter(s -> s != null && s > 0).distinct().sorted().toList();
        if (uniqueSeqs.isEmpty()) throw new BadRequestException("没有需要同步到 Orca 的话题消息");
        if (uniqueSeqs.size() > MAX_SEQS) {
            uniqueSeqs = uniqueSeqs.subList(uniqueSeqs.size() - MAX_SEQS, uniqueSeqs.size());
        }
        String cleanBotId = botId == null ? "" : botId.trim();
        if (!BOT_ID_RE.matcher(cleanBotId).matches() || "access-request".equals(cleanBotId)) {
            throw new BadRequestException("目标 Orca Bot 标识无效");
        }
        String cleanBotName = truncate(botName, 120, "");
        if (cleanBotName.isEmpty()) throw new BadRequestException("请选择目标 Orca Bot");
        String cleanNodeId = StringUtils.hasText(targetNodeId) ? targetNodeId.trim() : null;
        if (cleanNodeId != null && (!DEVICE_ID_RE.matcher(cleanNodeId).matches()
                || mapper.findNode(ownerMemberId, cleanNodeId) == null)) {
            cleanNodeId = null;
        }
        String cleanChatId = normalizeChatId(targetChatId);
        String cleanInstruction = instruction == null ? null : instruction.trim();
        if (cleanInstruction != null && cleanInstruction.isEmpty()) cleanInstruction = null;
        if (cleanInstruction != null && cleanInstruction.codePointCount(0, cleanInstruction.length()) > MAX_INSTRUCTION_CHARS) {
            cleanInstruction = truncate(cleanInstruction, MAX_INSTRUCTION_CHARS, null);
        }

        String id = newId();
        LocalDateTime expiresAt = now.plus(DISPATCH_TTL);
        try {
            mapper.insertDispatch(id, ownerMemberId, reqId, cleanNodeId, cleanBotId, cleanBotName, "new_chat",
                    topicRoomId, writeJson(uniqueSeqs), true, null, cleanInstruction, expiresAt, now,
                    "topic_turn", cleanChatId);
        } catch (DuplicateKeyException dup) {
            DispatchRow raced = mapper.findByClientRequestId(ownerMemberId, reqId);
            if (raced != null) return toDispatchDto(raced);
            throw dup;
        }
        DispatchRow created = mapper.findByIdAndMember(id, ownerMemberId);
        publishQueued(ownerMemberId, created, uniqueSeqs);
        return toDispatchDto(created);
    }

    @Transactional
    public CreateDispatchResponse createDispatch(String actor, CreateDispatchRequest req) {
        requireActor(actor);
        String clientReqId = req.clientRequestId() == null ? "" : req.clientRequestId().trim();
        if (!CLIENT_REQ_RE.matcher(clientReqId).matches()) {
            throw new BadRequestException("派发幂等标识无效");
        }
        LocalDateTime now = LocalDateTime.now();
        reconcileExpired(actor, now);
        DispatchRow existing = mapper.findByClientRequestId(actor, clientReqId);
        if (existing != null) {
            return new CreateDispatchResponse(toDispatchDto(existing), List.of());
        }

        String roomId = req.roomId() == null ? "" : req.roomId().trim();
        Access access = conversations.access(roomId, actor);
        if (access == null) throw new NotFoundException("会话不存在或已退出");

        List<Long> seqs = validateSeqs(roomId, access, req.seqs());
        String botId = req.botId() == null ? "" : req.botId().trim();
        if (!BOT_ID_RE.matcher(botId).matches() || "access-request".equals(botId)) {
            throw new BadRequestException("目标 Orca Bot 标识无效");
        }
        String botName = truncate(req.botName(), 120, "");
        if (botName.isEmpty()) throw new BadRequestException("请选择目标 Orca Bot");
        String mode = StringUtils.hasText(req.mode()) ? req.mode().trim() : "home";
        if (!"home".equals(mode) && !"new_chat".equals(mode)) {
            throw new BadRequestException("不支持的投递模式");
        }
        String targetNodeId = StringUtils.hasText(req.targetNodeId()) ? req.targetNodeId().trim() : null;
        if (targetNodeId != null) {
            if (!DEVICE_ID_RE.matcher(targetNodeId).matches()) {
                throw new NotFoundException("目标设备不存在");
            }
            if (mapper.findNode(actor, targetNodeId) == null) {
                throw new NotFoundException("目标设备不存在");
            }
        }
        String instruction = req.instruction() == null ? null : req.instruction().trim();
        if (instruction != null && instruction.isEmpty()) instruction = null;
        if (instruction != null && instruction.codePointCount(0, instruction.length()) > MAX_INSTRUCTION_CHARS) {
            throw new BadRequestException("补充指令最多 " + MAX_INSTRUCTION_CHARS + " 字");
        }
        boolean includeQuotes = req.includeQuotes() == null || req.includeQuotes();
        String selectedAttJson = encodeSelectedAttachments(req.selectedAttachments());
        String id = newId();
        LocalDateTime expiresAt = now.plus(DISPATCH_TTL);

        try {
            mapper.insertDispatch(id, actor, clientReqId, targetNodeId, botId, botName, mode,
                    roomId, writeJson(seqs), includeQuotes, selectedAttJson, instruction, expiresAt, now,
                    "handoff", null);
        } catch (DuplicateKeyException dup) {
            DispatchRow raced = mapper.findByClientRequestId(actor, clientReqId);
            if (raced != null) return new CreateDispatchResponse(toDispatchDto(raced), List.of());
            throw dup;
        }
        List<MessageConversionDto> convs = statusSink.onQueued(actor, roomId, seqs, id, botName);
        DispatchRow created = mapper.findByIdAndMember(id, actor);
        publishQueued(actor, created, seqs);
        return new CreateDispatchResponse(toDispatchDto(created), convs);
    }

    @Transactional
    public List<OrcaDispatchDto> listDispatches(String actor, String roomId, int limit) {
        requireActor(actor);
        reconcileExpired(actor, LocalDateTime.now());
        int bounded = Math.max(1, Math.min(limit, 50));
        String room = StringUtils.hasText(roomId) ? roomId.trim() : null;
        return mapper.listByMember(actor, room, bounded).stream()
                .map(this::toDispatchDto)
                .toList();
    }

    @Transactional
    public OrcaDispatchDto cancel(String actor, String dispatchId) {
        requireActor(actor);
        LocalDateTime now = LocalDateTime.now();
        reconcileExpired(actor, now);
        DispatchRow row = mapper.findByIdAndMember(dispatchId, actor);
        if (row == null) throw new NotFoundException("派发记录不存在");
        if ("cancelled".equals(row.status())) return toDispatchDto(row);
        if (!"queued".equals(row.status())) {
            throw new ConflictException("执行节点已开始投递或任务已结束，无法撤回");
        }
        if (mapper.cancelQueued(dispatchId, actor, now) != 1) {
            throw new ConflictException("执行节点已开始投递或任务已结束，无法撤回");
        }
        if (!"topic_turn".equals(row.dispatchKind())) {
            statusSink.onCancelled(dispatchId);
        }
        return toDispatchDto(mapper.findByIdAndMember(dispatchId, actor));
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
        List<DispatchRow> candidates = mapper.findClaimCandidates(
                actor, deviceId, now, req.availableBotIds() == null ? null : availableBots);
        for (DispatchRow candidate : candidates) {
            if (req.availableBotIds() != null && !availableBots.contains(candidate.botId())) continue;
            String leaseToken = newId();
            LocalDateTime leaseUntil = now.plus(LEASE_DURATION);
            if (mapper.tryClaim(candidate.id(), actor, deviceId, leaseToken, leaseUntil, now) != 1) {
                continue;
            }
            RoomHeader header = mapper.selectRoomHeader(candidate.roomId(), actor);
            List<Long> seqs = readSeqs(candidate.seqsJson());
            List<MessageRow> messages = header == null || seqs.isEmpty()
                    ? List.of()
                    : mapper.selectActiveMessagesBySeqs(candidate.roomId(), actor, seqs);
            if (header == null || messages.isEmpty()) {
                mapper.completeRunning(candidate.id(), actor, leaseToken, "failed",
                        "MSG_RECALLED", "原消息已撤回或已无法访问", null, now);
                if (!"topic_turn".equals(candidate.dispatchKind())) {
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
            if (candidate.includeQuotes()) attSeqs.addAll(quoteSeqs);
            List<AttachmentRow> attachments = attSeqs.isEmpty()
                    ? List.of()
                    : mapper.selectAttachmentsBySeqs(candidate.roomId(), attSeqs);

            if (!"topic_turn".equals(candidate.dispatchKind())) {
                statusSink.onStatusChanged(candidate.id(), "running", candidate.botName(), null);
            }
            DispatchRow claimed = mapper.findByIdAndMember(candidate.id(), actor);
            ClaimedTopicContextDto topicCtx = null;
            if ("topic_turn".equals(claimed.dispatchKind()) && topicMapper != null) {
                TopicMetaRow meta = topicMapper.findByRoomId(claimed.roomId());
                if (meta != null) {
                    topicCtx = new ClaimedTopicContextDto(
                            meta.roomId(),
                            header.title() == null || header.title().isBlank() ? "话题" : header.title(),
                            meta.parentRoomId(),
                            meta.parentRoomTitle(),
                            meta.status(),
                            meta.orcaTriggerPolicy(),
                            meta.orcaChatId() != null ? meta.orcaChatId() : claimed.targetChatId());
                }
            }
            return new ClaimedDispatchDto(
                    toDispatchDto(claimed),
                    leaseToken,
                    candidate.instruction(),
                    header.title() == null || header.title().isBlank() ? (header.direct() ? "私聊" : "群聊") : header.title(),
                    header.direct(),
                    messages.stream().map(this::toClaimedMessage).toList(),
                    attachments.stream().map(a -> new ClaimedAttachmentDto(a.seq(), a.idx(), a.fileName(), a.mediaType())).toList(),
                    quotedRows.stream().map(this::toClaimedMessage).toList(),
                    topicCtx);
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
        String status = req.succeeded() ? "succeeded" : "failed";
        String errorCode = req.succeeded() ? null : ConversionTableOrcaStatusSink.sanitizeErrorCode(req.errorCode());
        if (!req.succeeded() && errorCode == null) errorCode = "FAILED";
        String errorMsg = req.succeeded() ? null : truncate(req.errorMessage(), 240, "执行失败");
        String resultChatId = req.succeeded() ? normalizeChatId(req.resultChatId()) : null;
        if (mapper.completeRunning(dispatchId, actor, leaseToken, status, errorCode, errorMsg, resultChatId, now) != 1) {
            throw new ConflictException("派发租约已失效或任务已完成");
        }
        if ("topic_turn".equals(existing.dispatchKind())) {
            if (req.succeeded() && resultChatId != null && topicMapper != null) {
                topicMapper.bindOrcaChat(existing.roomId(), actor, resultChatId, req.deviceId().trim(), now);
                if (events != null) {
                    List<String> recipients = topicMapper.participantIds(existing.roomId());
                    events.publishEvent(new ConversationTopicChangedEvent(
                            existing.roomId(), null, recipients, "chat_bound", System.currentTimeMillis()));
                }
            }
        } else {
            statusSink.onStatusChanged(dispatchId, status, existing.botName(), errorCode);
        }
        return toDispatchDto(mapper.findByIdAndMember(dispatchId, actor));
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
        for (DispatchRow row : mapper.findExpiredQueued(actor, now)) {
            if (mapper.markExpiredQueued(row.id(), actor, now) == 1 && !"topic_turn".equals(row.dispatchKind())) {
                statusSink.onStatusChanged(row.id(), "expired", row.botName(), "EXPIRED");
            }
        }
        for (DispatchRow row : mapper.findExpiredLeases(actor, now)) {
            if (mapper.markLeaseExpired(row.id(), actor, now) == 1 && !"topic_turn".equals(row.dispatchKind())) {
                statusSink.onStatusChanged(row.id(), "failed", row.botName(), "LEASE_EXPIRED");
            }
        }
    }

    private List<Long> validateSeqs(String roomId, Access access, List<Long> rawSeqs) {
        if (rawSeqs == null || rawSeqs.isEmpty()) throw new BadRequestException("请选择至少一条消息");
        List<Long> unique = rawSeqs.stream().filter(s -> s != null && s > 0).distinct().sorted().toList();
        if (unique.isEmpty()) throw new BadRequestException("请选择至少一条消息");
        if (unique.size() > MAX_SEQS) throw new BadRequestException("单次最多打包 " + MAX_SEQS + " 条消息");
        for (Long seq : unique) {
            if (seq <= access.joinedSeq() || seq > access.lastSeq()) throw new NotFoundException("消息不可见");
            if (!conversionMapper.isMessageActive(roomId, seq)) throw new NotFoundException("消息已撤回或不存在");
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

    private String encodeSelectedAttachments(List<String> raw) {
        if (raw == null) return null;
        List<String> safe = new ArrayList<>();
        for (String item : raw) {
            if (item == null) continue;
            String trimmed = item.trim();
            if (!ATT_KEY_RE.matcher(trimmed).matches()) throw new BadRequestException("附件选择格式无效");
            if (!safe.contains(trimmed)) safe.add(trimmed);
            if (safe.size() > MAX_ATTACHMENTS) throw new BadRequestException("单次最多附带 " + MAX_ATTACHMENTS + " 个附件");
        }
        return writeJson(safe);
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

    private OrcaDispatchDto toDispatchDto(DispatchRow row) {
        List<Long> seqs = readSeqs(row.seqsJson());
        List<String> selected = row.selectedAttachmentsJson() == null
                ? null
                : readJson(row.selectedAttachmentsJson(), STRINGS_TYPE, List.of());
        String dispatchKind = StringUtils.hasText(row.dispatchKind()) ? row.dispatchKind() : "handoff";
        return new OrcaDispatchDto(row.id(), row.targetNodeId(), row.claimedNodeId(),
                row.botId(), row.botName(), row.mode(), row.roomId(), seqs, row.includeQuotes(),
                selected, row.status(), row.errorCode(), row.errorMessage(),
                row.createdAt(), row.updatedAt(), row.expiresAt(), row.finishedAt(),
                dispatchKind, row.targetChatId(), row.resultChatId());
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
