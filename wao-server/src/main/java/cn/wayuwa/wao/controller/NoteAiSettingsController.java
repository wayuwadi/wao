package cn.wayuwa.wao.controller;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.service.NoteAiSettingsService;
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
/** 浏览器成员的小记 AI 原子配置接口。 */
@RestController
@RequestMapping("/api/docs/notes/ai-settings")
public class NoteAiSettingsController {
 private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

 private final NoteAiSettingsService settings; private final CurrentMember member;
 @Autowired(required = false)
 private ObjectMapper json;

 public NoteAiSettingsController(NoteAiSettingsService settings,CurrentMember member){this.settings=settings;this.member=member;}
 @GetMapping public ResponseEntity<ApiResponse<NoteAiSettingsService.View>> get(HttpServletRequest http){
  String memberId = member.id(http);
  return conditionalRead(http, "note-ai-settings:get:" + actorScope(http, memberId),
          settings.get(memberId));
 }
 @PutMapping public ApiResponse<NoteAiSettingsService.View> put(@RequestBody NoteAiSettingsService.Save request,HttpServletRequest http){return ApiResponse.ok(settings.save(member.id(http),request));}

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
