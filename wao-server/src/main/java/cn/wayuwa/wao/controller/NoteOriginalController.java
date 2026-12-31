package cn.wayuwa.wao.controller;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.NoteOriginalService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.util.StringUtils;
import org.springframework.web.bind.annotation.*;
/** 当前文档只读原文与私人保存前输入；通用 MCP 令牌不开放这些接口。 */
@RestController
@RequestMapping("/api/docs/notes")
public class NoteOriginalController {
 private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

 private final NoteOriginalService sources;private final CurrentMember member;
 @Autowired(required = false)
 private ObjectMapper json;

 public NoteOriginalController(NoteOriginalService sources,CurrentMember member){this.sources=sources;this.member=member;}
 @GetMapping("/{id}/originals") public ResponseEntity<ApiResponse<NoteOriginalService.Originals>> originals(@PathVariable String id,HttpServletRequest http){
  String memberId = member.id(http);
  return conditionalRead(http, "note-originals:list:" + actorScope(http, memberId) + ":" + id,
          sources.originals(memberId,id));
 }
 @GetMapping("/{id}/originals/{snapshot}") public ResponseEntity<ApiResponse<NoteOriginalService.Snapshot>> snapshot(@PathVariable String id,@PathVariable String snapshot,HttpServletRequest http){
  String memberId = member.id(http);
  return conditionalRead(http, "note-originals:snapshot:" + actorScope(http, memberId) + ":" + id + ":" + snapshot,
          sources.get(memberId,id,snapshot));
 }
 public record FrozenInput(String snapshotId,String overviewImageUrl) {}
 @PostMapping("/ai-inputs") public ApiResponse<FrozenInput> freeze(@RequestBody NoteOriginalService.Input input,HttpServletRequest http){String actor=member.id(http);String snapshot=sources.freeze(actor,input);return ApiResponse.ok(new FrozenInput(snapshot,sources.cover(actor,input.docId())));}
 @PostMapping("/ai-inputs/{request}/results") public ApiResponse<Void> result(@PathVariable String request,@RequestBody NoteOriginalService.DraftResult result,HttpServletRequest http){sources.draftResult(member.id(http),request,result);return ApiResponse.ok(null);}

 private String actorScope(HttpServletRequest request, String memberId) {
  String accountId = request == null ? null : member.accountId(request);
  if (StringUtils.hasText(accountId) || StringUtils.hasText(memberId)) {
   return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
  }
  return "anonymous";
 }

 private <T> ResponseEntity<ApiResponse<T>> conditionalRead(HttpServletRequest request, String scopeKey, T payload) {
  CacheControl cacheControl = CacheControl.noCache().cachePrivate();
  String etag = etagFor(scopeKey, payload);
  String ifNoneMatch = request == null ? null : request.getHeader(HttpHeaders.IF_NONE_MATCH);
  if (HttpMediaHeaders.matchesIfNoneMatch(ifNoneMatch, etag)) {
   return ResponseEntity.status(HttpStatus.NOT_MODIFIED)
           .cacheControl(cacheControl)
           .eTag(etag)
           .build();
  }
  return ResponseEntity.ok()
          .cacheControl(cacheControl)
          .eTag(etag)
          .body(ApiResponse.ok(payload));
 }

 private String etagFor(String scopeKey, Object payload) {
  ObjectMapper mapper = json != null ? json : FALLBACK_JSON;
  try {
   byte[] serialized = mapper.writeValueAsBytes(payload);
   byte[] prefix = (scopeKey + ":").getBytes(StandardCharsets.UTF_8);
   byte[] combined = new byte[prefix.length + serialized.length];
   System.arraycopy(prefix, 0, combined, 0, prefix.length);
   System.arraycopy(serialized, 0, combined, prefix.length, serialized.length);
   return HttpMediaHeaders.strongEtagFromBytes(combined);
  } catch (JsonProcessingException ex) {
   return HttpMediaHeaders.strongEtagFromText(scopeKey + ":" + payload);
  }
 }
}
