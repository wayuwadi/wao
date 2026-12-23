package cn.wayuwa.wao.dto;

import java.util.List;

/** 知识库对外表示，字段与前端 {@code KnowledgeBase} 一致。 */
public record KbDto(
        String id,
        String name,
        String icon,
        String color,
        String project,
        Boolean auto,
        String desc,
        List<FolderDto> folders,
        String group,
        String perm,
        /** 是否为小记知识库：全局「新建小记」的默认落点，不可删除。 */
        Boolean notes, java.util.Map<String, String> directory, java.util.List<String> directoryOrder, String ownerId,
        /** 当前成员是否具备在该知识库创建/移入文档的权限。 */
        boolean canCreateDoc) {
    public KbDto(String id, String name, String icon, String color, String project, Boolean auto,
            String desc, List<FolderDto> folders, String group, String perm, Boolean notes,
            java.util.Map<String, String> directory, java.util.List<String> directoryOrder, String ownerId) {
        this(id, name, icon, color, project, auto, desc, folders, group, perm, notes, directory, directoryOrder,
                ownerId, !Boolean.TRUE.equals(notes));
    }
    public KbDto(String id, String name, String icon, String color, String project, Boolean auto,
            String desc, List<FolderDto> folders, String group, String perm, Boolean notes,
            java.util.Map<String, String> directory, java.util.List<String> directoryOrder) {
        this(id, name, icon, color, project, auto, desc, folders, group, perm, notes, directory, directoryOrder, null);
    }
    public KbDto(String id, String name, String icon, String color, String project, Boolean auto,
            String desc, List<FolderDto> folders, String group, String perm, Boolean notes,
            java.util.Map<String, String> directory) {
        this(id, name, icon, color, project, auto, desc, folders, group, perm, notes, directory, java.util.List.of());
    }
    public KbDto(String id, String name, String icon, String color, String project, Boolean auto,
            String desc, List<FolderDto> folders, String group, String perm, Boolean notes) {
        this(id, name, icon, color, project, auto, desc, folders, group, perm, notes, java.util.Map.of());
    }
}
