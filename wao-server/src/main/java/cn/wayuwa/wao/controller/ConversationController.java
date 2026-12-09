package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.mapper.ConversationMapper.Message;
import cn.wayuwa.wao.service.AiAssistantService;
import cn.wayuwa.wao.mapper.CallMapper;
import cn.wayuwa.wao.service.ConversationCallService;
import cn.wayuwa.wao.service.ConversationService;
import cn.wayuwa.wao.service.ConversationService.*;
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
    private final CurrentMember current;
    private final AiAssistantService ai;
    private final ConversationCallService calls;

    public ConversationController(ConversationService service, CurrentMember current, AiAssistantService ai,
                                  ConversationCallService calls) {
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
        String id = current.id(request);
        if (id == null) throw new UnauthorizedException("请先登录");
        return id;
    }

    @GetMapping("/contacts")
    public ApiResponse<List<cn.wayuwa.wao.dto.MemberDto>> contacts(HttpServletRequest request) {
        return ApiResponse.ok(service.contacts(actor(request)));
    }

    @GetMapping
    public ApiResponse<Inbox> list(HttpServletRequest request) {
        return ApiResponse.ok(service.inbox(actor(request)));
    }

    @PostMapping
    public ApiResponse<String> create(HttpServletRequest request, @RequestBody Create input) {
        return ApiResponse.ok(service.create(actor(request), input));
    }

    @PatchMapping("/{id}")
    public ApiResponse<Void> settings(HttpServletRequest request, @PathVariable String id, @RequestBody Settings input) {
        service.settings(actor(request), id, input);
        return ApiResponse.ok(null);
    }

    @GetMapping("/{id}/messages")
    public ApiResponse<Page> page(HttpServletRequest request, @PathVariable String id,
            @RequestParam(defaultValue = "9223372036854775807") long before,
            @RequestParam(defaultValue = "") String query) {
        return ApiResponse.ok(service.page(actor(request), id, before, query));
    }

    @PostMapping("/{id}/messages")
    public ApiResponse<Long> send(HttpServletRequest request, @PathVariable String id, @RequestBody Send input) {
        return ApiResponse.ok(service.send(actor(request), id, input, null));
    }

    @PostMapping("/{id}/files")
    public ApiResponse<Long> upload(HttpServletRequest request, @PathVariable String id,
            @RequestParam MultipartFile file, @RequestParam String nonce,
            @RequestParam(defaultValue = "") String body, @RequestParam(required = false) Long reply) throws IOException {
        String me = actor(request);
        if (file.isEmpty() || file.getSize() > 20L * 1024 * 1024)
            throw new BadRequestException("请上传非空且不超过 20 MB 的附件");
        String name = Objects.toString(file.getOriginalFilename(), "").replaceAll("[\\p{Cntrl}/\\\\]", "_").strip();
        if (name.isEmpty() || name.length() > 255) throw new BadRequestException("请检查附件名称");
        String type = Objects.toString(file.getContentType(), "").split(";", 2)[0].strip();
        if (!Set.of("image/png", "image/jpeg", "image/gif", "image/webp", "audio/webm", "audio/mp4",
                "audio/ogg", "audio/mpeg").contains(type)) type = MediaType.APPLICATION_OCTET_STREAM_VALUE;
        return ApiResponse.ok(service.send(me, id, new Send(nonce, body, reply), new Upload(name, type, file.getBytes())));
    }

    @GetMapping("/{id}/files/{seq}")
    public ResponseEntity<byte[]> download(HttpServletRequest request, @PathVariable String id, @PathVariable long seq) {
        var file = service.file(actor(request), id, seq);
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).header("X-Content-Type-Options", "nosniff")
                .header("Content-Security-Policy", "default-src 'none'; sandbox")
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.attachment()
                        .filename(file.fileName(), StandardCharsets.UTF_8).build().toString())
                .contentType(MediaType.parseMediaType(file.mediaType())).body(file.payload());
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
                                   @RequestParam(defaultValue = "") String emoji) {
        service.react(actor(request), id, seq, emoji);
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
