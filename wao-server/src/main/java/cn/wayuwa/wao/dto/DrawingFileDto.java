package cn.wayuwa.wao.dto;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.LocalDateTime;

/** 草图文件完整快照。 */
public record DrawingFileDto(
        String id,
        String title,
        String engine,
        @JsonInclude(JsonInclude.Include.NON_NULL) String sceneJson,
        int revision,
        LocalDateTime createdAt,
        LocalDateTime updatedAt, String kbId, String docId, boolean canShare) {
    public DrawingFileDto(String id, String title, String sceneJson, int revision, LocalDateTime createdAt, LocalDateTime updatedAt) {
        this(id, title, "excalidraw", sceneJson, revision, createdAt, updatedAt, null, null, true);
    }

    public DrawingFileDto(String id, String title, String sceneJson, int revision, LocalDateTime createdAt, LocalDateTime updatedAt, String kbId, String docId, boolean canShare) {
        this(id, title, "excalidraw", sceneJson, revision, createdAt, updatedAt, kbId, docId, canShare);
    }
}
