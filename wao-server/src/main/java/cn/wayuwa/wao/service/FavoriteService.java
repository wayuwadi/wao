package cn.wayuwa.wao.service;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.DocEntity;
import cn.wayuwa.wao.domain.MemberFavoriteEntity;
import cn.wayuwa.wao.domain.ProjectEntity;
import cn.wayuwa.wao.domain.TaskEntity;
import cn.wayuwa.wao.dto.FavoriteDto;
import cn.wayuwa.wao.mapper.DocMapper;
import cn.wayuwa.wao.mapper.MemberFavoriteMapper;
import cn.wayuwa.wao.mapper.ProjectMapper;
import cn.wayuwa.wao.mapper.TaskMapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import org.springframework.stereotype.Service;

/**
 * 成员收藏：模块 / 项目 / 任务 / 文档各存一条 (type, targetId)。
 *
 * <p>列表时实时解析展示名，目标被删（含进回收站）就自动跳过并顺手清掉收藏记录，
 * 避免侧边栏里挂着点不开的死链接。
 */
@Service
public class FavoriteService {
    private static final int CHUNK_SIZE = 500;

    @org.springframework.beans.factory.annotation.Autowired
    private KnowledgeAccessService knowledgeAccess;

    private static final Set<String> TYPES = Set.of("module", "project", "task", "doc");
    private static final Map<String, String> MODULES = Map.of("workday-rhythm", "今日节奏");

    private final MemberFavoriteMapper favoriteMapper;
    private final ProjectMapper projectMapper;
    private final TaskMapper taskMapper;
    private final DocMapper docMapper;

    public FavoriteService(MemberFavoriteMapper favoriteMapper, ProjectMapper projectMapper,
            TaskMapper taskMapper, DocMapper docMapper) {
        this.favoriteMapper = favoriteMapper;
        this.projectMapper = projectMapper;
        this.taskMapper = taskMapper;
        this.docMapper = docMapper;
    }

    /**
     * 列出成员的全部收藏（按收藏时间正序），目标已不存在的自动清理。
     *
     * @param memberId 成员 id
     * @return 收藏列表
     */
    public List<FavoriteDto> list(String memberId) {
        List<MemberFavoriteEntity> rows = favoriteMapper.selectList(new LambdaQueryWrapper<MemberFavoriteEntity>()
                .select(MemberFavoriteEntity::getId,
                        MemberFavoriteEntity::getMemberId,
                        MemberFavoriteEntity::getTargetType,
                        MemberFavoriteEntity::getTargetId)
                .eq(MemberFavoriteEntity::getMemberId, memberId)
                .orderByAsc(MemberFavoriteEntity::getCreatedAt));
        if (rows == null || rows.isEmpty()) {
            return List.of();
        }
        Set<String> projectIds = new LinkedHashSet<>();
        Set<String> taskIds = new LinkedHashSet<>();
        Set<String> docIds = new LinkedHashSet<>();
        for (MemberFavoriteEntity row : rows) {
            if (row.getTargetType() == null || row.getTargetId() == null) {
                continue;
            }
            switch (row.getTargetType()) {
                case "project" -> projectIds.add(row.getTargetId());
                case "task" -> taskIds.add(row.getTargetId());
                case "doc" -> docIds.add(row.getTargetId());
                default -> { }
            }
        }
        Map<String, ProjectEntity> projects = loadProjectsByIds(projectIds);
        Map<String, TaskEntity> tasks = loadTasksByIds(taskIds);
        Map<String, DocEntity> docs = loadDocsByIds(docIds);

        List<FavoriteDto> out = new ArrayList<>();
        for (MemberFavoriteEntity row : rows) {
            FavoriteDto dto = resolve(row, projects, tasks, docs);
            if (dto == null) {
                favoriteMapper.deleteById(row.getId());
            } else {
                out.add(dto);
            }
        }
        return out;
    }

    /**
     * 收藏一个目标；重复收藏静默幂等。
     *
     * @param memberId 成员 id
     * @param type     module / project / task / doc
     * @param targetId 目标 id
     */
    public void add(String memberId, String type, String targetId) {
        requireType(type);
        if (exists(memberId, type, targetId)) {
            return;
        }
        MemberFavoriteEntity e = new MemberFavoriteEntity();
        e.setId("fav" + UUID.randomUUID().toString().replace("-", "").substring(0, 16));
        e.setMemberId(memberId);
        e.setTargetType(type);
        e.setTargetId(targetId);
        e.setCreatedAt(LocalDateTime.now());
        favoriteMapper.insert(e);
    }

    /**
     * 取消收藏；不存在时静默幂等。
     *
     * @param memberId 成员 id
     * @param type     module / project / task / doc
     * @param targetId 目标 id
     */
    public void remove(String memberId, String type, String targetId) {
        requireType(type);
        favoriteMapper.delete(new LambdaQueryWrapper<MemberFavoriteEntity>()
                .eq(MemberFavoriteEntity::getMemberId, memberId)
                .eq(MemberFavoriteEntity::getTargetType, type)
                .eq(MemberFavoriteEntity::getTargetId, targetId));
    }

    private boolean exists(String memberId, String type, String targetId) {
        return favoriteMapper.selectCount(new LambdaQueryWrapper<MemberFavoriteEntity>()
                .eq(MemberFavoriteEntity::getMemberId, memberId)
                .eq(MemberFavoriteEntity::getTargetType, type)
                .eq(MemberFavoriteEntity::getTargetId, targetId)) > 0;
    }

    private Map<String, ProjectEntity> loadProjectsByIds(Set<String> projectIds) {
        if (projectIds == null || projectIds.isEmpty()) {
            return Map.of();
        }
        List<String> ids = new ArrayList<>(projectIds);
        Map<String, ProjectEntity> result = new HashMap<>(ids.size());
        for (int start = 0; start < ids.size(); start += CHUNK_SIZE) {
            List<String> chunk = ids.subList(start, Math.min(start + CHUNK_SIZE, ids.size()));
            List<ProjectEntity> rows = projectMapper.selectList(new LambdaQueryWrapper<ProjectEntity>()
                    .select(ProjectEntity::getId, ProjectEntity::getName)
                    .in(ProjectEntity::getId, chunk));
            if (rows != null) {
                for (ProjectEntity row : rows) {
                    if (row != null && row.getId() != null) {
                        result.putIfAbsent(row.getId(), row);
                    }
                }
            }
        }
        return result;
    }

    private Map<String, TaskEntity> loadTasksByIds(Set<String> taskIds) {
        if (taskIds == null || taskIds.isEmpty()) {
            return Map.of();
        }
        List<String> ids = new ArrayList<>(taskIds);
        Map<String, TaskEntity> result = new HashMap<>(ids.size());
        for (int start = 0; start < ids.size(); start += CHUNK_SIZE) {
            List<String> chunk = ids.subList(start, Math.min(start + CHUNK_SIZE, ids.size()));
            List<TaskEntity> rows = taskMapper.selectList(new LambdaQueryWrapper<TaskEntity>()
                    .select(TaskEntity::getId, TaskEntity::getTitle, TaskEntity::getProjectId)
                    .in(TaskEntity::getId, chunk));
            if (rows != null) {
                for (TaskEntity row : rows) {
                    if (row != null && row.getId() != null) {
                        result.putIfAbsent(row.getId(), row);
                    }
                }
            }
        }
        return result;
    }

    private Map<String, DocEntity> loadDocsByIds(Set<String> docIds) {
        if (docIds == null || docIds.isEmpty()) {
            return Map.of();
        }
        List<String> ids = new ArrayList<>(docIds);
        Map<String, DocEntity> result = new HashMap<>(ids.size());
        for (int start = 0; start < ids.size(); start += CHUNK_SIZE) {
            List<String> chunk = ids.subList(start, Math.min(start + CHUNK_SIZE, ids.size()));
            List<DocEntity> rows = docMapper.selectList(new LambdaQueryWrapper<DocEntity>()
                    .select(DocEntity::getId,
                            DocEntity::getTitle,
                            DocEntity::getKbId,
                            DocEntity::getAuthorId,
                            DocEntity::getDeletedAt)
                    .in(DocEntity::getId, chunk));
            if (rows != null) {
                for (DocEntity row : rows) {
                    if (row != null && row.getId() != null) {
                        result.putIfAbsent(row.getId(), row);
                    }
                }
            }
        }
        return result;
    }

    private FavoriteDto resolve(MemberFavoriteEntity row,
            Map<String, ProjectEntity> projects,
            Map<String, TaskEntity> tasks,
            Map<String, DocEntity> docs) {
        if (row.getTargetType() == null) {
            return null;
        }
        switch (row.getTargetType()) {
            case "module" -> {
                String label = MODULES.get(row.getTargetId());
                return label == null ? null : new FavoriteDto("module", row.getTargetId(), label, null);
            }
            case "project" -> {
                ProjectEntity p = projects.get(row.getTargetId());
                return p == null ? null : new FavoriteDto("project", p.getId(), p.getName(), null);
            }
            case "task" -> {
                TaskEntity t = tasks.get(row.getTargetId());
                return t == null ? null : new FavoriteDto("task", t.getId(), t.getTitle(), t.getProjectId());
            }
            case "doc" -> {
                DocEntity d = docs.get(row.getTargetId());
                if (d == null || d.getDeletedAt() != null || (knowledgeAccess != null && !knowledgeAccess.documentVisible(d, row.getMemberId()))) {
                    return null;
                }
                String title = d.getTitle() == null || d.getTitle().isBlank() ? "未命名文档" : d.getTitle();
                return new FavoriteDto("doc", d.getId(), title, d.getKbId());
            }
            default -> {
                return null;
            }
        }
    }

    private static void requireType(String type) {
        if (type == null || !TYPES.contains(type)) {
            throw new BadRequestException("不支持的收藏类型");
        }
    }
}
