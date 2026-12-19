package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import java.io.IOException;
import java.time.LocalDateTime;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.multipart.MultipartFile;
import org.springframework.web.server.ResponseStatusException;

/** Immutable versions under a separate namespace. No public file ticket can address these rows. */
@Service
public class PrivateMaterialService {
    private final JdbcTemplate db;
    private final BinaryObjectStore store;
    private final FileSettingsService limits;

    public PrivateMaterialService(JdbcTemplate db, BinaryObjectStore store, FileSettingsService limits) {
        this.db = db;
        this.store = store;
        this.limits = limits;
    }

    public record FileInfo(String id, String name, long revision, long byteSize, boolean trashed,
                           LocalDateTime updatedAt) {}
    public record Bytes(String name, byte[] content) {}
    public record MediaMeta(String name, long byteSize, String sha256, String objectKey) {}
    public record Version(String id, long revision) {}
    private record Stored(String name, String hash, String key, long size) {}
    private static final String INFO = """
        SELECT f.id,v.name,v.revision,v.byte_size,f.trashed,v.created_at
        FROM material_file f JOIN material_version v ON v.file_id=f.id
        WHERE f.member_id=?
        """;
    private List<FileInfo> metadata(String suffix, Object... args) {
        return db.query(INFO+suffix, (rs,i)-> new FileInfo(rs.getString(1),rs.getString(2),rs.getLong(3),
            rs.getLong(4),rs.getBoolean(5),rs.getTimestamp(6).toLocalDateTime()), args);
    }

    public List<FileInfo> list(String owner) {
        return metadata(" AND f.revision=v.revision ORDER BY f.updated_at DESC,f.id",owner);
    }

    public List<FileInfo> history(String owner, String id) {
        return metadata(" AND f.id=? AND NOT f.trashed ORDER BY v.revision DESC",owner,id);
    }

    static NotFoundException missing() { return new NotFoundException("资料不存在或不可访问"); }

    void lock(String owner, String id, long revision, boolean trashed) {
        var versions = db.queryForList("SELECT revision FROM material_file WHERE id=? AND member_id=? AND trashed=? FOR UPDATE",
            Long.class,id,owner,trashed);
        if (versions.isEmpty()) throw missing();
        if (versions.get(0) != revision) throw new ConflictException("资料已更新，请刷新后重新确认版本");
    }

    @Transactional
    public FileInfo upload(String owner, String existing, long expected, MultipartFile upload) {
        if (upload == null || upload.isEmpty()) throw new BadRequestException("不能上传空文件");
        int limit = limits.get().fileMaxMb();
        if (upload.getSize() > limit*1024L*1024) throw new BadRequestException("文件超过 " + limit + " MB");
        String name = upload.getOriginalFilename();
        if (name == null || name.isBlank()) throw new BadRequestException("缺少文件名");
        name = name.replace('\\','/');
        name = name.substring(name.lastIndexOf('/')+1).replaceAll("[\\p{Cntrl}]","").strip();
        if (name.isBlank() || name.length()>255) throw new BadRequestException("文件名需为 1–255 个字符");
        byte[] bytes;
        try { bytes = upload.getBytes(); }
        catch (IOException e) { throw new BadRequestException("无法读取文件，请重试"); }
        return insert(owner,existing,expected,name,bytes);
    }

    private FileInfo insert(String owner, String existing, long expected, String name, byte[] bytes) {
        String id = existing==null ? UUID.randomUUID().toString().replace("-","") : existing;
        long revision = existing==null ? 1 : expected+1;
        if(existing==null) {
            db.update("INSERT INTO material_file(id,member_id,revision,updated_at) VALUES(?,?,1,CURRENT_TIMESTAMP(6))",id,owner);
        } else {
            lock(owner,id,expected,false);
            db.update("UPDATE material_file SET revision=?,updated_at=CURRENT_TIMESTAMP(6) WHERE id=?",revision,id);
        }
        String hash = ImageService.sha256(bytes);
        String key = null;
        if (store.writesEnabled()) {
            String path = "materials/"+id+"/"+hash;
            try { store.put(path,bytes,"application/octet-stream"); key = path; }
            catch(RuntimeException ex) { if (!store.retainMysqlCopy()) throw unavailable(); }
        }
        db.update("""
            INSERT INTO material_version(file_id,revision,name,byte_size,sha256,object_key,content,created_at)
            VALUES(?,?,?,?,?,?,?,CURRENT_TIMESTAMP(6))
            """,id,revision,name,bytes.length,hash,key,key==null||store.retainMysqlCopy()?bytes:null);
        return metadata(" AND f.id=? AND f.revision=v.revision",owner,id).get(0);
    }

    private ResponseStatusException unavailable() {
        return new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE,"资料存储暂不可用");
    }

    public MediaMeta readMeta(String owner, String id, long revision) {
        return db.query("""
            SELECT v.name,v.byte_size,v.sha256,v.object_key FROM material_version v
            JOIN material_file f ON f.id=v.file_id AND NOT f.trashed
            WHERE f.member_id=? AND f.id=? AND v.revision=?
            """,(rs,i)->new MediaMeta(rs.getString(1),rs.getLong(2),rs.getString(3),rs.getString(4)),
            owner,id,revision).stream().findFirst().orElseThrow(PrivateMaterialService::missing);
    }

    public byte[] readRange(String owner, String id, long revision, long start, long end) {
        MediaMeta meta = readMeta(owner, id, revision);
        long size = meta.byteSize();
        if (start < 0 || end < start || end >= size) {
            throw new IllegalArgumentException("Material range is out of bounds");
        }
        if (meta.objectKey() != null) {
            try {
                byte[] part = store.getRange(meta.objectKey(), start, end);
                if (part.length == end - start + 1) return part;
            } catch (RuntimeException ignored) { /* A retained database copy is checked below. */ }
        }
        byte[] full = read(owner, id, revision).content();
        if (full.length != size) throw unavailable();
        return Arrays.copyOfRange(full, Math.toIntExact(start), Math.toIntExact(end + 1));
    }

    public Bytes read(String owner, String id, long revision) {
        Stored meta = db.query("""
            SELECT v.name,v.sha256,v.object_key,v.byte_size FROM material_version v
            JOIN material_file f ON f.id=v.file_id AND NOT f.trashed
            WHERE f.member_id=? AND f.id=? AND v.revision=?
            """,(rs,i)->new Stored(rs.getString(1),rs.getString(2),rs.getString(3),rs.getLong(4)),
            owner,id,revision).stream().findFirst().orElseThrow(PrivateMaterialService::missing);
        if(meta.key()!=null) {
            try {
                byte[] bytes=store.get(meta.key());
                if(valid(meta,bytes))return new Bytes(meta.name(),bytes);
            } catch (RuntimeException ignored) { /* A retained database copy is checked below. */ }
        }
        byte[] bytes = db.queryForObject("SELECT content FROM material_version WHERE file_id=? AND revision=?",
            byte[].class,id,revision);
        if(!valid(meta,bytes)) throw unavailable();
        return new Bytes(meta.name(),bytes);
    }

    private boolean valid(Stored stored,byte[] content) {
        return content!=null && stored.size()==content.length && stored.hash().equals(ImageService.sha256(content));
    }

    @Transactional
    public FileInfo restoreVersion(String owner,String id,long expected,long previous) {
        lock(owner,id,expected,false);
        int created=db.update("""
            INSERT INTO material_version(file_id,revision,name,byte_size,sha256,object_key,content,created_at)
            SELECT file_id,?,name,byte_size,sha256,object_key,content,CURRENT_TIMESTAMP(6)
            FROM material_version WHERE file_id=? AND revision=?
            """,expected+1,id,previous);
        if(created!=1) throw missing();
        db.update("UPDATE material_file SET revision=?,updated_at=CURRENT_TIMESTAMP(6) WHERE id=?",expected+1,id);
        return metadata(" AND f.id=? AND f.revision=v.revision",owner,id).get(0);
    }

    @Transactional
    public void trash(String owner,String id,long expected,boolean trash) {
        lock(owner,id,expected,!trash);
        if(trash)db.update("""
            UPDATE material_share SET revoked=TRUE WHERE member_id=? AND token IN
              (SELECT token FROM material_share_entry WHERE file_id=?)
            """,owner,id);
        db.update("UPDATE material_file SET trashed=?,updated_at=CURRENT_TIMESTAMP(6) WHERE id=?",trash,id);
    }
}
