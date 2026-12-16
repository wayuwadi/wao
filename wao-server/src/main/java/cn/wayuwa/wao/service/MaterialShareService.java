package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.service.PrivateMaterialService.Version;
import java.security.SecureRandom;
import java.time.LocalDateTime;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/** Share the explicit selection only. A folder's future members are never implicitly shared. */
@Service
public class MaterialShareService {
    private final JdbcTemplate db;
    private final PrivateMaterialService files;
    private final SecureRandom random = new SecureRandom();

    public MaterialShareService(JdbcTemplate db, PrivateMaterialService files) {
        this.db = db;
        this.files = files;
    }

    public record Create(String title, boolean followLatest, int days, List<Version> items) {}
    public record Share(String token,String title,boolean followLatest,LocalDateTime expiresAt,
                        boolean revoked,boolean expired,long downloads,int count) {}
    public record Entry(int position,String name,long byteSize,long revision) {}
    public record Bundle(String title,boolean followLatest,LocalDateTime expiresAt,List<Entry> items) {}
    private static final String ACTIVE = " NOT s.revoked AND s.expires_at>CURRENT_TIMESTAMP(6) ";
    private static final String ENTRIES = """
        FROM material_share s JOIN material_share_entry e ON s.token=e.token
        JOIN material_file f ON f.id=e.file_id AND f.member_id=s.member_id AND NOT f.trashed
        JOIN material_version v ON v.file_id=f.id AND v.revision=CASE WHEN s.follow_latest THEN f.revision ELSE e.revision END
        WHERE s.token=? AND
        """ + ACTIVE;

    @Transactional
    public String create(String owner,Create request) {
        if(request==null || request.title()==null || request.title().isBlank() || request.title().length()>120 ||
            request.days()<1 || request.days()>365 || request.items()==null || request.items().isEmpty()
            || request.items().size()>30 || request.items().stream().anyMatch(v->v==null||v.id()==null||!v.id().matches("[a-f0-9]{32}")||v.revision()<1)
            || request.items().stream().map(Version::id).distinct().count()!=request.items().size())
            throw new BadRequestException("请填写标题，选择 1–30 份不同的个人资料和 1–365 天有效期");
        request.items().stream().sorted(Comparator.comparing(Version::id))
            .forEach(v->files.lock(owner,v.id(),v.revision(),false));
        byte[] bytes=new byte[32];
        random.nextBytes(bytes);
        String token=HexFormat.of().formatHex(bytes);
        LocalDateTime now=db.queryForObject("SELECT CURRENT_TIMESTAMP(6)",java.sql.Timestamp.class).toLocalDateTime();
        db.update("""
            INSERT INTO material_share(token,member_id,title,follow_latest,created_at,expires_at)
            VALUES(?,?,?,?,?,?)
            """,token,owner,request.title().strip(),request.followLatest(),now,now.plusDays(request.days()));
        int i=0;
        for (Version item:request.items())
            db.update("INSERT INTO material_share_entry(token,position_no,file_id,revision) VALUES(?,?,?,?)",
                token,++i,item.id(),item.revision());
        return token;
    }

    public List<Share> list(String owner) { return list(owner,null); }

    public List<Share> list(String owner,String fileId) {
        return db.query("""
            SELECT s.token,s.title,s.follow_latest,s.expires_at,s.revoked,s.expires_at<=CURRENT_TIMESTAMP(6),
                   s.downloads,(SELECT COUNT(*) FROM material_share_entry e WHERE e.token=s.token)
            FROM material_share s WHERE s.member_id=?
            AND (? IS NULL OR EXISTS (SELECT 1 FROM material_share_entry e WHERE e.token=s.token AND e.file_id=?))
            ORDER BY s.created_at DESC
            """,(r,n)->new Share(r.getString(1),r.getString(2),r.getBoolean(3),r.getTimestamp(4).toLocalDateTime(),
                r.getBoolean(5),r.getBoolean(6),r.getLong(7),r.getInt(8)),owner,fileId,fileId);
    }

    public void revoke(String owner,String token) {
        db.update("UPDATE material_share SET revoked=TRUE WHERE member_id=? AND token=?",owner,token);
    }

    public Bundle open(String token) {
        var items=db.query("SELECT e.position_no,v.name,v.byte_size,v.revision "+ENTRIES+" ORDER BY e.position_no",
            (r,n)->new Entry(r.getInt(1),r.getString(2),r.getLong(3),r.getLong(4)),token);
        if(items.isEmpty())throw PrivateMaterialService.missing();
        return db.query("SELECT s.title,s.follow_latest,s.expires_at FROM material_share s WHERE s.token=? AND "+ACTIVE,
            (r,n)->new Bundle(r.getString(1),r.getBoolean(2),r.getTimestamp(3).toLocalDateTime(),items),token)
            .stream().findFirst().orElseThrow(PrivateMaterialService::missing);
    }

    public String ticketKey(String token,int position,long revision) {
        if(db.queryForList("SELECT e.position_no "+ENTRIES+" AND e.position_no=? AND v.revision=?",
                Integer.class,token,position,revision).isEmpty()) throw PrivateMaterialService.missing();
        return "material:"+token+":"+position+":"+revision;
    }

    public PrivateMaterialService.Bytes download(String token,int position,long revision) {
        record Target(String owner,String id) {}
        var target=db.query("SELECT f.member_id,f.id "+ENTRIES+" AND e.position_no=? AND v.revision=?",
            (r,n)->new Target(r.getString(1),r.getString(2)),token,position,revision)
            .stream().findFirst().orElseThrow(PrivateMaterialService::missing);
        var bytes=files.read(target.owner(),target.id(),revision);
        if(db.update("UPDATE material_share SET downloads=downloads+1 WHERE token=? AND NOT revoked AND expires_at>CURRENT_TIMESTAMP(6) AND (NOT follow_latest OR EXISTS (SELECT 1 FROM material_file WHERE id=? AND revision=? AND NOT trashed))",token,target.id(),revision)!=1)
            throw PrivateMaterialService.missing();
        return bytes;
    }
}
