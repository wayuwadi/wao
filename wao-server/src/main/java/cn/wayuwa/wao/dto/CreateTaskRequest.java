package cn.wayuwa.wao.dto;

import java.util.List;

import com.fasterxml.jackson.annotation.JsonInclude;
import jakarta.validation.constraints.NotBlank;

/** 新建任务请求。due 为 ISO 日期（YYYY-MM-DD）。 */
public record CreateTaskRequest(
        @NotBlank String title,
        @jakarta.validation.constraints.Size(max = 32) String project,
        String pr,
        String owner,
        String due,
        String desc,
        List<ImageRef> images,
        /** 落进哪个任务分组（分组视图里的「+」带上它）；不分组时为空。 */
        String groupId,
        /** 日历时间段开始（{@code yyyy-MM-ddTHH:mm}），普通截止任务为空。 */
        String startAt,
        /** 日历时间段结束（{@code yyyy-MM-ddTHH:mm}）。 */
        String endAt,
        /** 可选的首轮 PDCA；为空列表表示创建普通任务。 */
        List<PdcaCycle> pdcaCycles, String workItemType,
        /** 可选的来源聊天会话；从聊天创建待办时自动授予该会话参与成员可见权限并幂等登记转存记录。 */
        @JsonInclude(JsonInclude.Include.NON_NULL) CreateNoteRequest.SourceConversation sourceConversation) {
    public CreateTaskRequest(String title, String project, String pr, String owner, String due,
            String desc, List<ImageRef> images, String groupId, String startAt, String endAt,
            List<PdcaCycle> pdcaCycles, String workItemType) {
        this(title, project, pr, owner, due, desc, images, groupId, startAt, endAt, pdcaCycles, workItemType, null);
    }

    public CreateTaskRequest(String title, String project, String pr, String owner, String due,
            String desc, List<ImageRef> images, String groupId, String startAt, String endAt, List<PdcaCycle> pdcaCycles) {
        this(title, project, pr, owner, due, desc, images, groupId, startAt, endAt, pdcaCycles, null, null);
    }


    /** 兼容尚未引入 PDCA 的既有调用。 */
    public CreateTaskRequest(String title, String project, String pr, String owner, String due,
            String desc, List<ImageRef> images, String groupId, String startAt, String endAt) {
        this(title, project, pr, owner, due, desc, images, groupId, startAt, endAt, null, null, null);
    }

    /** 兼容尚未引入任务分组的既有调用。 */
    public CreateTaskRequest(String title, String project, String pr, String owner, String due,
            String desc, List<ImageRef> images) {
        this(title, project, pr, owner, due, desc, images, null, null, null, null, null, null);
    }
}
