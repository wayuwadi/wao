package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.service.MacSync;
import jakarta.servlet.http.HttpServletRequest;
import java.util.*;
import java.time.LocalDate;
import java.time.YearMonth;
import java.time.DayOfWeek;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api")
public class MacController {
    @org.springframework.beans.factory.annotation.Value("${wao.mac.sync-members:}")
    private String syncMembers = "";
    @org.springframework.beans.factory.annotation.Value("${wao.mac.backup-members:}")
    private String backupMembers = "";
    private final CurrentMember members;
    private final MacSync sync;
    private final JdbcTemplate db;

    public MacController(CurrentMember members, MacSync sync, JdbcTemplate db) {
        this.members = members;
        this.sync = sync;
        this.db = db;
    }

    public record Request(String account, String member, String device, String kind, Map<String,String> known,
                          List<MacSync.Change> changes, String digest, byte[] data) {}

    private void verify(Request r, HttpServletRequest http, String allowed) {
        if (r.account() == null || r.member() == null || r.member().isBlank()
                || !r.account().equals(members.accountId(http)) || !r.member().equals(members.id(http)))
            throw new UnauthorizedException("请重新登录原账号");
        if (Arrays.stream(allowed.split(",")).map(String::trim).noneMatch(r.member()::equals))
            throw new ForbiddenException("该账号尚未开放此 Mac 功能");
        if (r.device() == null || !r.device().matches("[a-f0-9]{32}")) throw new BadRequestException("设备标识无效");
    }

    @PostMapping("/sync/status")
    public ApiResponse<?> status(@RequestBody Request r, HttpServletRequest http) {
        verify(r,http,syncMembers);
        return ApiResponse.ok(Map.of(
                "device", r.device(),
                "protocol", 1,
                "partner", sync.partner(r.member()),
                "fingerprints", sync.fingerprints(r.member()),
                "receipts", db.queryForObject(
                        "SELECT COUNT(*) FROM mac_sync_receipt WHERE account_id=? AND member_id=? AND device=?",
                        Long.class, r.account(), r.member(), r.device())));
    }

    @PostMapping({"/sync/bootstrap","/sync/pull"})
    public ApiResponse<?> pull(@RequestBody Request r, HttpServletRequest http) {
        verify(r,http,syncMembers);
        if (r.kind()==null || r.known()==null) throw new BadRequestException("缺少同步目录");
        return ApiResponse.ok(sync.pull(r.member(),r.kind(),r.known()));
    }

    @PostMapping("/sync/push")
    public ApiResponse<?> push(@RequestBody Request r, HttpServletRequest http) {
        verify(r,http,syncMembers);
        if (r.changes()==null || r.changes().isEmpty() || r.changes().size()>30) throw new BadRequestException("每批限 1 至 30 条");
        List<Object> results = new ArrayList<>();
        for (var change : r.changes()) {
            try { results.add(sync.write(r.account(),r.member(),r.device(),change)); }
            catch (ConflictException e) { results.add(Map.of("error","conflict")); }
            catch (NotFoundException | ForbiddenException e) { results.add(Map.of("error","missing")); }
            catch (BadRequestException e) { results.add(Map.of("error","invalid")); }
        }
        return ApiResponse.ok(results);
    }

    @PostMapping("/backups")
    @org.springframework.transaction.annotation.Transactional
    public ApiResponse<?> backups(@RequestBody Request r, HttpServletRequest http) {
        verify(r,http,backupMembers);
        if (r.digest()==null) return ApiResponse.ok(db.queryForList("""
            SELECT digest,created_at AS created,COALESCE(total_bytes,OCTET_LENGTH(ciphertext)) AS size, total_bytes IS NOT NULL AS chunked FROM mac_backup
            WHERE account_id=? AND member_id=? ORDER BY created_at DESC
            """,r.account(),r.member()));
        if (!r.digest().matches("[0-9a-f]{64}")) throw new BadRequestException("无效摘要");
        if (r.data()==null) {
            var rows = db.query("SELECT ciphertext FROM mac_backup WHERE account_id=? AND member_id=? AND digest=?",
                    (rs,i)->rs.getBytes(1),r.account(),r.member(),r.digest());
            if (rows.isEmpty()) throw new NotFoundException("备份不存在");
            return ApiResponse.ok(rows.get(0));
        }
        if (r.data().length<4096 || r.data().length>32*1024*1024 || !MacSync.hash(r.data()).equals(r.digest()))
            throw new BadRequestException("备份大小或摘要错误");
        db.update("""
            INSERT INTO mac_backup(account_id,member_id,device,digest,ciphertext) VALUES (?,?,?,?,?)
            ON DUPLICATE KEY UPDATE digest=digest
            """,r.account(),r.member(),r.device(),r.digest(),r.data());
        retain(r);
        return ApiResponse.ok(r.digest());
    }

    public record Piece(String account, String member, String device, String digest, int index, byte[] data) {}
    private static final int PART = 1024 * 1024;

    @PostMapping("/backups/{action:put|finish|get}")
    @org.springframework.transaction.annotation.Transactional
    public ApiResponse<?> piece(@PathVariable String action, @RequestBody Piece p, HttpServletRequest http) {
        var r = new Request(p.account(),p.member(),p.device(),null,null,null,p.digest(),null);
        verify(r,http,backupMembers);
        if (p.digest()==null || !p.digest().matches("[a-f0-9]{64}") || p.index()<0 || p.index()>=16384)
            throw new BadRequestException("分片参数无效");
        if ("get".equals(action)) {
            var bytes = db.query("""
                SELECT p.ciphertext FROM mac_backup_piece p JOIN mac_backup b
                  ON b.account_id=p.account_id AND b.member_id=p.member_id AND b.device=p.device AND b.digest=p.digest
                WHERE p.account_id=? AND p.member_id=? AND p.digest=? AND p.part_no=?
                """, (rs,i)->rs.getBytes(1), p.account(),p.member(),p.digest(),p.index());
            if (bytes.isEmpty()) throw new NotFoundException("备份分片不存在");
            return ApiResponse.ok(bytes.get(0));
        }
        // Published ciphertext is immutable. Retried requests return the original digest.
        if (db.queryForList("SELECT digest FROM mac_backup WHERE account_id=? AND member_id=? AND digest=? FOR UPDATE",
                p.account(),p.member(),p.digest()).size()>0) return ApiResponse.ok(p.digest());
        if ("put".equals(action)) {
            if (p.data()==null || p.data().length==0 || p.data().length>PART)
                throw new BadRequestException("分片大小无效");
            if (p.index()==0) db.update("""
                DELETE FROM mac_backup_piece WHERE account_id=? AND member_id=? AND device=? AND created_at<?
                AND NOT EXISTS (SELECT 1 FROM mac_backup b WHERE b.account_id=mac_backup_piece.account_id
                    AND b.member_id=mac_backup_piece.member_id AND b.digest=mac_backup_piece.digest AND b.device=mac_backup_piece.device)
                """,p.account(),p.member(),p.device(),java.sql.Timestamp.from(java.time.Instant.now().minusSeconds(86400)));
            db.update("""
                INSERT INTO mac_backup_piece(account_id,member_id,device,digest,part_no,ciphertext)
                VALUES(?,?,?,?,?,?) ON DUPLICATE KEY UPDATE ciphertext=?
                """,p.account(),p.member(),p.device(),p.digest(),p.index(),p.data(),p.data());
            return ApiResponse.ok(p.index());
        }
        java.security.MessageDigest sha;
        try { sha=java.security.MessageDigest.getInstance("SHA-256"); }
        catch (java.security.NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
        long size=0;
        for (int i=0;i<=p.index();i++) {
            var bytes=db.query("""
                SELECT ciphertext FROM mac_backup_piece WHERE account_id=? AND member_id=? AND device=?
                    AND digest=? AND part_no=? FOR UPDATE
                """,(rs,n)->rs.getBytes(1),p.account(),p.member(),p.device(),p.digest(),i);
            if (bytes.isEmpty() || (i<p.index() && bytes.get(0).length!=PART)) throw new BadRequestException("缺少备份分片");
            sha.update(bytes.get(0));
            size+=bytes.get(0).length;
        }
        if (size<4096 || !HexFormat.of().formatHex(sha.digest()).equals(p.digest()))
            throw new BadRequestException("备份摘要不匹配");
        db.update("""
            INSERT INTO mac_backup(account_id,member_id,device,digest,ciphertext,total_bytes) VALUES (?,?,?,?,?,?)
            """,p.account(),p.member(),p.device(),p.digest(),new byte[0],size);
        retain(r);
        return ApiResponse.ok(p.digest());
    }

    private record Snapshot(String digest,LocalDate day) {}

    private void retain(Request request) {
        var snapshots = db.query("""
            SELECT digest,created_at FROM mac_backup WHERE account_id=? AND member_id=? AND device=?
            ORDER BY created_at DESC,digest DESC FOR UPDATE
            """, (rs,i)->new Snapshot(rs.getString(1),rs.getDate(2).toLocalDate()),
            request.account(),request.member(),request.device());
        Set<LocalDate> days=new HashSet<>(), weeks=new HashSet<>();
        Set<YearMonth> months=new HashSet<>();
        for(var snapshot:snapshots){
            var day=snapshot.day();
            boolean daily=days.size()<30 && days.add(day);
            boolean weekly=weeks.size()<12 && weeks.add(day.with(DayOfWeek.MONDAY));
            boolean monthly=months.size()<12 && months.add(YearMonth.from(day));
            if (!daily && !weekly && !monthly && !request.digest().equals(snapshot.digest())) {
                db.update("DELETE FROM mac_backup_piece WHERE account_id=? AND member_id=? AND device=? AND digest=?",
                        request.account(),request.member(),request.device(),snapshot.digest());
                db.update("DELETE FROM mac_backup WHERE account_id=? AND member_id=? AND device=? AND digest=?",
                        request.account(),request.member(),request.device(),snapshot.digest());
            }
        }
    }
}
