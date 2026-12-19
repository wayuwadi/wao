package cn.wayuwa.wao.dto;

import java.util.List;
import com.fasterxml.jackson.annotation.JsonInclude;

/**
 * 新建小记请求：不指定知识库，一律落到小记知识库。
 *
 * @param title  标题，留空时由正文首行推导
 * @param blocks 正文块
 */
public record CreateNoteRequest(String title, List<DocBlockDto> blocks, RichDocContentDto content,
        List<String> tags, Boolean autoTitle, Boolean autoImage, Boolean autoPolish, List<String> sourceInputIds,
        Boolean createOnly, Boolean systemGenerated, DigitalMemberDtos.IdentitySelection identitySelection,
        @JsonInclude(JsonInclude.Include.NON_NULL) Boolean autoPolishDisabled,
        @JsonInclude(JsonInclude.Include.NON_NULL) SourceConversation sourceConversation) {
    /** 聊天消息转小记的来源位置；仅记录会话与消息序号，创建小记时同事务幂等登记共享转存标识。 */
    public record SourceConversation(String roomId, List<Long> seqs) {}

    public CreateNoteRequest(String title, List<DocBlockDto> blocks, RichDocContentDto content,
            List<String> tags, Boolean autoTitle, Boolean autoImage, Boolean autoPolish, List<String> sourceInputIds,
            Boolean createOnly, Boolean systemGenerated, DigitalMemberDtos.IdentitySelection identitySelection,
            Boolean autoPolishDisabled) {
        this(title, blocks, content, tags, autoTitle, autoImage, autoPolish, sourceInputIds,
                createOnly, systemGenerated, identitySelection, autoPolishDisabled, null);
    }
    public CreateNoteRequest(String title, List<DocBlockDto> blocks, RichDocContentDto content,
            List<String> tags, Boolean autoTitle, Boolean autoImage, Boolean autoPolish, List<String> sourceInputIds,
            Boolean createOnly, Boolean systemGenerated, DigitalMemberDtos.IdentitySelection identitySelection) {
        this(title, blocks, content, tags, autoTitle, autoImage, autoPolish, sourceInputIds,
                createOnly, systemGenerated, identitySelection, null);
    }
    /** 旧客户端与服务调用继续使用默认本人。 */
    public CreateNoteRequest(String title,List<DocBlockDto> blocks,RichDocContentDto content,List<String> tags,Boolean autoTitle,Boolean autoImage,Boolean autoPolish,List<String> sourceInputIds,Boolean createOnly,Boolean systemGenerated){this(title,blocks,content,tags,autoTitle,autoImage,autoPolish,sourceInputIds,createOnly,systemGenerated,null);}
    /** 兼容普通创建和幂等创建；省略来源时仍是个人记录。 */
    public CreateNoteRequest(String title,List<DocBlockDto> blocks,RichDocContentDto content,List<String> tags,Boolean autoTitle,Boolean autoImage,Boolean autoPolish,List<String> sourceInputIds,Boolean createOnly){this(title,blocks,content,tags,autoTitle,autoImage,autoPolish,sourceInputIds,createOnly,null);}
    /** 保留旧客户端与来源留存调用；createOnly 只在明确首次创建时启用。 */
    public CreateNoteRequest(String title,List<DocBlockDto> blocks,RichDocContentDto content,List<String> tags,Boolean autoTitle,Boolean autoImage,Boolean autoPolish,List<String> sourceInputIds){this(title,blocks,content,tags,autoTitle,autoImage,autoPolish,sourceInputIds,null);}
    public CreateNoteRequest(String title,List<DocBlockDto> blocks,RichDocContentDto content,List<String> tags,Boolean autoTitle,Boolean autoImage,Boolean autoPolish){this(title,blocks,content,tags,autoTitle,autoImage,autoPolish,null);}
    public CreateNoteRequest(String title, List<DocBlockDto> blocks, RichDocContentDto content, List<String> tags) {
        this(title, blocks, content, tags, null, null, null);
    }
    public CreateNoteRequest(String title, List<DocBlockDto> blocks, RichDocContentDto content) {
        this(title, blocks, content, null, null, null, null);
    }
    public CreateNoteRequest(String title, List<DocBlockDto> blocks) {
        this(title, blocks, null, null, null, null, null);
    }
}
