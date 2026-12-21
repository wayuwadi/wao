package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ForbiddenException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.ConversationTopicDtos.CreateTopicRequest;
import cn.wayuwa.wao.dto.ConversationTopicDtos.SyncTopicOrcaRequest;
import cn.wayuwa.wao.dto.ConversationTopicDtos.TopicDetailDto;
import cn.wayuwa.wao.dto.ConversationTopicDtos.TopicListItemDto;
import cn.wayuwa.wao.dto.ConversationTopicDtos.TopicMetaDto;
import cn.wayuwa.wao.dto.ConversationTopicDtos.UpdateTopicRequest;
import cn.wayuwa.wao.dto.MessageConversionDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaBotDirectoryItemDto;
import cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaDispatchDto;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.mapper.ConversationTopicMapper;
import cn.wayuwa.wao.mapper.ConversationTopicMapper.SourceAttachmentBinary;
import cn.wayuwa.wao.mapper.ConversationTopicMapper.TopicListRow;
import cn.wayuwa.wao.mapper.ConversationTopicMapper.TopicMetaRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.MessageRow;
import cn.wayuwa.wao.mapper.MemberOrcaRelayMapper.RoomHeader;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Lazy;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

/** 聊天话题（Topic）引擎：话题创建、原消息回链、人类发言增量唤醒 Orca、连接器安全回帖与状态流转。 */
@Service
@Transactional(isolation = Isolation.READ_COMMITTED)
public class ConversationTopicService implements ConversationService.ConversationTopicMessageHook {
    public static final Set<String> VALID_STATUSES = Set.of("open", "needs_user", "resolved");
    public static final Set<String> VALID_VISIBILITIES = Set.of("private", "shared");
    public static final Set<String> VALID_TRIGGER_POLICIES = Set.of("owner_only", "mention_only", "all_participants");

    private static final int MAX_SOURCE_SEQS = 60;
    private static final int MAX_COPIED_ATTACHMENTS = 20;
    private static final long MAX_COPIED_BYTES = 60L * 1024 * 1024;
    private static final int MAX_BOT_REPLIES_PER_MINUTE = 20;
    private static final int MAX_CONSECUTIVE_BOT_REPLIES = 5;
    private static final Pattern NONCE_RE = Pattern.compile("^[A-Za-z0-9_-]{8,64}$");
    private static final Pattern BOT_ID_RE = Pattern.compile("^[A-Za-z0-9_-]{1,128}$");
    private static final Pattern ATT_KEY_RE = Pattern.compile("^\\d+:\\d+$");
    private static final ObjectMapper STATIC_JSON = new ObjectMapper();
    private static final TypeReference<List<Long>> LONGS_TYPE = new TypeReference<>() {};

    private final ConversationMapper conversations;
    private final ConversationTopicMapper topics;
    private final MemberOrcaRelayMapper relayMapper;
    private final MemberOrcaRelayService relayService;
    private final ConversationConversionService conversions;
    private final ObjectMapper json;
    private final ApplicationEventPublisher events;
    private final ConversationService conversationService;

    @Autowired
    public ConversationTopicService(
            ConversationMapper conversations,
            ConversationTopicMapper topics,
            MemberOrcaRelayMapper relayMapper,
            MemberOrcaRelayService relayService,
            ConversationConversionService conversions,
            ObjectMapper json,
            ApplicationEventPublisher events,
            @Lazy ConversationService conversationService) {
        this.conversations = conversations;
        this.topics = topics;
        this.relayMapper = relayMapper;
        this.relayService = relayService;
        this.conversions = conversions;
        this.json = json;
        this.events = events;
        this.conversationService = conversationService;
    }

    public static TopicMetaDto toMetaDto(TopicMetaRow row) {
        if (row == null) return null;
        return new TopicMetaDto(
                row.roomId(),
                row.parentRoomId(),
                row.parentRoomTitle() == null ? "" : row.parentRoomTitle(),
                parseLongs(row.sourceSeqsJson()),
                row.status(),
                row.visibility(),
                row.createdBy(),
                row.orcaOwnerMemberId(),
                row.orcaBotId(),
                row.orcaBotName(),
                row.orcaNodeId(),
                row.orcaChatId(),
                row.orcaAutoDispatch(),
                row.orcaTriggerPolicy(),
                row.lastDispatchedSeq(),
                row.createdAt(),
                row.updatedAt(),
                row.resolvedAt());
    }

    public static TopicListItemDto toListItemDto(TopicListRow row) {
        TopicMetaDto meta = new TopicMetaDto(
                row.roomId(),
                row.parentRoomId(),
                row.parentRoomTitle() == null ? "" : row.parentRoomTitle(),
                parseLongs(row.sourceSeqsJson()),
                row.status(),
                row.visibility(),
                row.createdBy(),
                row.orcaOwnerMemberId(),
                row.orcaBotId(),
                row.orcaBotName(),
                row.orcaNodeId(),
                row.orcaChatId(),
                row.orcaAutoDispatch(),
                row.orcaTriggerPolicy(),
                row.lastDispatchedSeq(),
                row.topicCreatedAt(),
                row.topicUpdatedAt(),
                row.resolvedAt());
        return new TopicListItemDto(
                row.roomId(),
                row.title(),
                row.lastSeq(),
                row.unread(),
                row.preview(),
                row.updatedAt(),
                row.completed(),
                meta);
    }

    /** 创建新话题：支持从已有私聊/群聊的 1 或多条消息开启，或直接独立新建，并可选绑定 Orca Bot 一步派发首轮。 */
    public TopicDetailDto createTopic(String actor, CreateTopicRequest req) {
        requireActor(actor);
        if (req == null) throw new BadRequestException("请求体不能为空");
        String nonce = req.nonce() == null ? "" : req.nonce().trim();
        if (!NONCE_RE.matcher(nonce).matches()) {
            throw new BadRequestException("请求编号无效");
        }
        String parentRoomId = StringUtils.hasText(req.parentRoomId()) ? req.parentRoomId().trim() : null;
        String visibility = normalizeVisibility(req.visibility(), parentRoomId != null ? "shared" : "private");
        if (parentRoomId == null && "shared".equals(visibility)) {
            visibility = "private";
        }
        String orcaBotId = normalizeOptionalBotId(req.orcaBotId());
        String orcaBotName = orcaBotId == null ? null : clean(req.orcaBotName(), 80);
        if (orcaBotId != null && !StringUtils.hasText(orcaBotName)) {
            throw new BadRequestException("请选择目标 Orca Bot");
        }
        String orcaNodeId = orcaBotId == null ? null : cleanNullable(req.orcaNodeId(), 64);
        boolean orcaAutoDispatch = orcaBotId != null && (req.orcaAutoDispatch() == null || req.orcaAutoDispatch());
        String orcaTriggerPolicy = normalizeTriggerPolicy(req.orcaTriggerPolicy());
        String orcaOwner = orcaBotId == null ? null : actor;

        String roomId = sha256Hex("topic:" + actor + ":" + nonce).substring(0, 32);
        TopicMetaRow existingMeta = topics.findByRoomId(roomId);
        if (existingMeta != null) {
            String existingTitle = topics.roomTitle(roomId);
            return new TopicDetailDto(roomId, existingTitle == null ? "话题" : existingTitle,
                    toMetaDto(existingMeta), null, null, List.of());
        }

        String parentRoomTitle = "";
        List<Long> sourceSeqs = List.of();
        List<MessageRow> sourceMessages = List.of();
        List<String> participants = new ArrayList<>();
        participants.add(actor);

        if (parentRoomId != null) {
            Access parentAccess = conversations.access(parentRoomId, actor);
            if (parentAccess == null) throw new NotFoundException("来源会话不存在或已退出");
            if (conversations.dissolved(parentRoomId)) throw new NotFoundException("来源会话已结束");
            RoomHeader header = relayMapper.selectRoomHeader(parentRoomId, actor);
            parentRoomTitle = header == null || !StringUtils.hasText(header.title())
                    ? (parentAccess.direct() ? "私聊" : "群聊")
                    : truncate(header.title(), 80);
            if (req.sourceSeqs() != null && !req.sourceSeqs().isEmpty()) {
                sourceSeqs = req.sourceSeqs().stream().filter(s -> s != null && s > 0).distinct().sorted().toList();
                if (sourceSeqs.size() > MAX_SOURCE_SEQS) {
                    throw new BadRequestException("单次最多引用 " + MAX_SOURCE_SEQS + " 条来源消息");
                }
                for (Long seq : sourceSeqs) {
                    if (seq <= parentAccess.joinedSeq() || seq > parentAccess.lastSeq()) {
                        throw new NotFoundException("来源消息不可见");
                    }
                }
                sourceMessages = relayMapper.selectActiveMessagesBySeqs(parentRoomId, actor, sourceSeqs);
                if (sourceMessages.isEmpty()) throw new NotFoundException("来源消息已撤回或不存在");
                sourceSeqs = sourceMessages.stream().map(MessageRow::seq).toList();
            }
            if ("shared".equals(visibility)) {
                List<String> parentMembers = topics.participantIds(parentRoomId);
                if (parentMembers != null) {
                    for (String memberId : parentMembers) {
                        if (!participants.contains(memberId)) participants.add(memberId);
                    }
                }
            }
        }

        String title = resolveTopicTitle(req.title(), req.initialMessage(), sourceMessages, parentRoomTitle);
        LocalDateTime now = LocalDateTime.now();
        topics.createTopicRoom(roomId, title, actor, now);
        for (String memberId : participants) {
            conversations.join(roomId, memberId, 0);
        }
        topics.insertTopicMeta(
                roomId,
                parentRoomId,
                parentRoomTitle,
                sourceSeqs.isEmpty() ? null : writeJson(sourceSeqs),
                "open",
                visibility,
                actor,
                orcaOwner,
                orcaBotId,
                orcaBotName,
                orcaNodeId,
                null,
                orcaAutoDispatch,
                orcaTriggerPolicy,
                0L,
                now);

        Long anchorSeq = null;
        String anchorBody = buildAnchorBody(parentRoomTitle, sourceMessages, req.initialMessage());
        List<SourceAttachmentBinary> copiedAttachments = collectSourceAttachments(
                parentRoomId, sourceSeqs, req.selectedAttachments());
        if (StringUtils.hasText(anchorBody) || !copiedAttachments.isEmpty()) {
            conversations.lock(roomId);
            anchorSeq = 1L;
            SourceAttachmentBinary primary = copiedAttachments.isEmpty() ? null : copiedAttachments.get(0);
            conversations.insert(
                    roomId,
                    anchorSeq,
                    actor,
                    "topic_init_" + nonce.substring(0, Math.min(nonce.length(), 48)),
                    anchorBody == null ? "" : anchorBody,
                    null,
                    primary == null ? null : primary.fileName(),
                    primary == null ? null : primary.mediaType());
            if (primary != null) {
                conversations.attach(roomId, anchorSeq, primary.payload());
                for (int i = 1; i < copiedAttachments.size(); i++) {
                    SourceAttachmentBinary extra = copiedAttachments.get(i);
                    conversations.attachExtra(roomId, anchorSeq, i, extra.fileName(), extra.mediaType(), extra.payload());
                }
                conversations.setNextAttachmentIdx(roomId, anchorSeq, copiedAttachments.size());
            }
            conversations.read(roomId, actor, anchorSeq);
            conversationService.advanceRoom(roomId, anchorSeq);
        } else {
            conversationService.invalidateRoom(roomId);
        }

        List<MessageConversionDto> convs = List.of();
        if (parentRoomId != null && !sourceSeqs.isEmpty()) {
            Map<String, Object> convMeta = StringUtils.hasText(orcaBotName)
                    ? Map.of("label", ConversionTableOrcaStatusSink.sanitizeLabel(orcaBotName))
                    : null;
            convs = conversions.recordBatch(actor, parentRoomId, sourceSeqs, "topic", roomId, "active", convMeta);
        }

        OrcaDispatchDto dispatch = null;
        if (orcaBotId != null && orcaAutoDispatch && anchorSeq != null) {
            topics.advanceLastDispatchedSeq(roomId, anchorSeq, LocalDateTime.now());
            String reqId = "tp_" + sha256Hex(roomId + ":init:" + anchorSeq).substring(0, 32);
            dispatch = relayService.enqueueTopicTurn(
                    actor,
                    reqId,
                    orcaNodeId,
                    orcaBotId,
                    orcaBotName,
                    roomId,
                    List.of(anchorSeq),
                    null,
                    cleanNullable(req.initialMessage(), 2000));
        }

        publishTopicChanged(roomId, parentRoomId, participants, "created");
        TopicMetaRow saved = topics.findByRoomId(roomId);
        return new TopicDetailDto(roomId, title, toMetaDto(saved), anchorSeq, dispatch, convs);
    }

    @Transactional(readOnly = true)
    public List<TopicListItemDto> listTopics(String actor, String status, String parentRoomId, int limit) {
        requireActor(actor);
        String cleanStatus = StringUtils.hasText(status) ? status.trim().toLowerCase(Locale.ROOT) : "all";
        if (!"all".equals(cleanStatus) && !VALID_STATUSES.contains(cleanStatus)) {
            throw new BadRequestException("不支持的话题状态筛选");
        }
        String cleanParent = StringUtils.hasText(parentRoomId) ? parentRoomId.trim() : null;
        int bounded = Math.max(1, Math.min(limit, 100));
        return topics.listTopics(actor, cleanStatus, cleanParent, false, null, bounded).stream()
                .map(ConversationTopicService::toListItemDto)
                .toList();
    }

    @Transactional(readOnly = true)
    public TopicMetaDto getTopic(String actor, String roomId) {
        requireTopicParticipant(actor, roomId, false);
        TopicMetaRow meta = topics.findByRoomId(roomId);
        if (meta == null) throw new NotFoundException("话题不存在");
        return toMetaDto(meta);
    }

    /** 更新话题标题、状态或 Orca 绑定/唤醒策略。 */
    public TopicMetaDto updateTopic(String actor, String roomId, UpdateTopicRequest req) {
        requireActor(actor);
        if (req == null) throw new BadRequestException("请提供更新内容");
        Access access = requireTopicParticipant(actor, roomId, true);
        TopicMetaRow current = topics.findByRoomId(roomId);
        if (current == null) throw new NotFoundException("话题不存在");

        boolean metaMutated = false;
        boolean titleMutated = false;
        if (req.title() != null) {
            String nextTitle = clean(req.title(), 80);
            if (nextTitle.isEmpty()) throw new BadRequestException("话题标题不能为空");
            conversations.rename(roomId, nextTitle);
            titleMutated = true;
        }

        String nextStatus = current.status();
        LocalDateTime nextResolvedAt = current.resolvedAt();
        if (req.status() != null) {
            String parsedStatus = req.status().trim().toLowerCase(Locale.ROOT);
            if (!VALID_STATUSES.contains(parsedStatus)) {
                throw new BadRequestException("不支持的话题状态");
            }
            if (!parsedStatus.equals(current.status())) {
                nextStatus = parsedStatus;
                nextResolvedAt = "resolved".equals(parsedStatus) ? LocalDateTime.now() : null;
                topics.setAllParticipantsCompleted(roomId, "resolved".equals(parsedStatus), access.lastSeq());
                metaMutated = true;
            }
        }

        boolean wantsOrcaChange = Boolean.TRUE.equals(req.unbindOrca())
                || req.orcaBotId() != null
                || req.orcaBotName() != null
                || req.orcaNodeId() != null
                || req.orcaAutoDispatch() != null
                || req.orcaTriggerPolicy() != null;

        String nextOwner = current.orcaOwnerMemberId();
        String nextBotId = current.orcaBotId();
        String nextBotName = current.orcaBotName();
        String nextNodeId = current.orcaNodeId();
        String nextChatId = current.orcaChatId();
        boolean nextAuto = current.orcaAutoDispatch();
        String nextPolicy = current.orcaTriggerPolicy();

        if (wantsOrcaChange) {
            if (current.orcaOwnerMemberId() != null && !actor.equals(current.orcaOwnerMemberId())) {
                throw new ForbiddenException("仅话题关联的 Orca 属主可以修改 Orca 连接与唤醒配置");
            }
            if (Boolean.TRUE.equals(req.unbindOrca())) {
                nextOwner = null;
                nextBotId = null;
                nextBotName = null;
                nextNodeId = null;
                nextChatId = null;
                nextAuto = false;
                nextPolicy = "owner_only";
                metaMutated = true;
            } else {
                if (req.orcaBotId() != null) {
                    String parsedBotId = normalizeOptionalBotId(req.orcaBotId());
                    if (parsedBotId == null) {
                        throw new BadRequestException("目标 Orca Bot 标识无效");
                    }
                    String parsedBotName = clean(req.orcaBotName() != null ? req.orcaBotName() : current.orcaBotName(), 80);
                    if (parsedBotName.isEmpty()) throw new BadRequestException("请选择目标 Orca Bot");
                    if (!parsedBotId.equals(current.orcaBotId())) {
                        nextChatId = null;
                    }
                    nextOwner = actor;
                    nextBotId = parsedBotId;
                    nextBotName = parsedBotName;
                    metaMutated = true;
                } else if (req.orcaBotName() != null && current.orcaBotId() != null) {
                    String parsedBotName = clean(req.orcaBotName(), 80);
                    if (parsedBotName.isEmpty()) throw new BadRequestException("Bot 名称不能为空");
                    nextBotName = parsedBotName;
                    metaMutated = true;
                }
                if (req.orcaNodeId() != null) {
                    nextNodeId = cleanNullable(req.orcaNodeId(), 64);
                    metaMutated = true;
                }
                if (req.orcaAutoDispatch() != null) {
                    nextAuto = req.orcaAutoDispatch();
                    metaMutated = true;
                }
                if (req.orcaTriggerPolicy() != null) {
                    nextPolicy = normalizeTriggerPolicy(req.orcaTriggerPolicy());
                    metaMutated = true;
                }
            }
        }

        if (metaMutated) {
            topics.updateTopicMeta(roomId, nextStatus, nextOwner, nextBotId, nextBotName, nextNodeId,
                    nextChatId, nextAuto, nextPolicy, nextResolvedAt, LocalDateTime.now());
        }
        if (metaMutated || titleMutated) {
            conversationService.invalidateRoom(roomId);
            conversions.notifyTopicChanged(roomId);
            publishTopicChanged(roomId, current.parentRoomId(), topics.participantIds(roomId), "updated");
        }
        return toMetaDto(topics.findByRoomId(roomId));
    }

    /** 手动触发「同步增量给 Orca」（仅 Orca 属主可调用，将 last_dispatched_seq 之后的消息打包投递）。 */
    public OrcaDispatchDto syncToOrca(String actor, String roomId, SyncTopicOrcaRequest req) {
        requireActor(actor);
        Access access = requireTopicParticipant(actor, roomId, true);
        TopicMetaRow meta = topics.findByRoomId(roomId);
        if (meta == null) throw new NotFoundException("话题不存在");
        if (!StringUtils.hasText(meta.orcaBotId()) || !StringUtils.hasText(meta.orcaOwnerMemberId())) {
            throw new BadRequestException("当前话题尚未关联 Orca Bot");
        }
        if (!actor.equals(meta.orcaOwnerMemberId())) {
            throw new ForbiddenException("仅话题关联的 Orca 属主可以手动同步给本机 Orca");
        }
        String instruction = req == null ? null : cleanNullable(req.instruction(), 2000);
        String targetNodeId = req != null && StringUtils.hasText(req.targetNodeId())
                ? req.targetNodeId().trim() : meta.orcaNodeId();
        List<Long> seqs = topics.selectActiveSeqRange(roomId, meta.lastDispatchedSeq(), access.lastSeq());
        if (seqs == null || seqs.isEmpty()) {
            if (access.lastSeq() <= 0) throw new BadRequestException("当前话题暂无可同步的消息");
            if (!StringUtils.hasText(instruction)) {
                throw new BadRequestException("当前话题暂无未同步的新消息");
            }
            seqs = List.of(access.lastSeq());
        }
        long maxSeq = seqs.get(seqs.size() - 1);
        topics.advanceLastDispatchedSeq(roomId, maxSeq, LocalDateTime.now());
        String clientReqId = "tps_" + UUID.randomUUID().toString().replace("-", "").substring(0, 28);
        return relayService.enqueueTopicTurn(
                meta.orcaOwnerMemberId(),
                clientReqId,
                targetNodeId,
                meta.orcaBotId(),
                meta.orcaBotName(),
                roomId,
                seqs,
                meta.orcaChatId(),
                instruction);
    }

    /** 人类成员在话题发消息后的自动绑定与入队钩子（严格遵守属主隔离与 owner_only / mention_only / all_participants 边界）。 */
    @Override
    public void onHumanMessageSent(
            String actor,
            String roomId,
            long seq,
            String body,
            String mentionOrcaBotId,
            String mentionOrcaBotName) {
        if (!StringUtils.hasText(actor) || actor.startsWith("bot:")) return;
        TopicMetaRow meta = topics.findByRoomId(roomId);
        if (meta == null) return;
        LocalDateTime now = LocalDateTime.now();
        boolean reopened = false;
        if ("resolved".equals(meta.status())) {
            topics.updateStatus(roomId, "open", null, now);
            topics.setAllParticipantsCompleted(roomId, false, seq);
            meta = topics.findByRoomId(roomId);
            if (meta == null) return;
            reopened = true;
        }

        OrcaBotDirectoryItemDto mentionedOwnedBot =
                resolveMentionedOwnedBot(actor, body, mentionOrcaBotId, mentionOrcaBotName);
        boolean hasBinding = StringUtils.hasText(meta.orcaBotId()) || StringUtils.hasText(meta.orcaBotName());

        if (!hasBinding) {
            if (mentionedOwnedBot == null) {
                if (reopened) {
                    conversationService.invalidateRoom(roomId);
                    conversions.notifyTopicChanged(roomId);
                    publishTopicChanged(roomId, meta.parentRoomId(), topics.participantIds(roomId), "reopened");
                }
                return;
            }
            topics.updateTopicMeta(
                    roomId,
                    meta.status(),
                    actor,
                    mentionedOwnedBot.botId(),
                    mentionedOwnedBot.botName(),
                    mentionedOwnedBot.nodeId(),
                    null,
                    true,
                    "owner_only",
                    meta.resolvedAt(),
                    now);
            List<Long> seqs = topics.selectActiveSeqRange(roomId, meta.lastDispatchedSeq(), seq);
            if (seqs == null || seqs.isEmpty()) seqs = List.of(seq);
            topics.advanceLastDispatchedSeq(roomId, seq, now);
            conversationService.invalidateRoom(roomId);
            conversions.notifyTopicChanged(roomId);
            publishTopicChanged(roomId, meta.parentRoomId(), topics.participantIds(roomId), "orca_bound");
            String clientReqId = "tpt_" + sha256Hex(roomId + ":" + seq).substring(0, 32);
            relayService.enqueueTopicTurn(
                    actor,
                    clientReqId,
                    mentionedOwnedBot.nodeId(),
                    mentionedOwnedBot.botId(),
                    mentionedOwnedBot.botName(),
                    roomId,
                    seqs,
                    null,
                    null);
            return;
        }

        if (actor.equals(meta.orcaOwnerMemberId())
                && mentionedOwnedBot != null
                && !mentionedOwnedBot.botId().equals(meta.orcaBotId())) {
            String policy = normalizeTriggerPolicy(meta.orcaTriggerPolicy());
            topics.updateTopicMeta(
                    roomId,
                    meta.status(),
                    actor,
                    mentionedOwnedBot.botId(),
                    mentionedOwnedBot.botName(),
                    mentionedOwnedBot.nodeId(),
                    null,
                    true,
                    policy,
                    meta.resolvedAt(),
                    now);
            List<Long> seqs = topics.selectActiveSeqRange(roomId, 0L, seq);
            if (seqs == null || seqs.isEmpty()) seqs = List.of(seq);
            topics.advanceLastDispatchedSeq(roomId, seq, now);
            conversationService.invalidateRoom(roomId);
            conversions.notifyTopicChanged(roomId);
            publishTopicChanged(roomId, meta.parentRoomId(), topics.participantIds(roomId), "orca_switched");
            String clientReqId = "tpt_" + sha256Hex(roomId + ":" + seq).substring(0, 32);
            relayService.enqueueTopicTurn(
                    actor,
                    clientReqId,
                    mentionedOwnedBot.nodeId(),
                    mentionedOwnedBot.botId(),
                    mentionedOwnedBot.botName(),
                    roomId,
                    seqs,
                    null,
                    null);
            return;
        }

        if (reopened) {
            conversationService.invalidateRoom(roomId);
            conversions.notifyTopicChanged(roomId);
            publishTopicChanged(roomId, meta.parentRoomId(), topics.participantIds(roomId), "reopened");
        }

        if (!StringUtils.hasText(meta.orcaBotId()) || !StringUtils.hasText(meta.orcaOwnerMemberId())) {
            return;
        }
        boolean explicitBoundMention = isExplicitBoundBotMention(meta, body, mentionOrcaBotId, mentionOrcaBotName);
        if (!meta.orcaAutoDispatch() && !explicitBoundMention) {
            return;
        }
        if (!shouldTriggerOrca(meta, actor, body, explicitBoundMention)) {
            return;
        }
        List<Long> seqs = topics.selectActiveSeqRange(roomId, meta.lastDispatchedSeq(), seq);
        if (seqs == null || seqs.isEmpty()) {
            seqs = List.of(seq);
        }
        topics.advanceLastDispatchedSeq(roomId, seq, now);
        String clientReqId = "tpt_" + sha256Hex(roomId + ":" + seq).substring(0, 32);
        relayService.enqueueTopicTurn(
                meta.orcaOwnerMemberId(),
                clientReqId,
                meta.orcaNodeId(),
                meta.orcaBotId(),
                meta.orcaBotName(),
                roomId,
                seqs,
                meta.orcaChatId(),
                null);
    }

    /** 仅供 Orca Connector MCP 调用：以 Bot 身份安全回帖，绝不触发入站派发（防自触发死循环）。 */
    public Map<String, Object> replyFromConnector(
            String ownerMemberId,
            String topicId,
            String rawBody,
            Long replySeq,
            String rawStatus,
            String rawBotName,
            String idempotencyKey) {
        TopicMetaRow meta = requireConnectorTopic(ownerMemberId, topicId);
        String body = clean(rawBody, 12000);
        if (body.isEmpty()) throw new BadRequestException("回复正文不能为空");

        conversations.lock(topicId);
        Long currentLast = conversations.lastSeq(topicId);
        if (currentLast == null) throw new NotFoundException("话题不存在或已结束");
        if (replySeq != null && (replySeq <= 0 || replySeq > currentLast)) {
            throw new BadRequestException("引用消息序号无效");
        }

        String botName = clean(StringUtils.hasText(rawBotName) ? rawBotName : meta.orcaBotName(), 60);
        if (botName.isEmpty()) botName = "Orca";
        String botKeySource = StringUtils.hasText(meta.orcaBotId()) ? meta.orcaBotId() : botName;
        String botId = "orca_" + sha256Hex(botKeySource).substring(0, 27);

        String dedupeSeed = StringUtils.hasText(idempotencyKey)
                ? "key:" + idempotencyKey.trim()
                : "auto:" + topicId + ":" + body + ":" + (System.currentTimeMillis() / 10_000L);
        String nonce = "orca_" + sha256Hex(dedupeSeed).substring(0, 48);

        Long existingSeq = topics.findBotMessageByNonce(topicId, botId, nonce);
        if (existingSeq != null) {
            return Map.of(
                    "topicId", topicId,
                    "seq", existingSeq,
                    "botName", botName,
                    "status", meta.status(),
                    "deduplicated", true);
        }

        LocalDateTime now = LocalDateTime.now();
        long recentCount = topics.countRecentBotReplies(topicId, now.minusMinutes(1));
        if (recentCount >= MAX_BOT_REPLIES_PER_MINUTE) {
            throw new BadRequestException("该话题 Bot 回复过于频繁（每分钟最多 " + MAX_BOT_REPLIES_PER_MINUTE + " 条），请稍后再试");
        }
        List<String> recentSenders = topics.recentMessageSendersDesc(topicId, MAX_CONSECUTIVE_BOT_REPLIES);
        if (recentSenders != null && recentSenders.size() >= MAX_CONSECUTIVE_BOT_REPLIES
                && recentSenders.stream().allMatch(Objects::isNull)) {
            throw new BadRequestException("已连续发送 " + MAX_CONSECUTIVE_BOT_REPLIES + " 条 Bot 回复且无人工介入，已暂停写入以防循环");
        }

        long seq = currentLast + 1;
        topics.insertBotReply(topicId, seq, botId, botName, nonce, body, replySeq, null, now);
        // 同步推进 last_dispatched_seq，避免 Bot 自己的回复被当作未同步消息再次送回 Orca。
        topics.advanceLastDispatchedSeq(topicId, seq, now);

        String finalStatus = meta.status();
        if (StringUtils.hasText(rawStatus)) {
            String nextStatus = rawStatus.trim().toLowerCase(Locale.ROOT);
            if (!VALID_STATUSES.contains(nextStatus)) {
                throw new BadRequestException("不支持的话题状态：" + rawStatus);
            }
            if (!nextStatus.equals(meta.status())) {
                LocalDateTime resolvedAt = "resolved".equals(nextStatus) ? now : null;
                topics.updateStatus(topicId, nextStatus, resolvedAt, now);
                topics.setAllParticipantsCompleted(topicId, "resolved".equals(nextStatus), seq);
                finalStatus = nextStatus;
            }
        }

        // 仅推进房间序号与 APNs 推送，绝不调用 onHumanMessageSent！
        conversationService.advanceRoom(topicId, seq);
        conversions.notifyTopicChanged(topicId);
        publishTopicChanged(topicId, meta.parentRoomId(), topics.participantIds(topicId), "bot_replied");
        return Map.of(
                "topicId", topicId,
                "seq", seq,
                "botName", botName,
                "status", finalStatus,
                "deduplicated", false);
    }

    /** 仅供 Orca Connector MCP 调用：更新话题状态并可选附带一条简短状态说明。 */
    public Map<String, Object> setStatusFromConnector(
            String ownerMemberId, String topicId, String rawStatus, String note, String rawBotName) {
        TopicMetaRow meta = requireConnectorTopic(ownerMemberId, topicId);
        String nextStatus = rawStatus == null ? "" : rawStatus.trim().toLowerCase(Locale.ROOT);
        if (!VALID_STATUSES.contains(nextStatus)) {
            throw new BadRequestException("status 必须为 open、needs_user 或 resolved");
        }
        if (StringUtils.hasText(note)) {
            return replyFromConnector(ownerMemberId, topicId, note, null, nextStatus, rawBotName, null);
        }
        conversations.lock(topicId);
        Long lastSeq = conversations.lastSeq(topicId);
        if (lastSeq == null) throw new NotFoundException("话题不存在或已结束");
        LocalDateTime now = LocalDateTime.now();
        LocalDateTime resolvedAt = "resolved".equals(nextStatus) ? now : null;
        topics.updateStatus(topicId, nextStatus, resolvedAt, now);
        topics.setAllParticipantsCompleted(topicId, "resolved".equals(nextStatus), lastSeq);
        conversationService.invalidateRoom(topicId);
        conversions.notifyTopicChanged(topicId);
        publishTopicChanged(topicId, meta.parentRoomId(), topics.participantIds(topicId), "status_changed");
        return Map.of("topicId", topicId, "status", nextStatus);
    }

    /** 硬隔离校验：仅允许连接器访问 room_kind='topic' 且 orca_owner_member_id == ownerMemberId 的活跃话题，其余一律 404。 */
    @Transactional(readOnly = true)
    public TopicMetaRow requireConnectorTopic(String ownerMemberId, String topicId) {
        if (!StringUtils.hasText(ownerMemberId) || !StringUtils.hasText(topicId)) {
            throw new NotFoundException("话题不存在或无权访问");
        }
        TopicMetaRow meta = topics.findConnectorOwnedTopic(topicId.trim(), ownerMemberId);
        if (meta == null) {
            throw new NotFoundException("话题不存在或无权访问");
        }
        return meta;
    }

    static boolean shouldTriggerOrca(TopicMetaRow meta, String actor, String body) {
        boolean explicitBoundMention = isExplicitBoundBotMention(meta, body, null, null);
        return shouldTriggerOrca(meta, actor, body, explicitBoundMention);
    }

    static boolean shouldTriggerOrca(
            TopicMetaRow meta, String actor, String body, boolean explicitBoundMention) {
        if (meta == null || !StringUtils.hasText(meta.orcaOwnerMemberId())) return false;
        String policy = meta.orcaTriggerPolicy() == null ? "owner_only" : meta.orcaTriggerPolicy();
        return switch (policy) {
            case "owner_only" -> actor.equals(meta.orcaOwnerMemberId());
            case "mention_only" -> actor.equals(meta.orcaOwnerMemberId()) || explicitBoundMention;
            case "all_participants" -> true;
            default -> actor.equals(meta.orcaOwnerMemberId());
        };
    }

    private OrcaBotDirectoryItemDto resolveMentionedOwnedBot(
            String actor, String body, String mentionOrcaBotId, String mentionOrcaBotName) {
        if (relayService == null || !StringUtils.hasText(actor)) return null;
        boolean hasStructured = StringUtils.hasText(mentionOrcaBotId) || StringUtils.hasText(mentionOrcaBotName);
        boolean hasAt = body != null && (body.indexOf('@') >= 0 || body.indexOf('＠') >= 0);
        if (!hasStructured && !hasAt) return null;

        List<OrcaBotDirectoryItemDto> ownedBots = relayService.listBots(actor).stream()
                .filter(b -> b != null && !b.paused() && StringUtils.hasText(b.botId()) && StringUtils.hasText(b.botName()))
                .toList();
        if (ownedBots.isEmpty()) return null;

        if (StringUtils.hasText(mentionOrcaBotId)) {
            String targetId = mentionOrcaBotId.trim();
            for (OrcaBotDirectoryItemDto bot : ownedBots) {
                if (targetId.equals(bot.botId())) return bot;
            }
        }
        if (StringUtils.hasText(mentionOrcaBotName)) {
            String targetName = mentionOrcaBotName.trim();
            for (OrcaBotDirectoryItemDto bot : ownedBots) {
                if (targetName.equalsIgnoreCase(bot.botName().trim())) return bot;
            }
        }
        return findMentionedBotInBody(body, ownedBots);
    }

    static OrcaBotDirectoryItemDto findMentionedBotInBody(
            String body, List<OrcaBotDirectoryItemDto> ownedBots) {
        if (!StringUtils.hasText(body) || ownedBots == null || ownedBots.isEmpty()) return null;
        OrcaBotDirectoryItemDto best = null;
        int bestPos = Integer.MAX_VALUE;
        int bestLen = -1;
        for (OrcaBotDirectoryItemDto bot : ownedBots) {
            if (bot == null || !StringUtils.hasText(bot.botName())) continue;
            String name = bot.botName().trim();
            int pos = findMentionPosition(body, name);
            if (pos >= 0 && (pos < bestPos || (pos == bestPos && name.length() > bestLen))) {
                best = bot;
                bestPos = pos;
                bestLen = name.length();
            }
        }
        return best;
    }

    private static boolean isExplicitBoundBotMention(
            TopicMetaRow meta, String body, String mentionOrcaBotId, String mentionOrcaBotName) {
        if (meta == null) return false;
        if (StringUtils.hasText(mentionOrcaBotId)
                && StringUtils.hasText(meta.orcaBotId())
                && mentionOrcaBotId.trim().equals(meta.orcaBotId().trim())) {
            return true;
        }
        if (StringUtils.hasText(mentionOrcaBotName)
                && StringUtils.hasText(meta.orcaBotName())
                && mentionOrcaBotName.trim().equalsIgnoreCase(meta.orcaBotName().trim())) {
            return true;
        }
        return StringUtils.hasText(meta.orcaBotName()) && findMentionPosition(body, meta.orcaBotName().trim()) >= 0;
    }

    static int findMentionPosition(String body, String targetName) {
        if (!StringUtils.hasText(body) || !StringUtils.hasText(targetName)) return -1;
        String lowerBody = body.toLowerCase(Locale.ROOT);
        String lowerTarget = targetName.trim().toLowerCase(Locale.ROOT);
        int nameLen = lowerTarget.length();
        int len = lowerBody.length();
        for (int i = 0; i < len; i++) {
            char ch = lowerBody.charAt(i);
            if (ch != '@' && ch != '＠') continue;
            if (!isMentionPrefixBoundary(lowerBody, i)) continue;
            int start = i + 1;
            int end = start + nameLen;
            if (end > len) continue;
            if (!lowerBody.regionMatches(start, lowerTarget, 0, nameLen)) continue;
            if (!isMentionSuffixBoundary(lowerBody, end)) continue;
            return i;
        }
        return -1;
    }

    private static boolean isMentionPrefixBoundary(String text, int atIndex) {
        if (atIndex <= 0) return true;
        char prev = text.charAt(atIndex - 1);
        return !((prev >= 'a' && prev <= 'z')
                || (prev >= 'A' && prev <= 'Z')
                || (prev >= '0' && prev <= '9')
                || prev == '.'
                || prev == '_'
                || prev == '%'
                || prev == '+'
                || prev == '-'
                || prev == '@'
                || prev == '＠');
    }

    private static boolean isMentionSuffixBoundary(String text, int endIndex) {
        if (endIndex >= text.length()) return true;
        char next = text.charAt(endIndex);
        return Character.isWhitespace(next)
                || (!Character.isLetterOrDigit(next) && next != '_' && next != '-');
    }

    private Access requireTopicParticipant(String actor, String roomId, boolean lock) {
        requireActor(actor);
        if (lock) conversations.lock(roomId);
        Access access = conversations.access(roomId, actor);
        if (access == null || !access.topic() || conversations.dissolved(roomId)) {
            throw new NotFoundException("话题不存在或已退出");
        }
        return access;
    }

    private List<SourceAttachmentBinary> collectSourceAttachments(
            String parentRoomId, List<Long> sourceSeqs, List<String> selectedAttachments) {
        if (parentRoomId == null || sourceSeqs == null || sourceSeqs.isEmpty()) return List.of();
        Set<String> filter = null;
        if (selectedAttachments != null) {
            filter = new LinkedHashSet<>();
            for (String key : selectedAttachments) {
                if (key == null) continue;
                String trimmed = key.trim();
                if (!ATT_KEY_RE.matcher(trimmed).matches()) {
                    throw new BadRequestException("附件选择格式无效");
                }
                filter.add(trimmed);
            }
        }
        List<SourceAttachmentBinary> raw = topics.selectSourceAttachments(parentRoomId, sourceSeqs);
        if (raw == null || raw.isEmpty()) return List.of();
        List<SourceAttachmentBinary> copied = new ArrayList<>();
        long totalBytes = 0;
        for (SourceAttachmentBinary att : raw) {
            if (att == null || att.payload() == null || att.payload().length == 0) continue;
            if (filter != null && !filter.contains(att.seq() + ":" + att.idx())) continue;
            if (copied.size() >= MAX_COPIED_ATTACHMENTS) break;
            if (totalBytes + att.payload().length > MAX_COPIED_BYTES) break;
            totalBytes += att.payload().length;
            copied.add(att);
        }
        return copied;
    }

    private static String buildAnchorBody(
            String parentRoomTitle, List<MessageRow> sourceMessages, String initialMessage) {
        StringBuilder sb = new StringBuilder();
        if (sourceMessages != null && !sourceMessages.isEmpty()) {
            sb.append("【源自会话：").append(parentRoomTitle).append("】\n");
            for (MessageRow msg : sourceMessages) {
                String text = msg.body() == null ? "" : msg.body().trim();
                if (text.isEmpty() && StringUtils.hasText(msg.fileName())) {
                    text = "[附件] " + msg.fileName();
                }
                sb.append("> ").append(msg.author()).append("：").append(text).append("\n");
            }
        }
        if (StringUtils.hasText(initialMessage)) {
            if (!sb.isEmpty()) sb.append("\n");
            sb.append(initialMessage.trim());
        }
        return truncate(sb.toString().trim(), 12000);
    }

    private static String resolveTopicTitle(
            String rawTitle, String initialMessage, List<MessageRow> sourceMessages, String parentRoomTitle) {
        String explicit = clean(rawTitle, 80);
        if (!explicit.isEmpty()) return explicit;
        if (sourceMessages != null) {
            for (MessageRow msg : sourceMessages) {
                String firstLine = firstNonBlankLine(msg.body());
                if (!firstLine.isEmpty()) return truncate(firstLine, 36);
            }
        }
        String firstInit = firstNonBlankLine(initialMessage);
        if (!firstInit.isEmpty()) return truncate(firstInit, 36);
        return StringUtils.hasText(parentRoomTitle) ? truncate("关于 " + parentRoomTitle + " 的话题", 36) : "新话题";
    }

    private static String firstNonBlankLine(String raw) {
        if (raw == null) return "";
        for (String line : raw.split("\\R")) {
            String trimmed = line.trim();
            if (!trimmed.isEmpty()) return trimmed;
        }
        return "";
    }

    private void publishTopicChanged(String roomId, String parentRoomId, List<String> recipients, String action) {
        if (events == null || recipients == null || recipients.isEmpty()) return;
        events.publishEvent(new ConversationTopicChangedEvent(
                roomId, parentRoomId, List.copyOf(recipients), action, System.currentTimeMillis()));
    }

    private String writeJson(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (Exception ex) {
            throw new IllegalStateException("话题数据序列化失败", ex);
        }
    }

    private static List<Long> parseLongs(String raw) {
        if (!StringUtils.hasText(raw)) return List.of();
        try {
            List<Long> parsed = STATIC_JSON.readValue(raw, LONGS_TYPE);
            return parsed == null ? List.of() : parsed;
        } catch (Exception ignored) {
            return List.of();
        }
    }

    private static void requireActor(String actor) {
        if (!StringUtils.hasText(actor)) throw new ForbiddenException("请先登录");
    }

    private static String normalizeVisibility(String raw, String fallback) {
        if (!StringUtils.hasText(raw)) return fallback;
        String value = raw.trim().toLowerCase(Locale.ROOT);
        if (!VALID_VISIBILITIES.contains(value)) throw new BadRequestException("不支持的话题可见性");
        return value;
    }

    private static String normalizeTriggerPolicy(String raw) {
        if (!StringUtils.hasText(raw)) return "owner_only";
        String value = raw.trim().toLowerCase(Locale.ROOT);
        if (!VALID_TRIGGER_POLICIES.contains(value)) throw new BadRequestException("不支持的 Orca 唤醒策略");
        return value;
    }

    private static String normalizeOptionalBotId(String raw) {
        if (!StringUtils.hasText(raw)) return null;
        String trimmed = raw.trim();
        if (!BOT_ID_RE.matcher(trimmed).matches() || "access-request".equals(trimmed)) {
            throw new BadRequestException("目标 Orca Bot 标识无效");
        }
        return trimmed;
    }

    private static String clean(String raw, int maxChars) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return "";
        return truncate(trimmed, maxChars);
    }

    private static String cleanNullable(String raw, int maxChars) {
        String value = clean(raw, maxChars);
        return value.isEmpty() ? null : value;
    }

    private static String truncate(String raw, int maxChars) {
        if (raw == null) return "";
        int count = raw.codePointCount(0, raw.length());
        return count <= maxChars ? raw : raw.substring(0, raw.offsetByCodePoints(0, maxChars));
    }

    private static String sha256Hex(String input) {
        try {
            return HexFormat.of().formatHex(
                    MessageDigest.getInstance("SHA-256").digest(input.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 unavailable", impossible);
        }
    }
}
