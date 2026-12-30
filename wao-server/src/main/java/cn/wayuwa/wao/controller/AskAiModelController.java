package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ApiResponse;
import cn.wayuwa.wao.common.UnauthorizedException;
import cn.wayuwa.wao.dto.AskAiModelDtos.AskAiModelCatalogDto;
import cn.wayuwa.wao.service.OrcaModelPoolService;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/** 鉴权后的「问 AI」多厂商模型目录与实时健康查询/手动刷新接口（零路径、零配对码、零凭据泄露）。 */
@RestController
@RequestMapping("/api/assistant/ask-models")
public class AskAiModelController {
    private final OrcaModelPoolService modelPool;
    private final CurrentMember currentMember;

    public AskAiModelController(OrcaModelPoolService modelPool, CurrentMember currentMember) {
        this.modelPool = modelPool;
        this.currentMember = currentMember;
    }

    @GetMapping
    public ResponseEntity<ApiResponse<AskAiModelCatalogDto>> catalog(HttpServletRequest request) {
        requireMember(request);
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.ok(modelPool.catalog()));
    }

    @PostMapping("/refresh")
    public ResponseEntity<ApiResponse<AskAiModelCatalogDto>> refresh(HttpServletRequest request) {
        requireMember(request);
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.ok(modelPool.refreshCatalog()));
    }

    private void requireMember(HttpServletRequest request) {
        if (currentMember.id(request) == null) {
            throw new UnauthorizedException("请先登录后再读取模型目录");
        }
    }
}
