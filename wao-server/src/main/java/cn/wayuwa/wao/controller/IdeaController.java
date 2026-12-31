package cn.wayuwa.wao.controller;

import java.nio.charset.StandardCharsets;
import java.util.List;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.dto.IdeaDto;
import cn.wayuwa.wao.dto.ProjectDto;
import cn.wayuwa.wao.service.IdeaResearchService;
import cn.wayuwa.wao.service.IdeaService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

/** 团队共享点子库接口；第一版不提供公开分享端点。 */
@RestController
@RequestMapping("/api/ideas")
public class IdeaController {
    private static final ObjectMapper FALLBACK_JSON = new ObjectMapper().findAndRegisterModules();

    private final IdeaService ideas; private final IdeaResearchService research; private final CurrentMember current;
    @Autowired(required = false)
    private ObjectMapper json;

    public IdeaController(IdeaService ideas, IdeaResearchService research, CurrentMember current){this.ideas=ideas;this.research=research;this.current=current;}
    @GetMapping public ResponseEntity<ApiResponse<List<IdeaDto>>> list(HttpServletRequest h){return conditionalRead(h,"ideas:list:"+actorScope(h,current.idOr(h,"wg")),ideas.list());}
    @PostMapping public ApiResponse<IdeaDto> create(@Valid @RequestBody IdeaDto.CreateRequest req,HttpServletRequest h){return ApiResponse.ok(ideas.create(req,current.idOr(h,"wg")));}
    @GetMapping("/{id}") public ResponseEntity<ApiResponse<IdeaDto>> get(@PathVariable String id,HttpServletRequest h){return conditionalRead(h,"ideas:get:"+actorScope(h,current.idOr(h,"wg"))+":"+id,ideas.get(id));}
    @PatchMapping("/{id}") public ApiResponse<IdeaDto> patch(@PathVariable String id,@RequestBody IdeaDto.PatchRequest req,HttpServletRequest h){return ApiResponse.ok(ideas.patch(id,req,current.idOr(h,"wg")));}
    @PostMapping("/{id}/transition") public ApiResponse<IdeaDto> transition(@PathVariable String id,@Valid @RequestBody IdeaDto.TransitionRequest req,HttpServletRequest h){return ApiResponse.ok(ideas.transition(id,req,current.idOr(h,"wg")));}
    @PostMapping("/{id}/research-acceptance") public ApiResponse<IdeaDto> accept(@PathVariable String id,HttpServletRequest h){return ApiResponse.ok(ideas.acceptResearch(id,current.idOr(h,"wg")));}
    @GetMapping("/{id}/research-runs") public ResponseEntity<ApiResponse<List<IdeaDto.ResearchRun>>> researchRuns(@PathVariable String id,HttpServletRequest h){return conditionalRead(h,"ideas:research-runs:"+actorScope(h,current.idOr(h,"wg"))+":"+id,research.list(id));}
    @PostMapping("/{id}/research-runs") public ApiResponse<IdeaDto.ResearchRun> research(@PathVariable String id,HttpServletRequest h){return ApiResponse.ok(research.enqueue(id,current.idOr(h,"wg")));}
    @GetMapping("/{id}/artifacts") public ResponseEntity<ApiResponse<List<IdeaDto.Artifact>>> artifacts(@PathVariable String id,HttpServletRequest h){return conditionalRead(h,"ideas:artifacts:"+actorScope(h,current.idOr(h,"wg"))+":"+id,ideas.listArtifacts(id));}
    @PostMapping("/{id}/artifacts") public ApiResponse<IdeaDto.Artifact> artifact(@PathVariable String id,@Valid @RequestBody IdeaDto.ArtifactRequest req,HttpServletRequest h){return ApiResponse.ok(ideas.addArtifact(id,req,current.idOr(h,"wg")));}
    @PostMapping("/{id}/tasks") public ApiResponse<IdeaDto.TaskLink> task(@PathVariable String id,@RequestBody IdeaDto.TaskRequest req,HttpServletRequest h){return ApiResponse.ok(ideas.addTask(id,req,current.idOr(h,"wg")));}
    @PutMapping("/{id}/tasks/{taskId}") public ApiResponse<IdeaDto.TaskLink> link(@PathVariable String id,@PathVariable String taskId,HttpServletRequest h){return ApiResponse.ok(ideas.addTask(id,new IdeaDto.TaskRequest(taskId,null,null,null,null,true),current.idOr(h,"wg")));}
    @DeleteMapping("/{id}/tasks/{taskId}") public ApiResponse<Void> unlink(@PathVariable String id,@PathVariable String taskId){ideas.unlinkTask(id,taskId);return ApiResponse.ok(null);}
    @GetMapping("/{id}/iterations") public ResponseEntity<ApiResponse<List<IdeaDto.Iteration>>> iterations(@PathVariable String id,HttpServletRequest h){return conditionalRead(h,"ideas:iterations:"+actorScope(h,current.idOr(h,"wg"))+":"+id,ideas.get(id).iterations());}
    @PostMapping("/{id}/iterations") public ApiResponse<IdeaDto.Iteration> iteration(@PathVariable String id,@Valid @RequestBody IdeaDto.IterationRequest req,HttpServletRequest h){return ApiResponse.ok(ideas.createIteration(id,req,current.idOr(h,"wg")));}
    @PatchMapping("/{id}/iterations/{iterationId}") public ApiResponse<IdeaDto.Iteration> patchIteration(@PathVariable String id,@PathVariable String iterationId,@RequestBody IdeaDto.IterationPatchRequest req){return ApiResponse.ok(ideas.patchIteration(id,iterationId,req));}
    @PostMapping("/{id}/convert-to-project") public ApiResponse<ProjectDto> convert(@PathVariable String id,@RequestBody(required=false) IdeaDto.ConvertRequest req,HttpServletRequest h){return ApiResponse.ok(ideas.convertToProject(id,req,current.idOr(h,"wg")));}

    private String actorScope(HttpServletRequest request, String memberId) {
        String accountId = request == null ? null : current.accountId(request);
        return (accountId == null ? "" : accountId) + ":" + (memberId == null ? "" : memberId);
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
