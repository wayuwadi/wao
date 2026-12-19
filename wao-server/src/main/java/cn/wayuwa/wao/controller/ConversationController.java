package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.mapper.ConversationMapper.Bot;
import cn.wayuwa.wao.mapper.ConversationMapper.Binary;
import cn.wayuwa.wao.service.ResourceImagePreview;
import cn.wayuwa.wao.mapper.ConversationMapper.Message;
import cn.wayuwa.wao.service.AiAssistantService;
import cn.wayuwa.wao.mapper.CallMapper;
import cn.wayuwa.wao.service.ConversationCallService;
import cn.wayuwa.wao.service.ConversationPresence;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.*;
import cn.wayuwa.wao.service.TaskService;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.multipart.MultipartFile;

@RestController
@RequestMapping("/api/conversations")
public class ConversationController {
    private final ConversationService service;
    private final ConversationPresence presence;
    private final CurrentMember current;
    private final AiAssistantService ai;
    private final ConversationCallService calls;
    @org.springframework.beans.factory.annotation.Autowired
    private TaskService tasks;

    public ConversationController(ConversationService service, CurrentMember current, AiAssistantService ai,
                                  ConversationCallService calls, ConversationPresence presence) {
        this.presence = presence;
        this.calls = calls;
        this.service = service;
        this.current = current;
        this.ai = ai;
    }

    @ModelAttribute
    void preventCaching(jakarta.servlet.http.HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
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
        return ApiResponse.ok(presence.heartbeat(authenticatedMember(request), beat));
    }

    @PutMapping("/presence")
    public ApiResponse<ConversationPresence.Policy> sharePresence(HttpServletRequest request,
            @RequestBody ConversationPresence.Change change) {
        return ApiResponse.ok(presence.save(authenticatedMember(request), change));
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
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(MediaType.IMAGE_PNG)
            .header("X-Content-Type-Options","nosniff").body(service.avatar(actor(request),member));
    }

    @GetMapping("/contacts")
    public ApiResponse<List<cn.wayuwa.wao.dto.MemberDto>> contacts(HttpServletRequest request) {
        return ApiResponse.ok(service.contacts(actor(request)));
    }

    @GetMapping
    public ApiResponse<Inbox> list(HttpServletRequest request) {
        String me = actor(request);
        Inbox inbox = service.inbox(me);
        boolean phone = "ios".equals(request.getParameter("client"));
        return ApiResponse.ok(inbox.withPresence(presence.refresh(me, inbox, phone)));
    }

    @PostMapping("/{id}/water")
    public ApiResponse<Long> recordWater(HttpServletRequest request, @PathVariable String id, @RequestBody WaterRecord input) {
        return ApiResponse.ok(service.recordWater(authenticatedMember(request), id, input));
    }

    @GetMapping("/filters/{group}")
    public ApiResponse<List<String>> filteredRooms(HttpServletRequest request, @PathVariable String group) {
        return ApiResponse.ok(service.filteredRooms(actor(request), group));
    }

    @PostMapping
    public ApiResponse<String> create(HttpServletRequest request, @RequestBody Create input) {
        return ApiResponse.ok(service.create(actor(request), input));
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
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).contentType(MediaType.IMAGE_PNG)
            .header("X-Content-Type-Options","nosniff").body(service.profileAvatar(actor(r),id,bot));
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
    public ApiResponse<Page> page(HttpServletRequest request, @PathVariable String id,
            @RequestParam(defaultValue = "9223372036854775807") long before,
            @RequestParam(defaultValue = "") String query) {
        return ApiResponse.ok(service.page(actor(request), id, before, query));
    }

    @PostMapping("/{id}/messages")
    public ApiResponse<Long> send(HttpServletRequest request, @PathVariable String id, @RequestBody Send input) {
        return ApiResponse.ok(service.send(actor(request), id, input, (Upload) null));
    }

    @PostMapping("/{id}/files")
    public ApiResponse<Long> upload(HttpServletRequest request, @PathVariable String id,
            @RequestParam("file") List<MultipartFile> files, @RequestParam String nonce,
            @RequestParam(defaultValue = "") String body, @RequestParam(required = false) Long reply,
            @RequestParam(required = false) String richBody,
            @RequestParam(required = false) List<String> urgentRecipients) throws IOException {
        String me = actor(request);
        List<Upload> uploads = readUploads(files);
        return ApiResponse.ok(service.send(me, id, new Send(nonce, body, reply, richBody, urgentRecipients), uploads));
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
            if (!Set.of("image/png", "image/jpeg", "image/gif", "image/webp", "video/mp4", "audio/webm", "audio/mp4",
                    "audio/ogg", "audio/mpeg").contains(type)) type = MediaType.APPLICATION_OCTET_STREAM_VALUE;
            uploads.add(new Upload(name, type, file.getBytes()));
        }
        return uploads;
    }

    @GetMapping("/{id}/files/{seq}")
    public ResponseEntity<byte[]> download(HttpServletRequest request, @PathVariable String id, @PathVariable long seq,
            @RequestParam(defaultValue = "false") boolean preview) {
        return downloadResponse(service.file(actor(request), id, seq, 0), preview);
    }

    @GetMapping("/{id}/files/{seq}/{idx}")
    public ResponseEntity<byte[]> downloadExtra(
            HttpServletRequest request, @PathVariable String id, @PathVariable long seq, @PathVariable int idx,
            @RequestParam(defaultValue = "false") boolean preview) {
        return downloadResponse(service.file(actor(request), id, seq, idx), preview);
    }

    private ResponseEntity<byte[]> downloadResponse(Binary file, boolean preview) {
        // Generate only after the membership/recall check, outside the database transaction.
        if (preview && file.payload().length > 96 * 1024
                && ("image/jpeg".equals(file.mediaType()) || "image/png".equals(file.mediaType()))) {
            var result = ResourceImagePreview.create(file.mediaType(), file.payload());
            if (result.content().length < file.payload().length) {
                String name = "image/png".equals(result.contentType()) ? "preview.png" : "preview.jpg";
                file = new Binary(name, result.contentType(), result.content());
            }
        }
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                        .filename(file.fileName(), StandardCharsets.UTF_8).build().toString())
                .contentType(MediaType.parseMediaType(file.mediaType())).body(file.payload());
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
