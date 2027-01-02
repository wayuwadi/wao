package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.mapper.ConversationMapper.AttachmentInfo;
import cn.wayuwa.wao.mapper.ConversationMapper.Bot;
import cn.wayuwa.wao.mapper.ConversationMapper.Binary;
import cn.wayuwa.wao.service.ImagePreviewCache;
import cn.wayuwa.wao.service.ImageService;
import cn.wayuwa.wao.service.ResourceImagePreview;
import cn.wayuwa.wao.service.SizedInputStreamResource;
import cn.wayuwa.wao.mapper.ConversationMapper.Message;
import cn.wayuwa.wao.service.AiAssistantService;
import cn.wayuwa.wao.mapper.CallMapper;
import cn.wayuwa.wao.service.ConversationCallService;
import cn.wayuwa.wao.service.ConversationPresence;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.*;
import cn.wayuwa.wao.service.TaskService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.*;
import java.util.stream.IntStream;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.Resource;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/conversations")
public class ConversationController {
    private static final String SERVLET_RESPONSE_ATTR = "wao.conversation.servlet-response";
    private static final int STREAM_CHUNK_BYTES = 1024 * 1024;
    private static final int DIRECT_READ_MAX_BYTES = 8 * 1024 * 1024;
    private static final Duration VERSIONED_AVATAR_MAX_AGE = Duration.ofDays(1);

    private final ConversationService service;
    private final ConversationPresence presence;
    private final CurrentMember current;
    private final AiAssistantService ai;
    private final ConversationCallService calls;
    private final ImagePreviewCache fallbackPreviewCache = new ImagePreviewCache();
    private final Object[] previewLocks = IntStream.range(0, 16).mapToObj(ignored -> new Object()).toArray();
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private ImagePreviewCache sharedPreviewCache;
    @org.springframework.beans.factory.annotation.Autowired
    private TaskService tasks;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private cn.wayuwa.wao.service.KnowledgeService knowledge;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private cn.wayuwa.wao.service.ConversationConversionService conversions;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private cn.wayuwa.wao.service.ConversationImageMaterializeService imageMaterializer;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private cn.wayuwa.wao.service.ChatAskAiService chatAskAi;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private cn.wayuwa.wao.service.GroupOrcaTwinService groupOrcaTwins;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private cn.wayuwa.wao.service.ConversationTypingService typing;

    void setTypingService(cn.wayuwa.wao.service.ConversationTypingService typing) {
        this.typing = typing;
    }

    public ConversationController(ConversationService service, CurrentMember current, AiAssistantService ai,
                                  ConversationCallService calls, ConversationPresence presence) {
        this.presence = presence;
        this.calls = calls;
        this.service = service;
        this.current = current;
        this.ai = ai;
    }

    private ImagePreviewCache previewCache() {
        if (sharedPreviewCache != null) return sharedPreviewCache;
        ImagePreviewCache fromService = service.previewCache();
        return fromService != null ? fromService : fallbackPreviewCache;
    }

    @ModelAttribute
    void preventCaching(HttpServletRequest request, HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
        request.setAttribute(SERVLET_RESPONSE_ATTR, response);
    }

    private static void applyCacheControl(HttpServletRequest request, ResponseEntity.BodyBuilder builder,
            CacheControl cacheControl) {
        builder.cacheControl(cacheControl);
        Object raw = request.getAttribute(SERVLET_RESPONSE_ATTR);
        if (raw instanceof HttpServletResponse servletResponse) {
            servletResponse.setHeader(HttpHeaders.CACHE_CONTROL, cacheControl.getHeaderValue());
        }
    }

    private String actor(HttpServletRequest request) {
        String id = authenticatedMember(request);
        String version = request.getHeader("X-WAO-Client-Version");
        if (version != null && !version.isBlank()) {
            try {
                service.recordClientVersion(id, version, request.getHeader("X-WAO-Client-Platform"));
            } catch (RuntimeException ignored) {
                /* 版本上报失败不影响会话主流程 */
            }
        }
        return id;
    }

    private String authenticatedMember(HttpServletRequest request) {
        String me = current.id(request);
        if (me == null) throw new UnauthorizedException("请先登录");
        return me;
    }

    @GetMapping("/presence")
    public ApiResponse<ConversationPresence.Policy> presencePolicy(HttpServletRequest request) {
        return ApiResponse.ok(presence.policy(authenticatedMember(request)));
    }

    @PostMapping("/presence")
    public ApiResponse<ConversationPresence.Policy> heartbeat(HttpServletRequest request,
            @RequestBody ConversationPresence.Heartbeat beat) {
        String me = authenticatedMember(request);
        ConversationPresence.ClientContext ctx = extractClientContext(request, false,
                beat == null ? null : beat.deviceId(),
                beat == null ? null : beat.platform(),
                beat == null || beat.window() == null ? null : beat.window().toString());
        return ApiResponse.ok(presence.heartbeat(me, beat, ctx));
    }

    @PostMapping("/presence/offline")
    public ApiResponse<Void> offline(HttpServletRequest request,
            @RequestBody(required = false) ConversationPresence.OfflineSignal signal) {
        String me = authenticatedMember(request);
        ConversationPresence.ClientContext ctx = extractClientContext(request, false,
                signal == null ? null : signal.deviceId(),
                signal == null ? null : signal.platform(),
                signal == null || signal.window() == null ? null : signal.window().toString());
        presence.offline(me, signal, ctx);
        return ApiResponse.ok(null);
    }

    @PutMapping("/presence")
    public ApiResponse<ConversationPresence.Policy> sharePresence(HttpServletRequest request,
            @RequestBody ConversationPresence.Change change) {
        return ApiResponse.ok(presence.save(authenticatedMember(request), change));
    }

    private static ConversationPresence.ClientContext extractClientContext(HttpServletRequest request,
            boolean phone, String bodyDeviceId, String bodyPlatform, String bodyWindowId) {
        String deviceId = bodyDeviceId != null && !bodyDeviceId.isBlank()
                ? bodyDeviceId
                : request.getHeader("X-WAO-Device-Id");
        String windowId = bodyWindowId != null && !bodyWindowId.isBlank()
                ? bodyWindowId
                : request.getHeader("X-WAO-Window-Id");
        String clientParam = phone ? "ios" : request.getParameter("client");
        return new ConversationPresence.ClientContext(
                deviceId,
                request.getHeader("X-WAO-Client-Platform"),
                bodyPlatform,
                clientParam,
                request.getHeader("User-Agent"),
                windowId);
    }

    @GetMapping("/avatar")
    public ApiResponse<Long> avatarVersion(HttpServletRequest request) {
        return ApiResponse.ok(service.avatarVersion(actor(request)));
    }
    @PutMapping(value="/avatar", consumes=MediaType.IMAGE_PNG_VALUE)
    public ApiResponse<Long> avatar(HttpServletRequest request) throws IOException {
        String me = actor(request);
        return ApiResponse.ok(service.setAvatar(me,request.getInputStream().readNBytes(320001)));
    }
    @GetMapping("/avatars/{member}")
    public ResponseEntity<byte[]> avatar(HttpServletRequest request, @PathVariable String member) {
        String me = actor(request);
        Long currentVersion = service.memberAvatarVersion(me, member);
        return avatarResponse(request, "member-avatar:" + member, currentVersion, () -> service.avatar(me, member));
    }

    @GetMapping("/contacts")
    public ApiResponse<List<cn.wayuwa.wao.dto.MemberDto>> contacts(HttpServletRequest request) {
        return ApiResponse.ok(service.contacts(actor(request)));
    }

    @GetMapping
    public ResponseEntity<ApiResponse<Inbox>> list(HttpServletRequest request) {
        String me = actor(request);
        boolean phone = "ios".equals(request.getParameter("client"));
        String ifNoneMatch = request.getHeader(HttpHeaders.IF_NONE_MATCH);
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        ConversationPresence.ClientContext clientCtx = extractClientContext(request, phone, null, null, null);
        presence.bindClientContext(clientCtx);
        try {
            InboxStamp stamp = service.inboxStamp(me);
            if (stamp != null) {
                Map<String, ConversationPresence.Activity> activity = presence.refresh(me, stamp.directPeers(), phone);
                Map<String, ConversationPresence.MemberPresence> details = presence.snapshot(me, stamp.directPeers());
                Map<String, List<cn.wayuwa.wao.service.ConversationTypingService.TyperDto>> typingByRoom =
                        typing == null ? Map.of() : typing.snapshotForMember(me);
                String etag = quotedHashEtag("inbox-v2:" + me + ":" + stamp.token() + ":" + presenceSignature(activity, details)
                        + typingSignature(typingByRoom));
                if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
                    ResponseEntity.BodyBuilder notModified = ResponseEntity.status(HttpStatus.NOT_MODIFIED).eTag(etag);
                    applyCacheControl(request, notModified, cacheControl);
                    return notModified.build();
                }
                Inbox inbox = service.inbox(me).withPresence(activity, details).withTyping(typingByRoom);
                ResponseEntity.BodyBuilder ok = ResponseEntity.ok().eTag(etag);
                applyCacheControl(request, ok, cacheControl);
                return ok.body(ApiResponse.ok(inbox));
            }
            Inbox raw = service.inbox(me);
            Map<String, ConversationPresence.Activity> activity = presence.refresh(me, raw, phone);
            List<String> directPeers = directPeerIds(me, raw);
            Map<String, ConversationPresence.MemberPresence> details = presence.snapshot(me, directPeers);
            Set<String> roomIds = raw.rooms() == null ? Set.of() : raw.rooms().stream()
                    .map(cn.wayuwa.wao.mapper.ConversationMapper.Room::id)
                    .collect(java.util.stream.Collectors.toSet());
            Map<String, List<cn.wayuwa.wao.service.ConversationTypingService.TyperDto>> typingByRoom =
                    typing == null ? Map.of() : typing.snapshotForMember(me, roomIds);
            Inbox inbox = raw.withPresence(activity, details).withTyping(typingByRoom);
            String etag = quotedHashEtag("inbox-v2-fallback:" + me + ":" + inbox.rooms() + ":" + inbox.people()
                    + ":" + inbox.calls() + ":" + inbox.latestClientVersion() + ":" + inbox.urgent()
                    + ":" + inbox.threads()
                    + ":" + presenceSignature(activity, details) + typingSignature(typingByRoom));
            if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
                ResponseEntity.BodyBuilder notModified = ResponseEntity.status(HttpStatus.NOT_MODIFIED).eTag(etag);
                applyCacheControl(request, notModified, cacheControl);
                return notModified.build();
            }
            ResponseEntity.BodyBuilder ok = ResponseEntity.ok().eTag(etag);
            applyCacheControl(request, ok, cacheControl);
            return ok.body(ApiResponse.ok(inbox));
        } finally {
            presence.clearClientContext();
        }
    }

    private static List<String> directPeerIds(String me, Inbox inbox) {
        if (inbox == null || inbox.rooms() == null || inbox.people() == null) return List.of();
        Set<String> direct = inbox.rooms().stream()
                .filter(cn.wayuwa.wao.mapper.ConversationMapper.Room::direct)
                .map(cn.wayuwa.wao.mapper.ConversationMapper.Room::id)
                .collect(java.util.stream.Collectors.toSet());
        return inbox.people().stream()
                .filter(p -> direct.contains(p.roomId()))
                .map(cn.wayuwa.wao.mapper.ConversationMapper.Person::memberId)
                .filter(id -> id != null && !me.equals(id))
                .distinct()
                .toList();
    }

    private static String presenceSignature(Map<String, ConversationPresence.Activity> activity,
            Map<String, ConversationPresence.MemberPresence> details) {
        StringBuilder sb = new StringBuilder();
        if (activity != null && !activity.isEmpty()) {
            sb.append(new TreeMap<>(activity));
        }
        if (details != null && !details.isEmpty()) {
            sb.append('#');
            for (var entry : new TreeMap<>(details).entrySet()) {
                sb.append(entry.getKey()).append('=').append(ConversationPresence.visibleSignature(entry.getValue())).append(';');
            }
        }
        return sb.toString();
    }

    private static String typingSignature(
            Map<String, List<cn.wayuwa.wao.service.ConversationTypingService.TyperDto>> typingByRoom) {
        if (typingByRoom == null || typingByRoom.isEmpty()) return "";
        StringBuilder sb = new StringBuilder("#typing:");
        for (var entry : new TreeMap<>(typingByRoom).entrySet()) {
            sb.append(entry.getKey()).append('=');
            for (var typer : entry.getValue()) {
                sb.append(typer.memberId()).append(':').append(typer.expiresAt()).append(',');
            }
            sb.append(';');
        }
        return sb.toString();
    }

    @PostMapping("/{id}/typing")
    public ApiResponse<cn.wayuwa.wao.service.ConversationTypingService.TypingStatusResponse> updateTyping(
            HttpServletRequest request,
            @PathVariable String id,
            @RequestBody(required = false) cn.wayuwa.wao.service.ConversationTypingService.TypingRequest input) {
        String me = authenticatedMember(request);
        if (typing == null) {
            return ApiResponse.ok(new cn.wayuwa.wao.service.ConversationTypingService.TypingStatusResponse(id, false, 0L));
        }
        return ApiResponse.ok(typing.updateTyping(me, id, input));
    }

    @GetMapping("/{id}/typing")
    public ApiResponse<cn.wayuwa.wao.service.ConversationTypingService.RoomTypingResponse> getTyping(
            HttpServletRequest request,
            @PathVariable String id) {
        String me = authenticatedMember(request);
        if (typing == null) {
            return ApiResponse.ok(new cn.wayuwa.wao.service.ConversationTypingService.RoomTypingResponse(id, List.of()));
        }
        return ApiResponse.ok(typing.getRoomTyping(me, id));
    }

    @PostMapping("/{id}/water")
    public ApiResponse<Long> recordWater(HttpServletRequest request, @PathVariable String id, @RequestBody WaterRecord input) {
        return ApiResponse.ok(service.recordWater(authenticatedMember(request), id, input));
    }

    @PostMapping("/{id}/meditate")
    public ApiResponse<MeditateCheckInResult> recordMeditate(HttpServletRequest request, @PathVariable String id,
            @RequestBody MeditateRecord input) {
        return ApiResponse.ok(service.recordMeditate(authenticatedMember(request), id, input));
    }

    @PostMapping("/{id}/ready")
    public ApiResponse<Long> recordReady(HttpServletRequest request, @PathVariable String id, @RequestBody ReadyRecord input) {
        return ApiResponse.ok(service.recordReady(authenticatedMember(request), id, input));
    }

    @PostMapping("/{id}/offline")
    public ApiResponse<Long> recordOffline(HttpServletRequest request, @PathVariable String id, @RequestBody OfflineRecord input) {
        return ApiResponse.ok(service.recordOffline(authenticatedMember(request), id, input));
    }

    @GetMapping("/filters/{group}")
    public ApiResponse<List<String>> filteredRooms(HttpServletRequest request, @PathVariable String group) {
        return ApiResponse.ok(service.filteredRooms(actor(request), group));
    }

    @PostMapping
    public ApiResponse<String> create(HttpServletRequest request, @RequestBody Create input) {
        return ApiResponse.ok(service.create(actor(request), input));
    }

    @PostMapping("/self")
    public ApiResponse<String> ensureSelf(HttpServletRequest request) {
        return ApiResponse.ok(service.ensureSelfConversation(actor(request)));
    }

    @DeleteMapping("/{id}")
    public ApiResponse<Void> dissolve(HttpServletRequest request, @PathVariable String id) {
        service.dissolve(actor(request), id);
        return ApiResponse.ok(null);
    }

    @PatchMapping("/{id}/organization")
    public ApiResponse<Void> organize(HttpServletRequest request, @PathVariable String id, @RequestBody Organization input) {
        service.organize(actor(request), id, input);
        return ApiResponse.ok(null);
    }

    @GetMapping("/{id}/tabs")
    public ApiResponse<GroupInfo> tabs(HttpServletRequest request,@PathVariable String id) {
        return ApiResponse.ok(service.groupInfo(actor(request),id));
    }
    public record Announcement(String text) {}
    @PutMapping("/{id}/announcement")
    public ApiResponse<Void> announcement(HttpServletRequest request,@PathVariable String id,@RequestBody Announcement input) {
        service.announcement(actor(request),id,input.text()); return ApiResponse.ok(null);
    }
    @PostMapping("/{id}/links")
    public ApiResponse<Void> addLink(HttpServletRequest request,@PathVariable String id,@RequestBody cn.wayuwa.wao.mapper.ConversationMapper.GroupLink link) {
        service.addLink(actor(request),id,link); return ApiResponse.ok(null);
    }
    @DeleteMapping("/{id}/links/{link}")
    public ApiResponse<Void> removeLink(HttpServletRequest request,@PathVariable String id,@PathVariable String link) {
        service.removeLink(actor(request),id,link); return ApiResponse.ok(null);
    }
    @GetMapping("/{id}/entries")
    public ApiResponse<List<cn.wayuwa.wao.mapper.ConversationMapper.Entry>> entries(HttpServletRequest request,@PathVariable String id,
        @RequestParam boolean pins,@RequestParam(defaultValue="9223372036854775807") long before) {
        return ApiResponse.ok(service.entries(actor(request),id,pins,before));
    }
    @PutMapping("/{id}/pins/{seq}")
    public ApiResponse<Void> pin(HttpServletRequest request,@PathVariable String id,@PathVariable long seq,@RequestParam boolean pinned) {
        service.pinMessage(actor(request),id,seq,pinned); return ApiResponse.ok(null);
    }

    @PutMapping("/{id}/profile")
    public ApiResponse<Void> profile(HttpServletRequest r,@PathVariable String id,@RequestBody Profile input) {
        service.groupProfile(actor(r),id,input); return ApiResponse.ok(null);
    }
    @PutMapping("/{id}/members/{member}/admin")
    public ApiResponse<Void> setGroupAdmin(HttpServletRequest request, @PathVariable String id,
                                           @PathVariable String member, @RequestParam boolean enabled) {
        service.setGroupAdmin(actor(request), id, member, enabled);
        return ApiResponse.ok(null);
    }

    @PostMapping("/{id}/members/remove")
    public ApiResponse<Void> removeMembers(HttpServletRequest r,@PathVariable String id,@RequestBody List<String> members) {
        service.removeMembers(actor(r),id,members); return ApiResponse.ok(null);
    }
    @GetMapping({"/{id}/profile/avatar","/{id}/bots/{bot}/avatar"})
    public ResponseEntity<byte[]> profileImage(HttpServletRequest r,@PathVariable String id,@PathVariable(required=false) String bot) {
        String me = actor(r);
        Long currentVersion = service.profileAvatarVersion(me, id, bot);
        String scope = bot == null ? "room-avatar:" + id : "bot-avatar:" + id + ":" + bot;
        return avatarResponse(r, scope, currentVersion, () -> service.profileAvatar(me, id, bot));
    }

    private ResponseEntity<byte[]> avatarResponse(HttpServletRequest request, String scope, Long currentVersion,
            java.util.function.Supplier<byte[]> payloadSupplier) {
        Long requestedVersion = parseOptionalPositiveLong(request.getParameter("v"));
        String ifNoneMatch = request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (currentVersion != null && currentVersion > 0) {
            String etag = quotedHashEtag(scope + ":v" + currentVersion);
            CacheControl cacheControl = requestedVersion != null && requestedVersion.equals(currentVersion)
                    ? CacheControl.maxAge(VERSIONED_AVATAR_MAX_AGE).cachePrivate()
                    : CacheControl.noCache().cachePrivate();
            if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
                ResponseEntity.BodyBuilder notModified = ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                        .eTag(etag)
                        .header("X-Content-Type-Options", "nosniff");
                applyCacheControl(request, notModified, cacheControl);
                return notModified.build();
            }
            byte[] png = payloadSupplier.get();
            ResponseEntity.BodyBuilder ok = ResponseEntity.ok()
                    .contentType(MediaType.IMAGE_PNG)
                    .eTag(etag)
                    .header("X-Content-Type-Options", "nosniff");
            applyCacheControl(request, ok, cacheControl);
            return ok.body(png);
        }
        byte[] png = payloadSupplier.get();
        String etag = quotedHashEtag(scope + ":sha:" + sha256Hex(png));
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            ResponseEntity.BodyBuilder notModified = ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .eTag(etag)
                    .header("X-Content-Type-Options", "nosniff");
            applyCacheControl(request, notModified, cacheControl);
            return notModified.build();
        }
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok()
                .contentType(MediaType.IMAGE_PNG)
                .eTag(etag)
                .header("X-Content-Type-Options", "nosniff");
        applyCacheControl(request, ok, cacheControl);
        return ok.body(png);
    }

    private static Long parseOptionalPositiveLong(String raw) {
        if (raw == null || raw.isBlank()) return null;
        try {
            long value = Long.parseLong(raw.trim());
            return value > 0 ? value : null;
        } catch (NumberFormatException ignored) {
            return null;
        }
    }
    @PutMapping("/{id}/bots/{bot}")
    public ApiResponse<Bot> botProfile(HttpServletRequest r,@PathVariable String id,@PathVariable String bot,@RequestBody Profile input) {
        return ApiResponse.ok(service.updateBot(actor(r),id,bot,input));
    }
    @GetMapping("/{id}/bots/{bot}")
    public ApiResponse<NewBot> botDetail(HttpServletRequest r,@PathVariable String id,@PathVariable String bot) {
        return ApiResponse.ok(service.botDetail(actor(r),id,bot));
    }
    @PostMapping("/{id}/bots/{bot}/reset")
    public ApiResponse<NewBot> resetBot(HttpServletRequest r,@PathVariable String id,@PathVariable String bot) {
        return ApiResponse.ok(service.resetBot(actor(r),id,bot));
    }
    @GetMapping("/{id}/bots")
    public ApiResponse<List<Bot>> bots(HttpServletRequest request, @PathVariable String id) {
        return ApiResponse.ok(service.bots(actor(request), id));
    }
    @PostMapping("/{id}/bots")
    public ApiResponse<CreatedBot> addBot(HttpServletRequest request, @PathVariable String id, @RequestBody Profile input) {
        return ApiResponse.ok(service.createBot(actor(request), id, input));
    }
    @DeleteMapping("/{id}/bots/{bot}")
    public ApiResponse<Void> removeBot(HttpServletRequest request, @PathVariable String id, @PathVariable String bot) {
        service.removeBot(actor(request), id, bot);
        return ApiResponse.ok(null);
    }

    @PatchMapping("/{id}")
    public ApiResponse<Void> settings(HttpServletRequest request, @PathVariable String id, @RequestBody Settings input) {
        service.settings(actor(request), id, input);
        return ApiResponse.ok(null);
    }

    @GetMapping("/{id}/messages/{seq}/task-comment")
    public ApiResponse<TaskService.CommentPreview> taskComment(HttpServletRequest request,
            @PathVariable String id, @PathVariable long seq) {
        String member = actor(request);
        return ApiResponse.ok(tasks.previewComment(service.taskCommentSource(member, id, seq), member));
    }

    @GetMapping("/{id}/messages")
    public ResponseEntity<ApiResponse<Page>> page(HttpServletRequest request, @PathVariable String id,
            @RequestParam(defaultValue = "9223372036854775807") long before,
            @RequestParam(defaultValue = "") String query) {
        String me = actor(request);
        String ifNoneMatch = request.getHeader(HttpHeaders.IF_NONE_MATCH);
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();
        String stamp = service.pageStamp(me, id, before, query);
        if (stamp != null) {
            String etag = quotedHashEtag("page-v2:" + stamp);
            if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
                ResponseEntity.BodyBuilder notModified = ResponseEntity.status(HttpStatus.NOT_MODIFIED).eTag(etag);
                applyCacheControl(request, notModified, cacheControl);
                return notModified.build();
            }
            Page page = service.page(me, id, before, query);
            ResponseEntity.BodyBuilder ok = ResponseEntity.ok().eTag(etag);
            applyCacheControl(request, ok, cacheControl);
            return ok.body(ApiResponse.ok(page));
        }
        Page page = service.page(me, id, before, query);
        String etag = quotedHashEtag("page-v2-fallback:" + me + ":" + id + ":" + before + ":" + query + ":" + page);
        if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            ResponseEntity.BodyBuilder notModified = ResponseEntity.status(HttpStatus.NOT_MODIFIED).eTag(etag);
            applyCacheControl(request, notModified, cacheControl);
            return notModified.build();
        }
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok().eTag(etag);
        applyCacheControl(request, ok, cacheControl);
        return ok.body(ApiResponse.ok(page));
    }

    @GetMapping("/{id}/threads/{rootSeq}/messages")
    public ApiResponse<cn.wayuwa.wao.dto.ChatBranchDtos.ThreadPage> threadMessages(
            HttpServletRequest request,
            @PathVariable String id,
            @PathVariable long rootSeq,
            @RequestParam(required = false) Long before,
            @RequestParam(defaultValue = "50") int limit) {
        return ApiResponse.ok(service.threadMessages(actor(request), id, rootSeq, before, limit));
    }

    @PutMapping("/{id}/threads/{rootSeq}/read/{seq}")
    public ApiResponse<Void> readThread(
            HttpServletRequest request,
            @PathVariable String id,
            @PathVariable long rootSeq,
            @PathVariable long seq) {
        service.readThread(actor(request), id, rootSeq, seq);
        return ApiResponse.ok(null);
    }

    @PatchMapping("/{id}/threads/{rootSeq}/organization")
    public ApiResponse<Void> organizeThread(
            HttpServletRequest request,
            @PathVariable String id,
            @PathVariable long rootSeq,
            @RequestBody(required = false) cn.wayuwa.wao.dto.ChatBranchDtos.ThreadOrganizationRequest input) {
        service.organizeThread(actor(request), id, rootSeq, input);
        return ApiResponse.ok(null);
    }

    @PatchMapping("/{id}/threads/{rootSeq}/meta")
    public ApiResponse<Void> updateThreadMeta(
            HttpServletRequest request,
            @PathVariable String id,
            @PathVariable long rootSeq,
            @RequestBody(required = false) cn.wayuwa.wao.dto.ChatBranchDtos.ThreadMetaRequest input) {
        service.updateThreadMeta(actor(request), id, rootSeq, input);
        return ApiResponse.ok(null);
    }

    @PostMapping("/{id}/messages")
    public ApiResponse<Long> send(HttpServletRequest request, @PathVariable String id, @RequestBody Send input) {
        return ApiResponse.ok(service.send(actor(request), id, input, (Upload) null));
    }

    ApiResponse<Long> upload(HttpServletRequest request, String id,
            List<MultipartFile> files, String nonce, String body, Long reply,
            String richBody, List<String> urgentRecipients) throws IOException {
        return upload(request, id, files, nonce, body, reply, richBody, urgentRecipients, null, null, null, null, null);
    }

    @PostMapping("/{id}/files")
    public ApiResponse<Long> upload(HttpServletRequest request, @PathVariable String id,
            @RequestParam("file") List<MultipartFile> files, @RequestParam String nonce,
            @RequestParam(defaultValue = "") String body, @RequestParam(required = false) Long reply,
            @RequestParam(required = false) String richBody,
            @RequestParam(required = false) List<String> urgentRecipients,
            @RequestParam(required = false) Long threadRootSeq,
            @RequestParam(required = false) String autoContinueTarget,
            @RequestParam(required = false) String autoContinueTwinBotId,
            @RequestParam(required = false) Boolean alsoSendToMain,
            @RequestParam(required = false) Boolean includeRecentContext) throws IOException {
        String me = actor(request);
        List<Upload> uploads = readUploads(files);
        return ApiResponse.ok(service.send(
                me,
                id,
                new Send(nonce, body, reply, richBody, urgentRecipients,
                        threadRootSeq, autoContinueTarget, autoContinueTwinBotId,
                        alsoSendToMain, includeRecentContext),
                uploads));
    }

    @PostMapping("/{id}/messages/{seq}/images")
    public ApiResponse<Void> addImages(HttpServletRequest request, @PathVariable String id, @PathVariable long seq,
            @RequestParam int revision, @RequestParam(defaultValue = "") String body,
            @RequestParam String richBody,
            @RequestParam(required = false) List<Integer> removeAttachments,
            @RequestParam("file") List<MultipartFile> files) throws IOException {
        service.change(actor(request), id, seq, new Change(revision, body, false, richBody, removeAttachments), readUploads(files));
        return ApiResponse.ok(null);
    }

    private static List<Upload> readUploads(List<MultipartFile> files) throws IOException {
        if (files == null || files.isEmpty() || files.size() > 20)
            throw new BadRequestException("请上传 1 至 20 个附件");
        long totalSize = 0;
        List<Upload> uploads = new ArrayList<>(files.size());
        for (MultipartFile file : files) {
            if (file == null || file.isEmpty() || file.getSize() > 20L * 1024 * 1024)
                throw new BadRequestException("请上传非空且不超过 20 MB 的附件");
            totalSize += file.getSize();
            if (totalSize > 60L * 1024 * 1024)
                throw new BadRequestException("单条消息附件总大小不能超过 60 MB");
            String name = Objects.toString(file.getOriginalFilename(), "").replaceAll("[\\p{Cntrl}/\\\\]", "_").strip();
            if (name.isEmpty() || name.length() > 255) throw new BadRequestException("请检查附件名称");
            String type = Objects.toString(file.getContentType(), "").split(";", 2)[0].strip();
            if (!Set.of("image/png", "image/jpeg", "image/gif", "image/webp", "video/mp4", "video/quicktime",
                    "video/webm", "video/x-m4v", "video/ogg", "audio/webm", "audio/mp4",
                    "audio/ogg", "audio/mpeg").contains(type)) type = MediaType.APPLICATION_OCTET_STREAM_VALUE;
            uploads.add(new Upload(name, type, file.getBytes()));
        }
        return uploads;
    }

    @GetMapping("/{id}/files/{seq}")
    public ResponseEntity<Resource> download(HttpServletRequest request, @PathVariable String id, @PathVariable long seq,
            @RequestParam(defaultValue = "false") boolean preview) {
        return downloadResponse(request, actor(request), id, seq, 0, preview);
    }

    @GetMapping("/{id}/files/{seq}/{idx}")
    public ResponseEntity<Resource> downloadExtra(
            HttpServletRequest request, @PathVariable String id, @PathVariable long seq, @PathVariable int idx,
            @RequestParam(defaultValue = "false") boolean preview) {
        return downloadResponse(request, actor(request), id, seq, idx, preview);
    }

    private ResponseEntity<Resource> downloadResponse(HttpServletRequest request, String me, String roomId,
            long seq, int idx, boolean preview) {
        // 先完成会话成员/可见边界/撤回校验，仅查轻量元数据而不加载正文 BLOB。
        AttachmentInfo info = service.fileInfo(me, roomId, seq, idx);
        Binary fallbackBinary = null;
        if (info == null) {
            // 兼容仅 stub service.file(...) 的单元测试 mock。
            fallbackBinary = service.file(me, roomId, seq, idx);
            info = new AttachmentInfo(fallbackBinary.fileName(), fallbackBinary.mediaType(),
                    fallbackBinary.payload().length);
        }
        boolean previewEligible = preview && info.byteSize() > 96 * 1024
                && ("image/jpeg".equals(info.mediaType()) || "image/png".equals(info.mediaType()));
        boolean playableMedia = !previewEligible && HttpMediaHeaders.isPlayableMedia(info.mediaType(), info.fileName());
        MediaType resolvedMedia = playableMedia
                ? HttpMediaHeaders.resolvePlayableMediaType(info.mediaType(), info.fileName())
                : null;
        MediaType responseMediaType = resolvedMedia != null ? resolvedMedia : MediaType.parseMediaType(info.mediaType());
        String etag = quotedHashEtag("chat:" + roomId + ":" + seq + ":" + idx + ":" + info.mediaType()
                + ":" + info.byteSize() + (previewEligible ? ":preview:v1" : ":raw"));
        CacheControl cacheControl = CacheControl.noCache().cachePrivate();

        String rangeHeader = request.getHeader(HttpHeaders.RANGE);
        String ifRange = request.getHeader(HttpHeaders.IF_RANGE);
        boolean useRange = playableMedia && rangeHeader != null && !rangeHeader.isBlank()
                && (ifRange == null || ifRange.isBlank() || HttpMediaHeaders.matchesIfNoneMatch(ifRange, etag));

        String ifNoneMatch = request.getHeader(HttpHeaders.IF_NONE_MATCH);
        if (!useRange && HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
            ResponseEntity.BodyBuilder notModified = ResponseEntity.status(HttpStatus.NOT_MODIFIED)
                    .eTag(etag)
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Security-Policy", "default-src 'none'; sandbox");
            if (playableMedia) {
                notModified.header(HttpHeaders.ACCEPT_RANGES, "bytes");
            }
            applyCacheControl(request, notModified, cacheControl);
            return notModified.build();
        }

        if (previewEligible) {
            return previewAttachmentResponse(request, me, roomId, seq, idx, info, fallbackBinary, etag, cacheControl);
        }

        if (useRange) {
            long total = info.byteSize();
            HttpMediaHeaders.ByteRange range;
            try {
                range = HttpMediaHeaders.parseByteRange(rangeHeader, total);
            } catch (IllegalArgumentException ex) {
                ResponseEntity.BodyBuilder unsatisfiable = ResponseEntity.status(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                        .header(HttpHeaders.CONTENT_RANGE, "bytes */" + total)
                        .header(HttpHeaders.ACCEPT_RANGES, "bytes");
                applyCacheControl(request, unsatisfiable, CacheControl.noStore());
                return unsatisfiable.build();
            }
            Resource body = fallbackBinary != null
                    ? new ByteArrayResource(Arrays.copyOfRange(
                            fallbackBinary.payload(), Math.toIntExact(range.start()), Math.toIntExact(range.end() + 1)))
                    : new SizedInputStreamResource(
                            new ChunkedAttachmentInputStream(service, me, roomId, seq, idx, range.start(), range.end()),
                            range.length(), info.fileName());
            ResponseEntity.BodyBuilder partial = ResponseEntity.status(HttpStatus.PARTIAL_CONTENT)
                    .eTag(etag)
                    .header(HttpHeaders.ACCEPT_RANGES, "bytes")
                    .header(HttpHeaders.CONTENT_RANGE, range.contentRangeHeader())
                    .header("X-Content-Type-Options", "nosniff")
                    .header("Content-Security-Policy", "default-src 'none'; sandbox")
                    .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.inline()
                            .filename(info.fileName(), StandardCharsets.UTF_8).build().toString())
                    .contentType(responseMediaType)
                    .contentLength(range.length());
            applyCacheControl(request, partial, cacheControl);
            return partial.body(body);
        }

        Resource body;
        if (fallbackBinary != null) {
            body = new ByteArrayResource(fallbackBinary.payload());
        } else if (playableMedia || info.byteSize() > DIRECT_READ_MAX_BYTES) {
            body = info.byteSize() == 0
                    ? new ByteArrayResource(new byte[0])
                    : new SizedInputStreamResource(
                            new ChunkedAttachmentInputStream(service, me, roomId, seq, idx, 0, info.byteSize() - 1),
                            info.byteSize(), info.fileName());
        } else {
            body = new ByteArrayResource(service.file(me, roomId, seq, idx).payload());
        }

        boolean inlineMedia = playableMedia && "true".equalsIgnoreCase(request.getParameter("inline"));
        ContentDisposition disposition = (inlineMedia ? ContentDisposition.inline() : ContentDisposition.attachment())
                .filename(info.fileName(), StandardCharsets.UTF_8).build();
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok()
                .eTag(etag)
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .header(HttpHeaders.CONTENT_DISPOSITION, disposition.toString())
                .contentType(responseMediaType)
                .contentLength(info.byteSize());
        if (playableMedia) {
            ok.header(HttpHeaders.ACCEPT_RANGES, "bytes");
        }
        applyCacheControl(request, ok, cacheControl);
        return ok.body(body);
    }

    private ResponseEntity<Resource> previewAttachmentResponse(HttpServletRequest request, String me, String roomId,
            long seq, int idx, AttachmentInfo info, Binary fallbackBinary, String etag, CacheControl cacheControl) {
        // Generate only after the membership/recall check, outside the database transaction.
        ImagePreviewCache cache = previewCache();
        ImagePreviewCache.Key key = ImagePreviewCache.Key.chatAttachment(roomId, seq, idx, info.mediaType(), info.byteSize());
        ImageService.Preview preview = cache.get(key);
        if (preview == null) {
            synchronized (previewLocks[Math.floorMod(key.hashCode(), previewLocks.length)]) {
                preview = cache.get(key);
                if (preview == null) {
                    Binary file = fallbackBinary != null ? fallbackBinary : service.file(me, roomId, seq, idx);
                    ImageService.Preview generated = ResourceImagePreview.create(file.mediaType(), file.payload());
                    preview = generated.content().length < file.payload().length
                            ? generated
                            : new ImageService.Preview(file.mediaType(), file.payload());
                    cache.put(key, preview);
                }
            }
        }
        boolean resized = preview.content().length < info.byteSize();
        String fileName = resized
                ? ("image/png".equals(preview.contentType()) ? "preview.png" : "preview.jpg")
                : info.fileName();
        ResponseEntity.BodyBuilder ok = ResponseEntity.ok()
                .eTag(etag)
                .header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                        .filename(fileName, StandardCharsets.UTF_8).build().toString())
                .contentType(MediaType.parseMediaType(preview.contentType()))
                .contentLength(preview.content().length);
        applyCacheControl(request, ok, cacheControl);
        return ok.body(new ByteArrayResource(preview.content()));
    }

    private static String quotedHashEtag(String input) {
        return "\"" + sha256Hex(input.getBytes(StandardCharsets.UTF_8)).substring(0, 32) + "\"";
    }

    private static String sha256Hex(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("SHA-256 unavailable", impossible);
        }
    }

    /** 按 1MB 分片从数据库按需拉取聊天附件字节区间，避免音视频播放与超大文件整文件入堆。 */
    private static final class ChunkedAttachmentInputStream extends InputStream {
        private final ConversationService service;
        private final String member;
        private final String roomId;
        private final long seq;
        private final int idx;
        private final long endInclusive;
        private long nextOffset;
        private byte[] buffer;
        private int bufferPos;

        ChunkedAttachmentInputStream(ConversationService service, String member, String roomId,
                long seq, int idx, long startInclusive, long endInclusive) {
            this.service = service;
            this.member = member;
            this.roomId = roomId;
            this.seq = seq;
            this.idx = idx;
            this.nextOffset = startInclusive;
            this.endInclusive = endInclusive;
        }

        @Override
        public int read() throws IOException {
            byte[] one = new byte[1];
            int n = read(one, 0, 1);
            return n == -1 ? -1 : (one[0] & 0xFF);
        }

        @Override
        public int read(byte[] dest, int off, int len) throws IOException {
            Objects.checkFromIndexSize(off, len, dest.length);
            if (len == 0) return 0;
            if (!ensureBuffer()) return -1;
            int copy = Math.min(len, buffer.length - bufferPos);
            System.arraycopy(buffer, bufferPos, dest, off, copy);
            bufferPos += copy;
            return copy;
        }

        private boolean ensureBuffer() throws IOException {
            if (buffer != null && bufferPos < buffer.length) return true;
            if (nextOffset > endInclusive) return false;
            int chunkSize = (int) Math.min(STREAM_CHUNK_BYTES, endInclusive - nextOffset + 1);
            byte[] fetched;
            try {
                fetched = service.fileChunk(member, roomId, seq, idx, nextOffset, chunkSize);
            } catch (RuntimeException ex) {
                throw new IOException("读取聊天附件分片失败", ex);
            }
            if (fetched == null || fetched.length == 0) {
                return false;
            }
            buffer = fetched;
            bufferPos = 0;
            nextOffset += fetched.length;
            return true;
        }
    }

    @PostMapping("/{id}/urgent/{seq}")
    public ApiResponse<Void> makeUrgent(HttpServletRequest request, @PathVariable String id,
            @PathVariable long seq, @RequestBody List<String> recipients) {
        service.makeUrgent(actor(request), id, seq, recipients);
        return ApiResponse.ok(null);
    }

    @PutMapping("/{id}/urgent/{seq}/ack")
    public ApiResponse<Void> acknowledgeUrgent(HttpServletRequest request, @PathVariable String id,
            @PathVariable long seq) {
        service.acknowledgeUrgent(actor(request), id, seq);
        return ApiResponse.ok(null);
    }

    @PutMapping("/{id}/read/{seq}")
    public ApiResponse<Void> read(HttpServletRequest request, @PathVariable String id, @PathVariable long seq) {
        service.read(actor(request), id, seq);
        return ApiResponse.ok(null);
    }

    @PatchMapping("/{id}/messages/{seq}")
    public ApiResponse<Void> change(HttpServletRequest request, @PathVariable String id, @PathVariable long seq,
                                    @RequestBody Change input) {
        service.change(actor(request), id, seq, input);
        return ApiResponse.ok(null);
    }

    public record DeleteMessagesRequest(List<Long> seqs) {}

    @PostMapping("/{id}/messages/delete")
    public ApiResponse<DeleteMessagesResult> deleteMessages(
            HttpServletRequest request, @PathVariable String id,
            @RequestBody(required = false) DeleteMessagesRequest input) {
        return ApiResponse.ok(service.deleteMessages(
                actor(request), id, input == null ? null : input.seqs()));
    }

    @DeleteMapping("/{id}/messages/{seq}")
    public ApiResponse<DeleteMessagesResult> deleteMessage(
            HttpServletRequest request, @PathVariable String id, @PathVariable long seq) {
        return ApiResponse.ok(service.deleteMessages(actor(request), id, List.of(seq)));
    }

    public record MaterializeImagesRequest(
            String target,
            List<cn.wayuwa.wao.service.ConversationImageMaterializeService.AttachmentRef> attachments) {}

    @PostMapping("/{id}/images/materialize")
    public ApiResponse<List<cn.wayuwa.wao.service.ConversationImageMaterializeService.MaterializedImage>> materializeImages(
            HttpServletRequest request, @PathVariable String id,
            @RequestBody MaterializeImagesRequest input) {
        if (imageMaterializer == null) throw new IllegalStateException("聊天图片转存服务未初始化");
        String me = actor(request);
        return ApiResponse.ok(imageMaterializer.materialize(
                me, id, input == null ? null : input.target(), input == null ? null : input.attachments()));
    }

    public record RecordConversionRequest(String kind, String targetId, String status, Map<String, Object> meta) {}
    public record BatchConversionRequest(List<Long> seqs, String kind, String targetId, String status, Map<String, Object> meta) {}
    public record UpdateConversionRequest(String status, Map<String, Object> meta) {}
    public record ConversionReceiptRequest(
            String status,
            String summary,
            String errorCode,
            Boolean autoNotify,
            String prUrl,
            Integer botItem,
            String source) {
        public ConversionReceiptRequest(String status, String summary, String errorCode) {
            this(status, summary, errorCode, null, null, null, null);
        }
    }

    private cn.wayuwa.wao.service.ConversationConversionService requireConversions() {
        if (conversions == null) throw new IllegalStateException("转存标识服务未初始化");
        return conversions;
    }

    @GetMapping("/{id}/conversions")
    public ApiResponse<List<cn.wayuwa.wao.dto.MessageConversionDto>> listConversions(
            HttpServletRequest request, @PathVariable String id,
            @RequestParam(defaultValue = "") String seqs) {
        String me = actor(request);
        List<Long> parsed = new ArrayList<>();
        if (seqs != null && !seqs.isBlank()) {
            for (String token : seqs.split(",")) {
                String trimmed = token.trim();
                if (trimmed.isEmpty()) continue;
                try {
                    long seq = Long.parseLong(trimmed);
                    if (seq > 0) parsed.add(seq);
                } catch (NumberFormatException ignored) {
                    throw new BadRequestException("消息序号无效");
                }
            }
        }
        return ApiResponse.ok(requireConversions().listForSeqs(me, id, parsed));
    }

    @PostMapping("/{id}/messages/{seq}/conversions")
    public ApiResponse<List<cn.wayuwa.wao.dto.MessageConversionDto>> recordConversion(
            HttpServletRequest request, @PathVariable String id, @PathVariable long seq,
            @RequestBody RecordConversionRequest input) {
        String me = actor(request);
        return ApiResponse.ok(requireConversions().record(
                me, id, seq, input.kind(), input.targetId(), input.status(), input.meta()));
    }

    @PostMapping("/{id}/conversions/batch")
    public ApiResponse<List<cn.wayuwa.wao.dto.MessageConversionDto>> recordConversionsBatch(
            HttpServletRequest request, @PathVariable String id,
            @RequestBody BatchConversionRequest input) {
        String me = actor(request);
        return ApiResponse.ok(requireConversions().recordBatch(
                me, id, input.seqs(), input.kind(), input.targetId(), input.status(), input.meta()));
    }

    @PatchMapping("/{id}/messages/{seq}/conversions/{conversionId}")
    public ApiResponse<cn.wayuwa.wao.dto.MessageConversionDto> updateConversion(
            HttpServletRequest request, @PathVariable String id, @PathVariable long seq,
            @PathVariable String conversionId, @RequestBody UpdateConversionRequest input) {
        String me = actor(request);
        return ApiResponse.ok(requireConversions().update(
                me, id, seq, conversionId, input.status(), input.meta()));
    }

    @PostMapping("/{id}/messages/{seq}/conversions/{conversionId}/receipt")
    public ApiResponse<cn.wayuwa.wao.dto.MessageConversionDto> receiptConversion(
            HttpServletRequest request, @PathVariable String id, @PathVariable long seq,
            @PathVariable String conversionId, @RequestBody ConversionReceiptRequest input) {
        String me = actor(request);
        return ApiResponse.ok(requireConversions().receipt(
                me, id, seq, conversionId,
                input == null ? null : input.status(),
                input == null ? null : input.summary(),
                input == null ? null : input.errorCode(),
                input == null ? null : input.autoNotify(),
                input == null ? null : input.prUrl(),
                input == null ? null : input.botItem(),
                input == null ? null : input.source()));
    }

    @DeleteMapping("/{id}/messages/{seq}/conversions/{conversionId}")
    public ApiResponse<Void> deleteConversion(
            HttpServletRequest request, @PathVariable String id, @PathVariable long seq,
            @PathVariable String conversionId,
            @RequestParam(defaultValue = "false") boolean deleteTarget) {
        String me = actor(request);
        if (deleteTarget) {
            cancelConversionWithTarget(me, id, seq, conversionId);
        } else {
            requireConversions().revoke(me, id, seq, conversionId);
        }
        return ApiResponse.ok(null);
    }

    private void cancelConversionWithTarget(String me, String roomId, long seq, String conversionId) {
        cn.wayuwa.wao.service.ConversationConversionService.CancelTarget target =
                requireConversions().revokeForCancel(me, roomId, seq, conversionId);
        if (target == null) return;
        try {
            if ("note".equals(target.kind())) {
                if (knowledge != null) {
                    cn.wayuwa.wao.service.KnowledgeAccessService.asMember(me, () -> {
                        knowledge.deleteDoc(target.targetId(), me);
                        return null;
                    });
                }
            } else if ("todo".equals(target.kind()) || "task".equals(target.kind())) {
                if (tasks != null) {
                    tasks.delete(target.targetId(), me);
                }
            }
        } catch (NotFoundException ignored) {
            /* 目标待办或小记已被手工删除时幂等成功，顺滑解除消息侧徽标 */
        }
    }

    private cn.wayuwa.wao.service.ChatAskAiService requireChatAskAi() {
        if (chatAskAi == null) throw new IllegalStateException("聊天 AI 问答服务未初始化");
        return chatAskAi;
    }

    @PostMapping("/{id}/messages/{seq}/ask-ai")
    public ApiResponse<cn.wayuwa.wao.dto.ChatAskAiDtos.AskAiResponse> askAi(
            HttpServletRequest request, @PathVariable String id, @PathVariable long seq,
            @RequestBody cn.wayuwa.wao.dto.ChatAskAiDtos.AskAiRequest input) {
        return ApiResponse.ok(requireChatAskAi().ask(actor(request), id, seq, input));
    }

    @PostMapping("/{id}/ai-asks/{askId}/retry")
    public ApiResponse<cn.wayuwa.wao.dto.ChatAskAiDtos.AskAiResponse> retryAiAsk(
            HttpServletRequest request, @PathVariable String id, @PathVariable String askId,
            @RequestBody(required = false) cn.wayuwa.wao.dto.ChatAskAiDtos.RetryAiAskRequest input) {
        return ApiResponse.ok(requireChatAskAi().retry(
                actor(request), id, askId,
                input == null ? null : input.model(),
                input == null ? null : input.agent()));
    }

    @PostMapping("/{id}/ai-asks/{askId}/cancel")
    public ApiResponse<cn.wayuwa.wao.dto.ChatAskAiDtos.AiAskDto> cancelAiAsk(
            HttpServletRequest request, @PathVariable String id, @PathVariable String askId) {
        return ApiResponse.ok(requireChatAskAi().cancel(actor(request), id, askId));
    }

    private cn.wayuwa.wao.service.GroupOrcaTwinService requireGroupOrcaTwins() {
        if (groupOrcaTwins == null) throw new IllegalStateException("群聊数字分身服务未初始化");
        return groupOrcaTwins;
    }

    @PostMapping("/{id}/orca-twins/dispatches/{dispatchId}/cancel")
    public ApiResponse<cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaDispatchDto> cancelGroupOrcaTwinDispatch(
            HttpServletRequest request, @PathVariable String id, @PathVariable String dispatchId) {
        return ApiResponse.ok(requireGroupOrcaTwins().cancelGroupDispatch(actor(request), id, dispatchId));
    }

    @PostMapping("/{id}/orca-twins/dispatches/{dispatchId}/retry")
    public ApiResponse<cn.wayuwa.wao.dto.OrcaRelayDtos.OrcaDispatchDto> retryGroupOrcaTwinDispatch(
            HttpServletRequest request, @PathVariable String id, @PathVariable String dispatchId) {
        return ApiResponse.ok(requireGroupOrcaTwins().retryGroupDispatch(actor(request), id, dispatchId));
    }

    @PutMapping("/{id}/messages/{seq}/reaction")
    public ApiResponse<Void> react(HttpServletRequest request, @PathVariable String id, @PathVariable long seq,
                                   @RequestParam(defaultValue = "") String emoji,
                                   @RequestParam(defaultValue = "true") boolean active) {
        service.react(actor(request), id, seq, emoji, active);
        return ApiResponse.ok(null);
    }

    @PostMapping("/{id}/call")
    public ApiResponse<ConversationCallService.Join> join(HttpServletRequest request, @PathVariable String id,
            @RequestParam boolean video) {
        return ApiResponse.ok(calls.join(actor(request), id, video));
    }

    @PutMapping("/{id}/call/{endpoint}")
    public ApiResponse<List<CallMapper.Peer>> poll(HttpServletRequest request, @PathVariable String id,
            @PathVariable String endpoint, @RequestBody(required = false) ConversationCallService.Signal signal) {
        return ApiResponse.ok(calls.poll(actor(request), id, endpoint, signal));
    }

    @DeleteMapping("/{id}/call/{endpoint}")
    public ApiResponse<Void> leave(HttpServletRequest request, @PathVariable String id, @PathVariable String endpoint) {
        calls.leave(actor(request), id, endpoint);
        return ApiResponse.ok(null);
    }

    public record Selection(long through, List<Long> sequences) {}

    @PostMapping("/{id}/summary")
    public ApiResponse<String> summary(HttpServletRequest request, @PathVariable String id, @RequestBody Selection input) {
        String me = actor(request);
        if (input.through() < 1 || input.through() == Long.MAX_VALUE || input.sequences() == null
                || input.sequences().isEmpty() || input.sequences().size() > 60)
            throw new BadRequestException("请选择同一页的消息");
        var page = service.page(me, id, input.through() + 1, "");
        Set<Long> selected = new HashSet<>(input.sequences());
        StringBuilder text = new StringBuilder();
        for (Message msg : page.messages()) {
            if (!msg.recalled() && selected.remove(msg.seq())) {
                text.append("[").append(msg.seq()).append("] ").append(msg.author()).append("：")
                        .append(msg.body()).append("\n");
            }
        }
        if (!selected.isEmpty()) throw new ConflictException("选择的消息已变化，请重新选择");
        if (text.length() > 24000) throw new BadRequestException("选中内容过长，请缩小整理范围");
        String result = ai.summarizeConversation(me, text.toString());
        if (!page.messages().equals(service.page(me, id, input.through() + 1, "").messages()))
            throw new ConflictException("整理期间消息已变化，请重新选择");
        return ApiResponse.ok(result);
    }
}
