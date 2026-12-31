package cn.wayuwa.wao.service;

import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.format.DateTimeFormatter;
import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import javax.sql.DataSource;
import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.FileBlobEntity;
import cn.wayuwa.wao.dto.FileItemDto;
import cn.wayuwa.wao.dto.FilePreviewDto;
import cn.wayuwa.wao.mapper.FileBlobMapper;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.Resource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.multipart.MultipartFile;

/** 通用文件的上传、元数据列表、下载和删除服务。 */
@Service
public class FileService {
    @org.springframework.beans.factory.annotation.Autowired
    private NoteAssetPrivacyService knowledgeAssets;
    private void requireKnowledgeAsset(String id) {
        if (knowledgeAssets != null && !NoteAssetPrivacyService.isRequestAssetVerified("files", id)) {
            knowledgeAssets.requireRead("files", id);
        }
    }
    @org.springframework.beans.factory.annotation.Autowired(required=false)
    @org.springframework.context.annotation.Lazy
    private NoteOriginalService noteOriginals;
    @Autowired(required = false)
    private DataSource dataSource;
    @Autowired(required = false)
    private JdbcTemplate jdbcTemplate;
    private static final int STREAM_BUFFER_BYTES = 64 * 1024;
    public static final long MAX_BYTES = 200L * 1024 * 1024;
    public static final long MAX_PREVIEW_BYTES = 2L * 1024 * 1024;
    private static final DateTimeFormatter TIME_FMT = DateTimeFormatter.ofPattern("M月d日 HH:mm");
    private final FileBlobMapper mapper;
    private final FileSettingsService settings;
    private final BinaryObjectStore objects;
    public FileService(FileBlobMapper mapper, FileSettingsService settings) {
        this(mapper, settings, new DisabledBinaryObjectStore());
    }

    @Autowired
    public FileService(FileBlobMapper mapper, FileSettingsService settings, BinaryObjectStore objects) {
        this.mapper = mapper;
        this.settings = settings;
        this.objects = objects;
    }

    private List<FileBlobEntity> visibleMetadata(List<FileBlobEntity> metadata) {
        if (metadata.isEmpty()) return List.of();
        var hidden = knowledgeAssets == null ? java.util.Set.<String>of() : knowledgeAssets.hiddenAssets("files");
        return metadata.stream().filter(item -> !hidden.contains(item.getId())).toList();
    }

    /** 列出文件元数据，不把二进制正文加载进内存。 */
    public List<FileItemDto> list() { return visibleMetadata(mapper.listMeta()).stream().map(this::toDto).toList(); }

    /** 列出当前成员可见的全局/项目文件；指定项目时只返回该项目。 */
    public List<FileItemDto> list(Set<String> visibleProjectIds, String projectId) {
        return list(visibleProjectIds, projectId, null, null);
    }

    /** 列出当前成员可见的全局/项目文件，支持向后兼容可选 limit/offset 分页。 */
    public List<FileItemDto> list(Set<String> visibleProjectIds, String projectId, Integer limit, Integer offset) {
        List<FileBlobEntity> visible = visibleMetadata(mapper.listVisibleMeta(visibleProjectIds, projectId));
        return ListPageSupport.slice(visible, limit, offset).stream().map(this::toDto).toList();
    }

    /** 计算文件列表轻量强 ETag（绝不读取二进制正文，纳入成员、可见项目、隐藏资产、过滤/分页参数与标量元数据）。 */
    public String listEtag(String memberId, Set<String> visibleProjectIds, String projectId, Integer limit, Integer offset) {
        ListPageSupport.validate(limit, offset);
        List<FileBlobEntity> visible = visibleMetadata(mapper.listVisibleStampMeta(visibleProjectIds, projectId));
        List<FileBlobEntity> page = ListPageSupport.slice(visible, limit, offset);
        var md = ListPageSupport.sha256();
        ListPageSupport.feed(md, "files-v1");
        ListPageSupport.feed(md, memberId);
        ListPageSupport.feed(md, projectId);
        ListPageSupport.feed(md, limit);
        ListPageSupport.feed(md, offset);
        if (visibleProjectIds != null) {
            for (String pid : visibleProjectIds.stream().sorted().toList()) ListPageSupport.feed(md, "p:" + pid);
        }
        ListPageSupport.feed(md, visible.size());
        for (FileBlobEntity e : page) {
            ListPageSupport.feed(md, e.getId());
            ListPageSupport.feed(md, e.getName());
            ListPageSupport.feed(md, e.getDisplayName());
            ListPageSupport.feed(md, e.getContentType());
            ListPageSupport.feed(md, e.getByteSize());
            ListPageSupport.feed(md, e.getCreatedBy());
            ListPageSupport.feed(md, e.getProjectId());
            ListPageSupport.feed(md, e.getContentHash());
            ListPageSupport.feed(md, e.getCreatedAt());
        }
        return ListPageSupport.finishEtag(md);
    }

    /** 上传一个不超过当前系统设置上限的文件并持久化。 */
    public FileItemDto upload(MultipartFile file, String memberId) {
        return upload(file, memberId, null);
    }

    /** 上传一个文件并记录可空的项目归属（流式边读边算 SHA-256 并落盘/写对象存储，避免大文件整块占堆）。 */
    public FileItemDto upload(MultipartFile file, String memberId, String projectId) {
        int limitMb = validateUpload(file);
        FileBlobEntity entity = new FileBlobEntity();
        entity.setId("file-" + UUID.randomUUID());
        entity.setName(safeName(file.getOriginalFilename()));
        entity.setContentType(file.getContentType() == null ? "application/octet-stream" : file.getContentType());
        entity.setCreatedBy(memberId == null ? "未知成员" : memberId);
        entity.setProjectId(projectId);
        entity.setCreatedAt(LocalDateTime.now());
        try (StagedUpload staged = stageUpload(file, limitMb)) {
            entity.setByteSize(staged.byteSize());
            entity.setContentHash(staged.sha256());
            if (objects.writesEnabled()) {
                String key = "files/" + entity.getId() + "/" + entity.getContentHash();
                try {
                    objects.put(key, staged.tempFile(), staged.byteSize(), staged.sha256(), entity.getContentType());
                    entity.setObjectKey(key);
                } catch (RuntimeException exception) {
                    if (!objects.retainMysqlCopy()) {
                        throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "文件存储暂不可用", exception);
                    }
                }
            }
            boolean writeMysqlBody = !objects.writesEnabled() || objects.retainMysqlCopy();
            if (writeMysqlBody && jdbcTemplate != null) {
                insertWithStreamedBody(entity, staged);
            } else {
                if (writeMysqlBody) {
                    entity.setContent(readStagedBytes(staged.tempFile()));
                }
                mapper.insert(entity);
            }
            return toDto(entity);
        }
    }

    /** 替换文件正文和上传文件名，保留 id、展示名、项目归属及创建信息。 */
    public FileItemDto replace(String id, MultipartFile file) {
        metadata(id);
        int limitMb = validateUpload(file);
        String type = file.getContentType() == null ? "application/octet-stream" : file.getContentType();
        String safeFileName = safeName(file.getOriginalFilename());
        try (StagedUpload staged = stageUpload(file, limitMb)) {
            long byteSize = staged.byteSize();
            String contentHash = staged.sha256();
            String key = null;
            if (objects.writesEnabled()) {
                String candidate = "files/" + id + "/" + contentHash;
                try {
                    objects.put(candidate, staged.tempFile(), byteSize, contentHash, type);
                    key = candidate;
                } catch (RuntimeException exception) {
                    if (!objects.retainMysqlCopy()) {
                        throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "文件存储暂不可用", exception);
                    }
                }
            }
            boolean writeMysqlBody = !objects.writesEnabled() || objects.retainMysqlCopy();
            int updated;
            if (writeMysqlBody && jdbcTemplate != null) {
                updated = replaceWithStreamedBody(id, safeFileName, type, staged, key);
            } else {
                byte[] content = writeMysqlBody ? readStagedBytes(staged.tempFile()) : null;
                updated = mapper.replaceContent(id, safeFileName, type, byteSize, content, key, contentHash);
            }
            if (updated == 0) {
                throw new NotFoundException("文件不存在：" + id);
            }
            return meta(id);
        }
    }

    private int validateUpload(MultipartFile file) {
        if (file == null || file.isEmpty()) throw new BadRequestException("请选择要上传的文件");
        int limitMb = settings.get().fileMaxMb();
        if (file.getSize() > limitMb * 1024L * 1024L) {
            throw new BadRequestException("文件超过 " + limitMb + "MB，请压缩后再上传");
        }
        return limitMb;
    }

    private StagedUpload stageUpload(MultipartFile file, int limitMb) {
        long maxBytes = limitMb * 1024L * 1024L;
        Path tempFile;
        try {
            tempFile = Files.createTempFile("wao-file-upload-", ".tmp");
        } catch (IOException ex) {
            throw new BadRequestException("读取上传文件失败，请重试");
        }
        try {
            InputStream input = file.getInputStream();
            if (input == null) {
                throw new IOException("Empty upload input stream");
            }
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total = 0;
            byte[] buffer = new byte[STREAM_BUFFER_BYTES];
            try (InputStream in = input; OutputStream out = Files.newOutputStream(tempFile)) {
                int read;
                while ((read = in.read(buffer)) != -1) {
                    total += read;
                    if (total > maxBytes) {
                        throw new BadRequestException("文件超过 " + limitMb + "MB，请压缩后再上传");
                    }
                    digest.update(buffer, 0, read);
                    out.write(buffer, 0, read);
                }
            }
            if (total == 0) {
                throw new BadRequestException("请选择要上传的文件");
            }
            return new StagedUpload(tempFile, total, HexFormat.of().formatHex(digest.digest()));
        } catch (BadRequestException ex) {
            deleteQuietly(tempFile);
            throw ex;
        } catch (IOException ex) {
            deleteQuietly(tempFile);
            throw new BadRequestException("读取上传文件失败，请重试");
        } catch (NoSuchAlgorithmException ex) {
            deleteQuietly(tempFile);
            throw new IllegalStateException("SHA-256 不可用", ex);
        }
    }

    private void insertWithStreamedBody(FileBlobEntity entity, StagedUpload staged) {
        try (InputStream in = Files.newInputStream(staged.tempFile())) {
            jdbcTemplate.update(
                    "INSERT INTO file_blob (id, name, display_name, content_type, byte_size, created_by, project_id, "
                            + "created_at, content, object_key, content_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    ps -> {
                        ps.setString(1, entity.getId());
                        ps.setString(2, entity.getName());
                        ps.setString(3, entity.getDisplayName());
                        ps.setString(4, entity.getContentType());
                        ps.setLong(5, entity.getByteSize());
                        ps.setString(6, entity.getCreatedBy());
                        ps.setString(7, entity.getProjectId());
                        ps.setObject(8, entity.getCreatedAt());
                        ps.setBinaryStream(9, in, staged.byteSize());
                        ps.setString(10, entity.getObjectKey());
                        ps.setString(11, entity.getContentHash());
                    });
        } catch (IOException ex) {
            throw new BadRequestException("读取上传文件失败，请重试");
        }
    }

    private int replaceWithStreamedBody(String id, String name, String contentType, StagedUpload staged, String key) {
        try (InputStream in = Files.newInputStream(staged.tempFile())) {
            return jdbcTemplate.update(
                    "UPDATE file_blob SET name = ?, content_type = ?, byte_size = ?, content = ?, "
                            + "object_key = ?, content_hash = ? WHERE id = ?",
                    ps -> {
                        ps.setString(1, name);
                        ps.setString(2, contentType);
                        ps.setLong(3, staged.byteSize());
                        ps.setBinaryStream(4, in, staged.byteSize());
                        ps.setString(5, key);
                        ps.setString(6, staged.sha256());
                        ps.setString(7, id);
                    });
        } catch (IOException ex) {
            throw new BadRequestException("读取上传文件失败，请重试");
        }
    }

    private static byte[] readStagedBytes(Path tempFile) {
        try {
            return Files.readAllBytes(tempFile);
        } catch (IOException ex) {
            throw new BadRequestException("读取上传文件失败，请重试");
        }
    }

    private static void deleteQuietly(Path path) {
        try { Files.deleteIfExists(path); } catch (IOException ignored) { }
    }

    private record StagedUpload(Path tempFile, long byteSize, String sha256) implements AutoCloseable {
        @Override public void close() { deleteQuietly(tempFile); }
    }

    /** 复用元数据中已存的内容哈希生成强 ETag，下载阶段不再全量重算 SHA-256。 */
    public static String etag(FileBlobEntity metadata) {
        if (metadata == null || metadata.getContentHash() == null || metadata.getContentHash().isBlank()) {
            return null;
        }
        return "\"" + metadata.getContentHash().trim() + "\"";
    }

    /** 以流式 Resource 打开文件正文供下载，不把大文件整块读入 JVM 堆内存，也不在下载期重算 SHA-256。 */
    public Resource openResource(FileBlobEntity metadata) {
        if (metadata == null || metadata.getId() == null) throw new NotFoundException("文件不存在");
        requireKnowledgeAsset(metadata.getId());
        long length = metadata.getByteSize() == null ? -1L : metadata.getByteSize();
        if (metadata.getObjectKey() != null && !metadata.getObjectKey().isBlank()) {
            try {
                InputStream stream = objects.openStream(metadata.getObjectKey());
                if (stream == null) {
                    throw new IllegalStateException("Object storage returned null stream");
                }
                return new SizedInputStreamResource(stream, length, metadata.getName());
            } catch (RuntimeException exception) {
                Resource retained = openMysqlResource(metadata);
                if (retained == null) {
                    throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "文件存储暂不可用", exception);
                }
                return retained;
            }
        }
        Resource mysqlResource = openMysqlResource(metadata);
        if (mysqlResource == null) {
            throw new NotFoundException("文件不存在：" + metadata.getId());
        }
        return mysqlResource;
    }

    private Resource openMysqlResource(FileBlobEntity metadata) {
        String id = metadata.getId();
        if (dataSource != null) {
            Connection conn = null;
            PreparedStatement ps = null;
            ResultSet rs = null;
            try {
                conn = dataSource.getConnection();
                ps = conn.prepareStatement("SELECT content FROM file_blob WHERE id = ?");
                ps.setString(1, id);
                rs = ps.executeQuery();
                if (!rs.next()) {
                    closeQuietly(rs, ps, conn);
                    return null;
                }
                InputStream stream = rs.getBinaryStream(1);
                if (stream == null) {
                    closeQuietly(rs, ps, conn);
                    return null;
                }
                long length = metadata.getByteSize() == null ? -1L : metadata.getByteSize();
                return new SizedInputStreamResource(
                        new JdbcClosingInputStream(stream, rs, ps, conn), length, metadata.getName());
            } catch (SQLException ex) {
                closeQuietly(rs, ps, conn);
                throw new IllegalStateException("读取文件内容失败", ex);
            }
        }
        byte[] content = loadMysqlContent(id);
        if (content == null) {
            return null;
        }
        return new ByteArrayResource(content);
    }

    private byte[] loadMysqlContent(String id) {
        FileBlobEntity row = mapper.selectOne(new QueryWrapper<FileBlobEntity>()
                .select("content")
                .eq("id", id)
                .last("LIMIT 1"));
        return row == null ? null : row.getContent();
    }

    private static void closeQuietly(AutoCloseable... resources) {
        for (AutoCloseable resource : resources) {
            if (resource != null) {
                try { resource.close(); } catch (Exception ignored) { }
            }
        }
    }

    private static final class JdbcClosingInputStream extends FilterInputStream {
        private final ResultSet rs;
        private final PreparedStatement ps;
        private final Connection conn;
        private boolean closed;

        JdbcClosingInputStream(InputStream in, ResultSet rs, PreparedStatement ps, Connection conn) {
            super(in);
            this.rs = rs;
            this.ps = ps;
            this.conn = conn;
        }

        @Override
        public void close() throws IOException {
            if (closed) return;
            closed = true;
            try {
                super.close();
            } finally {
                closeQuietly(rs, ps, conn);
            }
        }
    }

    /** 读取文件正文用于需要完整字节数组的内部场景（如 2MB 内 Markdown 预览）；不再在读取期重算 SHA-256。 */
    public FileBlobEntity raw(String id) {
        FileBlobEntity entity = metadata(id);
        entity.setContent(readContentBytes(entity));
        return entity;
    }

    private byte[] readContentBytes(FileBlobEntity entity) {
        if (entity.getObjectKey() != null && !entity.getObjectKey().isBlank()) {
            try {
                byte[] fetched = objects.get(entity.getObjectKey());
                if (entity.getByteSize() != null && fetched.length != entity.getByteSize()) {
                    throw new IllegalStateException("Object bytes differ from file metadata");
                }
                return fetched;
            } catch (RuntimeException exception) {
                byte[] retained = loadMysqlContent(entity.getId());
                if (retained == null) {
                    throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "文件存储暂不可用", exception);
                }
                return retained;
            }
        }
        byte[] content = loadMysqlContent(entity.getId());
        if (content == null) {
            content = entity.getContent();
        }
        if (content == null) {
            throw new NotFoundException("文件不存在：" + entity.getId());
        }
        return content;
    }

    /** Read an inclusive media range from S3 without downloading the full object on each seek. */
    public byte[] readRange(FileBlobEntity metadata, long start, long end) {
        Long size = metadata.getByteSize();
        if (size == null || start < 0 || end < start || end >= size) {
            throw new IllegalArgumentException("File range is out of bounds");
        }
        String key = metadata.getObjectKey();
        if (key != null && !key.isBlank()) {
            try {
                byte[] part = objects.getRange(key, start, end);
                if (part.length != end - start + 1) throw new IllegalStateException("Incomplete object range");
                return part;
            } catch (RuntimeException ignored) {
                // A retained MySQL copy, or a full S3 read, can still serve this request.
            }
        }
        requireKnowledgeAsset(metadata.getId());
        byte[] full = readContentBytes(metadata);
        if (full.length != size) throw new IllegalStateException("File length changed during range read");
        return Arrays.copyOfRange(full, Math.toIntExact(start), Math.toIntExact(end + 1));
    }

    /**
     * 只读元数据（文件名 / 大小 / 时间），供公开的下载确认页展示，不把二进制正文拖进内存。
     *
     * @param id 文件 id
     * @return 文件元数据
     * @throws NotFoundException 文件不存在时
     */
    public FileItemDto meta(String id) {
        return toDto(metadata(id));
    }

    /** 只读取单个文件的元数据，供权限判断使用，不把二进制正文载入内存。 */
    public FileBlobEntity metadata(String id) {
        requireKnowledgeAsset(id);
        FileBlobEntity entity = mapper.findMeta(id);
        if (entity == null) throw new NotFoundException("文件不存在：" + id);
        return entity;
    }

    /** 修改文件在 WAO 内的展示名称；原始文件名和正文均不变。 */
    public FileItemDto renameDisplayName(String id, String displayName) {
        return renameDisplayName(id, displayName, false, null);
    }

    /** 原子比较编辑开始时的展示名称；显式 null 与省略条件有不同语义。 */
    public FileItemDto renameDisplayName(String id, String displayName, String expectedDisplayName) {
        return renameDisplayName(id, displayName, true, expectedDisplayName);
    }

    private FileItemDto renameDisplayName(String id, String displayName, boolean checkExpected, String expectedDisplayName) {
        requireKnowledgeAsset(id);
        String normalized = displayName == null ? "" : displayName.trim();
        if (normalized.isEmpty() || normalized.length() > 255) {
            throw new BadRequestException("文件展示名称须为 1～255 个字符");
        }
        if (expectedDisplayName != null && expectedDisplayName.length() > 255) {
            throw new BadRequestException("原文件展示名称不能超过 255 个字符");
        }
        int updated = checkExpected ? mapper.compareAndSetDisplayName(id, normalized, expectedDisplayName)
                : mapper.updateDisplayName(id, normalized);
        if (updated == 0) {
            if (!checkExpected) throw new NotFoundException("文件不存在：" + id);
            FileBlobEntity latest = metadata(id);
            // A lost success response can be retried without overwriting a newer different name.
            if (normalized.equals(latest.getDisplayName())) return toDto(latest);
            throw new cn.wayuwa.wao.common.ConflictException("文件名称已被修改，请读取最新名称后重试");
        }
        return toDto(metadata(id));
    }

    /** 读取 UTF-8 Markdown 正文供登录后的站内安全渲染，不执行上传内容。 */
    public FilePreviewDto preview(String id) {
        FileBlobEntity entity = metadata(id);
        String lower = entity.getName() == null ? "" : entity.getName().toLowerCase(Locale.ROOT);
        String type = entity.getContentType() == null ? "" : entity.getContentType().toLowerCase(Locale.ROOT);
        if (!(lower.endsWith(".md") || lower.endsWith(".markdown") || type.equals("text/markdown"))) {
            throw new BadRequestException("当前只支持 Markdown 文件站内预览");
        }
        if (entity.getByteSize() != null && entity.getByteSize() > MAX_PREVIEW_BYTES) {
            throw new BadRequestException("Markdown 文件超过 2MB，请下载后查看");
        }
        byte[] bytes = readContentBytes(entity);
        if (bytes.length > MAX_PREVIEW_BYTES)
            throw new BadRequestException("Markdown 文件超过 2MB，请下载后查看");
        try {
            String content = StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes)).toString();
            return new FilePreviewDto(entity.getId(), entity.getName(), entity.getContentType(), content);
        } catch (CharacterCodingException exception) {
            throw new BadRequestException("Markdown 文件必须使用 UTF-8 编码");
        }
    }

    /** 删除一个文件。 */
    @org.springframework.transaction.annotation.Transactional
    public void delete(String id) {
        requireKnowledgeAsset(id);
        if(noteOriginals!=null)noteOriginals.requireAssetUnused("files",id);
        if (mapper.deleteById(id) == 0) throw new NotFoundException("文件不存在：" + id);
    }

    private FileItemDto toDto(FileBlobEntity entity) {
        return new FileItemDto(entity.getId(), entity.getName(), entity.getDisplayName(), entity.getContentType(),
                humanSize(entity.getByteSize()), icon(entity.getName()),
                entity.getCreatedAt() == null ? "" : entity.getCreatedAt().format(TIME_FMT), entity.getCreatedBy(),
                "/api/files/" + entity.getId() + "/download",
                entity.getCreatedAt() == null ? null : entity.getCreatedAt().toString(), entity.getProjectId(), entity.getByteSize());
    }
    private static String safeName(String original) {
        if (original == null || original.isBlank()) return "未命名文件";
        String name = original.replace('\\', '/');
        name = name.substring(name.lastIndexOf('/') + 1);
        return name.length() > 255 ? name.substring(name.length() - 255) : name;
    }
    private static String icon(String name) {
        String lower = name.toLowerCase();
        if (lower.endsWith(".pdf")) return "ri-file-pdf-2-line";
        if (lower.endsWith(".doc") || lower.endsWith(".docx")) return "ri-file-word-2-line";
        if (lower.endsWith(".xls") || lower.endsWith(".xlsx")) return "ri-file-excel-2-line";
        if (lower.endsWith(".zip") || lower.endsWith(".rar") || lower.endsWith(".7z")) return "ri-file-zip-line";
        return "ri-file-line";
    }
    private static String humanSize(Long value) {
        long bytes = value == null ? 0 : value;
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024 * 1024) return Math.round(bytes / 1024.0) + " KB";
        return String.format("%.1f MB", bytes / 1024.0 / 1024.0);
    }
}
