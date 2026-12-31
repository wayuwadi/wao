package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.dto.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.security.MessageDigest;
import java.util.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** 会话成员的可见投影。扫描目录版本可覆盖网页、后台和 MCP 写入，不依赖通知送达。 */
@Service
public class MacSync {
    private final KnowledgeService knowledge;
    private final DrawingFileService drawings;
    private final TaskService tasks;
    private final TaskHierarchyService hierarchy;
    private final ProjectService projects;
    private final JdbcTemplate db;
    private final ObjectMapper json;

    public MacSync(KnowledgeService knowledge, DrawingFileService drawings, TaskService tasks,
                   ProjectService projects, JdbcTemplate db, ObjectMapper json, TaskHierarchyService hierarchy) {
        this.knowledge = knowledge;
        this.drawings = drawings;
        this.tasks = tasks;
        this.hierarchy = hierarchy;
        this.projects = projects;
        this.db = db;
        this.json = json;
    }

    public record Item(String kind, String id, String title, String body, String status, String parent,
                       String folder, RichDocContentDto rich, String version, boolean shared, String due,
                       @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.NON_NULL) String engine) {
        public Item(String kind, String id, String title, String body, String status, String parent,
                    String folder, RichDocContentDto rich, String version, boolean shared, String due) {
            this(kind, id, title, body, status, parent, folder, rich, version, shared, due, null);
        }
    }
    public record Change(String operation, Item value, Item base, boolean deleted) {}
    public record Receipt(String operation, String id, String version, String folder, boolean shared) {}
    public record Page(List<Item> items, Set<String> removed, boolean more, int total, Map<String,Object> web) {}

    public static String hash(byte[] input) {
        try { return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(input)); }
        catch (Exception e) { throw new IllegalStateException(e); }
    }

    private String digest(Object value) {
        try { return hash(json.writeValueAsBytes(value)); }
        catch (Exception e) { throw new IllegalStateException(e); }
    }

    @org.springframework.beans.factory.annotation.Value("${wao.mac.sync-members:}")
    private String syncMembers = "";

    public String partner(String member) {
        var allowed = Arrays.stream(syncMembers.split(",")).map(String::trim).distinct().toList();
        if (allowed.size()!=2 || !allowed.contains(member)) return "";
        return allowed.stream().filter(id -> !id.equals(member) && id.matches("[a-zA-Z0-9_-]{1,13}")).findFirst().orElse("");
    }

    private Item task(TaskDto t, String member) {
        boolean shared = (t.project() != null && !t.project().isBlank())
                || (member != null && !member.equals(t.owner()))
                || (t.sharedMembers() != null && t.sharedMembers().size() > 1);
        return new Item("task", t.id(), t.title(), t.desc(), t.status(), t.project(), t.parentTaskId(), null,
                digest(Arrays.asList(t.editVersion(), t.title(), t.desc(), t.status(), t.project(), t.parentTaskId(), t.due(), t.sharedMembers())),
                shared, t.due());
    }

    private Item project(ProjectDto p, String member) {
        return new Item("project", p.id(), p.name(), p.goal(), null, null, null, null,
                digest(Arrays.asList(p.name(), p.goal(), p.owner(), p.visibility(), p.members())), !member.equals(p.owner()), null);
    }

    private Item kb(KbDto k, String member) {
        return new Item("kb", k.id(), k.name(), k.desc(), k.perm(), null,
                k.folders().isEmpty() ? null : k.folders().get(0).id(), null, digest(k), !member.equals(k.ownerId()), null);
    }

    private String docVersion(DocDto d, boolean shared) {
        return d.rev() + ":" + shared + ":" + d.folderId();
    }

    private Item doc(DocDto d, String member) {
        boolean note = KnowledgeService.NOTES_KB_ID.equals(d.kbId());
        return doc(d,!member.equals(note ? d.author() : knowledge.getKb(d.kbId()).ownerId()));
    }

    private Item doc(DocDto d, boolean shared) {
        boolean note = KnowledgeService.NOTES_KB_ID.equals(d.kbId());
        StringJoiner lines = new StringJoiner("\n");
        if (d.blocks() != null) for (var b : d.blocks()) {
            for (var text : Arrays.asList(b.h(), b.p(), b.call())) if (text != null) lines.add(text);
            if (b.ul() != null) b.ul().forEach(lines::add);
            if (b.q() != null) b.q().forEach(lines::add);
        }
        return new Item(note ? "note" : "doc", d.id(), d.title(),
                d.content() == null ? lines.toString() : d.content().markdown(), null, d.kbId(),
                d.folderId(), d.content(), docVersion(d, shared), shared, null);
    }

    private String drawingVersion(int revision, String title, String kbId, String engine) {
        if (DrawingFileService.ENGINE_DRAWIO.equals(engine)) {
            return digest(Arrays.asList(revision, title, kbId, engine));
        }
        return digest(Arrays.asList(revision, title, kbId));
    }

    private Item drawing(DrawingFileDto d) {
        String engine = DrawingFileService.normalizeEngine(d.engine());
        return new Item("drawing", d.id(), d.title(), d.sceneJson(), null, d.kbId(), null, null,
                drawingVersion(d.revision(), d.title(), d.kbId(), engine), d.kbId() != null, null, engine);
    }

    /** 为各同步类型计算轻量指纹，供客户端无变更时跳过 sync/pull 全量扫描。 */
    @Transactional(readOnly = true)
    public Map<String, String> fingerprints(String member) {
        Map<String, String> result = new LinkedHashMap<>();
        if (knowledge != null) {
            Map<String, String> kbVersions = new TreeMap<>();
            Map<String, String> owners = new HashMap<>();
            for (KbDto k : knowledge.listKbs()) {
                owners.put(k.id(), k.ownerId());
                if (!Boolean.TRUE.equals(k.notes())) {
                    kbVersions.put(k.id(), digest(k));
                }
            }
            Map<String, String> docVersions = new TreeMap<>();
            Map<String, String> noteVersions = new TreeMap<>();
            for (DocDto d : knowledge.catalog(false)) {
                boolean note = KnowledgeService.NOTES_KB_ID.equals(d.kbId());
                if (note && !member.equals(d.author())) continue;
                if ("drawing".equals(d.pageType())) continue;
                boolean shared = !member.equals(note ? d.author() : owners.get(d.kbId()));
                String version = docVersion(d, shared);
                if (note) noteVersions.put(d.id(), version);
                else docVersions.put(d.id(), version);
            }
            result.put("kb", digest(kbVersions));
            result.put("doc", digest(docVersions));
            result.put("note", digest(noteVersions));
        }
        if (projects != null) {
            Map<String, String> projectVersions = new TreeMap<>();
            List<ProjectDto> visibleProjects = projects.supportsLightweightQueries()
                    ? projects.listLightweight(member) : projects.list(member);
            for (ProjectDto p : visibleProjects) {
                projectVersions.put(p.id(), project(p, member).version());
            }
            result.put("project", digest(projectVersions));
        }
        if (tasks != null) {
            String lightweightWatermark = tasks.syncWatermark(member);
            if (lightweightWatermark != null) {
                result.put("task", lightweightWatermark);
            } else {
                Map<String, String> taskVersions = new TreeMap<>();
                for (TaskDto t : tasks.list(member)) {
                    taskVersions.put(t.id(), task(t, member).version());
                }
                result.put("task", digest(taskVersions));
            }
        }
        if (drawings != null) {
            Map<String, String> drawingVersions = new TreeMap<>();
            for (DrawingFileSummaryDto d : drawings.list(member)) {
                drawingVersions.put(d.id(), drawingVersion(d.revision(), d.title(), d.kbId(), d.engine()));
            }
            result.put("drawing", digest(drawingVersions));
        }
        return result;
    }

    @Transactional(readOnly = true)
    public Page pull(String member, String kind, Map<String,String> known) {
        Set<String> removed = new HashSet<>(known.keySet());
        List<Item> changes = new ArrayList<>();
        Map<String,Object> web = new HashMap<>();
        int total = 0, changed = 0;
        // Each next request carries the versions committed locally, including the last partial page.
        if (kind.equals("doc") || kind.equals("note")) {
            Map<String,String> owners = new HashMap<>();
            for (var k : knowledge.listKbs()) owners.put(k.id(), k.ownerId());
            for (DocDto d : knowledge.catalog(false)) {
                boolean note = KnowledgeService.NOTES_KB_ID.equals(d.kbId());
                if (note && !member.equals(d.author())) continue;
                if (note != kind.equals("note") || "drawing".equals(d.pageType())) continue;
                total++;
                removed.remove(d.id());
                boolean shared = !member.equals(note ? d.author() : owners.get(d.kbId()));
                if (docVersion(d, shared).equals(known.get(d.id()))) continue;
                if (++changed <= 30) {
                    changes.add(doc(d.bodyLoaded() ? d : knowledge.getDoc(d.id()), shared));
                    // Preserve navigation metadata without duplicating the rich document payload.
                    var metadata = json.valueToTree(d);
                    ((com.fasterxml.jackson.databind.node.ObjectNode)metadata).remove(List.of("content","blocks"));
                    web.put(d.id(), metadata);
                }
            }
        } else if (kind.equals("drawing")) {
            for (var d : drawings.list(member)) {
                total++;
                removed.remove(d.id());
                if (drawingVersion(d.revision(), d.title(), d.kbId(), d.engine()).equals(known.get(d.id()))) continue;
                // One drawing can contain up to 50 MB of embedded images. Cap each page independently.
                if (++changed == 1) {
                    var full = drawings.get(d.id(), member);
                    changes.add(drawing(full));
                    Map<String, Object> meta = new LinkedHashMap<>();
                    meta.put("id", full.id());
                    meta.put("title", full.title());
                    meta.put("engine", DrawingFileService.normalizeEngine(full.engine()));
                    meta.put("revision", full.revision());
                    if (full.createdAt() != null) meta.put("createdAt", full.createdAt());
                    if (full.updatedAt() != null) meta.put("updatedAt", full.updatedAt());
                    meta.put("kbId", full.kbId());
                    if (full.docId() != null) meta.put("docId", full.docId());
                    meta.put("canShare", full.canShare());
                    web.put(d.id(), meta);
                }
            }
            return new Page(changes, removed, changed > 1, total, web);
        } else {
            Map<String,Object> visible = new HashMap<>();
            List<Item> items = switch (kind) {
                case "kb" -> knowledge.listKbs().stream().filter(k -> !Boolean.TRUE.equals(k.notes())).peek(k -> visible.put(k.id(), k)).map(k -> kb(k, member)).toList();
                case "task" -> tasks.list(member).stream().peek(t -> visible.put(t.id(), t)).map(t -> task(t, member)).toList();
                case "project" -> projects.list(member).stream().peek(p -> visible.put(p.id(), p)).map(p -> project(p, member)).toList();
                default -> throw new BadRequestException("无法同步该类型");
            };
            for (Item i : items) {
                total++;
                removed.remove(i.id());
                if (i.version().equals(known.get(i.id()))) continue;
                if (++changed <= 30) {
                    changes.add(i);
                    web.put(i.id(), visible.get(i.id()));
                }
            }
        }
        return new Page(changes, removed, changed > 30, total, web);
    }

    @Transactional
    public Receipt write(String account, String member, String device, Change change) {
        if (change == null || change.value() == null || change.operation() == null || !change.operation().matches("[0-9a-f]{32}"))
            throw new BadRequestException("无效操作");
        String fingerprint = digest(change);
        db.update("""
            INSERT INTO mac_sync_receipt(account_id,member_id,device,operation,fingerprint) VALUES(?,?,?,?,?)
            ON DUPLICATE KEY UPDATE operation=operation
            """, account, member, device, change.operation(), fingerprint);
        var row = db.queryForMap("SELECT fingerprint,receipt FROM mac_sync_receipt WHERE account_id=? AND member_id=? AND device=? AND operation=? FOR UPDATE",
                account, member, device, change.operation());
        if (!fingerprint.equals(row.get("fingerprint"))) throw new ConflictException("操作编号已被使用");
        try {
            // Receipts contain identifiers only. Replays never reveal an old copy of a revoked document.
            if (row.get("receipt") != null) return json.readValue((String)row.get("receipt"), Receipt.class);
            Item result = apply(member, change);
            var receipt = new Receipt(change.operation(), result.id(), result.version(), result.folder(), result.shared());
            db.update("UPDATE mac_sync_receipt SET receipt=? WHERE account_id=? AND member_id=? AND device=? AND operation=?",
                    json.writeValueAsString(receipt), account, member, device, change.operation());
            return receipt;
        } catch (java.io.IOException e) { throw new IllegalStateException(e); }
    }

    private Item apply(String member, Change c) {
        Item v = c.value(), base = c.base();
        String id = v.id(), title = v.title(), body = Objects.toString(v.body(), "");
        if (title == null || title.isBlank() || title.length() > 128 || id == null || v.kind() == null)
            throw new BadRequestException("请检查标题和标识");
        if (base != null && (!id.equals(base.id()) || !v.kind().equals(base.kind())))
            throw new BadRequestException("内容与版本不匹配");
        if (c.deleted() && (base == null || !Set.of("note","doc").contains(v.kind())))
            throw new BadRequestException("该类型请在网页版删除");
        if ("task".equals(v.kind()) && v.due() != null && !v.due().isBlank()) {
            try { java.time.LocalDate.parse(v.due()); }
            catch (java.time.DateTimeException e) { throw new BadRequestException("无效截止日期"); }
        }
        var blocks = List.of(new DocBlockDto(null, null, body, null, null));
        if (base == null) return switch (v.kind()) {
            case "kb" -> {
                KbDto created = knowledge.createKb(new CreateKbRequest(title, body, null,null,null,null,null));
                // 已在旧版 Mac 离线建立的库携带本机目录编号，其待同步文档仍依赖该目录的映射。
                if (id.matches("local-[0-9a-f]{32}") && ("f-" + id).equals(v.folder())) {
                    knowledge.createFolder(created.id(), new CreateFolderRequest("文档"));
                    created = knowledge.getKb(created.id());
                }
                yield kb(created, member);
            }
            case "note" -> doc(knowledge.createNote(new CreateNoteRequest(title, blocks, v.rich(), null, false, false, false), member), member);
            case "doc" -> {
                if (KnowledgeService.NOTES_KB_ID.equals(v.parent())) throw new BadRequestException("请选择普通知识库");
                yield doc(knowledge.createDoc(new CreateDocRequest(v.parent(), v.folder(), title, null, blocks, v.rich()), member), member);
            }
            case "drawing" -> {
                String engine = resolveDrawingEngine(v.engine(), body);
                yield drawing(drawings.create(new CreateDrawingFileRequest(title, null,
                        body.isBlank() ? null : body, c.operation(), engine), member));
            }
            case "project" -> project(projects.create(new CreateProjectRequest(title,null,body,false,false), member),member);
            case "task" -> {
                TaskDto t = tasks.create(new CreateTaskRequest(title,v.parent(),null,member,v.due(),body,null), member);
                if (v.folder() != null && !v.folder().isBlank()) t = hierarchy.move(t.id(), v.folder(), null, member);
                yield task("已完成".equals(v.status()) ? tasks.patch(t.id(), new PatchTaskRequest(null,"已完成",null,null,null,null,null), member) : t, member);
            }
            default -> throw new BadRequestException("未知类型");
        };
        if ("task".equals(v.kind())) {
            Item current = task(tasks.lockWorkspaceTask(id, member), member);
            if (!Objects.equals(current.folder(), base.folder()) || !Objects.equals(current.parent(), base.parent())) throw new ConflictException("任务归属已变化");
            String status = merge(base.status(), current.status(), v.status());
            if (status != null && !Set.of("已完成","待办").contains(status)) throw new BadRequestException("不支持的状态");
            return task(tasks.patch(id, new PatchTaskRequest(merge(base.title(),current.title(),title),status,null,null,
                    merge(base.body(),current.body(),v.body()),null,merge(base.due(),current.due(),v.due())), member), member);
        }
        if ("kb".equals(v.kind())) {
            db.queryForList("SELECT id FROM kb WHERE id=? FOR UPDATE",id);
            var old = knowledge.getKb(id);
            requireVersion(base,kb(old,member));
            var peer = partner(member);
            if (!member.equals(old.ownerId()) || Boolean.TRUE.equals(old.auto()) || Boolean.TRUE.equals(old.notes())
                    || peer.isEmpty() || !Set.of("仅自己","双人:"+peer).contains(old.perm())
                    || !Objects.equals(v.status(),"仅自己") && !Objects.equals(v.status(),"双人:"+peer))
                throw new ForbiddenException("无法变更该知识库的共享范围");
            return kb(knowledge.setPairPermission(id,member,old.perm(),v.status()),member);
        }
        if ("project".equals(v.kind())) {
            db.queryForList("SELECT id FROM project WHERE id=? FOR UPDATE", id);
            requireVersion(base, project(projects.get(id,member),member));
            return project(projects.update(id,new PatchProjectRequest(title,null,body,null,null), member),member);
        }
        if ("drawing".equals(v.kind())) {
            db.queryForList("SELECT id FROM drawing_file WHERE id=? FOR UPDATE", id);
            var old = drawings.get(id,member);
            requireVersion(base, drawing(old));
            var saved = drawings.save(id,new SaveDrawingFileRequest(body,old.revision()),member);
            if (!title.equals(old.title())) {
                drawings.rename(id,new RenameDrawingFileRequest(title),member);
                saved = drawings.get(id,member);
            }
            return drawing(saved);
        }
        if (!Set.of("doc","note").contains(v.kind())) throw new BadRequestException("此类型只支持新建");
        db.queryForList("SELECT id FROM doc WHERE id=? FOR UPDATE", id);
        var old = knowledge.getDoc(id);
        if (KnowledgeService.NOTES_KB_ID.equals(old.kbId()) && !member.equals(old.author())) throw new NotFoundException("小记不可用");
        Item current = doc(old, member);
        requireVersion(base, current);
        if (c.deleted()) {
            knowledge.deleteDoc(id,member);
            return current;
        }
        if ("spreadsheet".equals(old.pageType()) || "drawing".equals(old.pageType()))
            throw new BadRequestException("请使用对应编辑器");
        boolean edit = !Objects.equals(current.body(),v.body()) || !Objects.equals(current.rich(), v.rich());
        return doc(knowledge.updateDoc(id,new PatchDocRequest(title,edit ? blocks : null,edit ? v.rich() : null,null,null,old.rev())),member);
    }

    static String merge(String base, String current, String value) {
        if (Objects.equals(value,base) || Objects.equals(value,current)) return null;
        if (!Objects.equals(base,current)) throw new ConflictException("同一字段已被修改");
        return value;
    }

    private String resolveDrawingEngine(String requestedEngine, String body) {
        if (requestedEngine != null && !requestedEngine.isBlank()) {
            return requestedEngine.trim();
        }
        if (body != null && !body.isBlank()) {
            try {
                var root = json.readTree(body);
                if (root != null && root.isObject()
                        && DrawingFileService.DRAWIO_SCENE_TYPE.equals(root.path("type").asText())) {
                    return DrawingFileService.ENGINE_DRAWIO;
                }
            } catch (Exception ignored) {
                // Invalid JSON is validated downstream by DrawingFileService.create.
            }
        }
        return DrawingFileService.ENGINE_EXCALIDRAW;
    }

    private void requireVersion(Item base, Item actual) {
        if (!actual.kind().equals(base.kind()) || !actual.version().equals(base.version()))
            throw new ConflictException("远端已更新，保留两个版本");
    }
}
