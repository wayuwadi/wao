package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.dto.FileSettingsDto;
import cn.wayuwa.wao.service.PrivateMaterialService.Version;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.mock.web.MockMultipartFile;
import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import cn.wayuwa.wao.auth.*;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.controller.PrivateMaterialController;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import com.fasterxml.jackson.databind.ObjectMapper;

class PrivateMaterialServiceTest {
    private JdbcTemplate db;
    private PrivateMaterialService files;
    private MaterialShareService shares;
    private String id;
    @BeforeEach void setup() throws Exception {
        db = new JdbcTemplate(new DriverManagerDataSource("jdbc:h2:mem:"+UUID.randomUUID()+";MODE=MySQL;DB_CLOSE_DELAY=-1","sa",""));
        var sql = new ClassPathResource("db/migration/V241__private_material_versions_and_shares.sql")
            .getContentAsString(StandardCharsets.UTF_8).replace(" CHARACTER SET ascii COLLATE ascii_bin","")
            .replace(" ENGINE=InnoDB DEFAULT CHARSET=utf8mb4","");
        for(String statement:sql.split(";"))if(!statement.isBlank())db.execute(statement);
        files=new PrivateMaterialService(db,new DisabledBinaryObjectStore(),new FileSettingsService(null){
            @Override public FileSettingsDto get() { return new FileSettingsDto(1,1,true); }
        });
        shares=new MaterialShareService(db,files);
        id=files.upload("owner",null,0,file("first")).id();
    }
    private MockMultipartFile file(String name) {
        return new MockMultipartFile("file",name+".txt","text/plain",name.getBytes(StandardCharsets.UTF_8));
    }
    private String share(boolean follow) {
        return shares.create("owner", new MaterialShareService.Create("公开材料",follow,7,List.of(new Version(id,1))));
    }
    @Test void anonymousReadsRequireASingleUseTicketForThisExactVersion() throws Exception {
        var tickets = new DownloadTicketService(new FileSettingsService(null) {
            @Override public boolean captchaEnabled() { return false; }
        });
        var sessions = new AuthSessionManager(null);
        var api = MockMvcBuilders.standaloneSetup(new PrivateMaterialController(
                new CurrentMember(sessions,null),files,shares,tickets))
            .addInterceptors(new AuthInterceptor(new AuthProperties(true,false),sessions))
            .setControllerAdvice(new GlobalExceptionHandler()).build();
        String token=share(false);
        String base="/api/share/materials/"+token, item=base+"/1/1";
        api.perform(get("/api/materials/files")).andExpect(status().isUnauthorized());
        api.perform(delete("/api/materials/shares/"+token)).andExpect(status().isUnauthorized());
        api.perform(get(base)).andExpect(status().isOk()).andExpect(jsonPath("$.data.items[0].id").doesNotExist())
            .andExpect(jsonPath("$.data.items[0].name").value("first.txt"))
            .andExpect(header().string("Cache-Control","no-store"));
        api.perform(get(item).param("ticket","fake")).andExpect(status().isBadRequest());
        api.perform(post(base+"/2/1/challenge")).andExpect(status().isNotFound());
        var json=new ObjectMapper();
        var question=api.perform(post(item+"/challenge")).andExpect(status().isOk())
            .andReturn().getResponse().getContentAsString();
        String key=json.readTree(question).at("/data/challengeId").asText();
        var reply=api.perform(post(item+"/ticket").contentType("application/json")
                .content(json.writeValueAsBytes(java.util.Map.of("challengeId",key,"answer",""))))
            .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        String ticket=json.readTree(reply).at("/data/ticket").asText();
        api.perform(get(item).param("ticket",ticket)).andExpect(status().isOk())
            .andExpect(header().string("X-Content-Type-Options","nosniff"))
            .andExpect(content().bytes("first".getBytes(StandardCharsets.UTF_8)));
        api.perform(get(item).param("ticket",ticket)).andExpect(status().isBadRequest());
        String pending=tickets.redeem(shares.ticketKey(token,1,1),
            tickets.issueChallenge(shares.ticketKey(token,1,1)).challengeId(),"");
        shares.revoke("owner",token);
        api.perform(get(item).param("ticket",pending)).andExpect(status().isNotFound());
        api.perform(post(item+"/challenge")).andExpect(status().isNotFound());
    }

    @Test void corruptedOrOversizeContentCannotBeReturned() {
        assertThrows(BadRequestException.class,()->files.upload("owner",null,0,
            new MockMultipartFile("file","big.zip",null,new byte[1048577])));
        db.update("UPDATE material_version SET content=? WHERE file_id=?","false".getBytes(),id);
        assertThrows(org.springframework.web.server.ResponseStatusException.class,()->files.read("owner",id,1));
    }

    @Test void snapshotsAndLiveSharesHaveDifferentVersions() {
        String fixed=share(false), live=share(true);
        assertEquals(64,live.length());
        files.upload("owner",id,1,file("second"));
        assertThrows(ConflictException.class,()->files.upload("owner",id,1,file("stale")));
        assertThrows(ConflictException.class,()->share(false));
        assertEquals("first.txt",shares.open(fixed).items().get(0).name());
        assertEquals("second.txt",shares.open(live).items().get(0).name());
        assertThrows(NotFoundException.class,()->shares.download(live,1,1));
        assertThrows(NotFoundException.class,()->shares.download(fixed,1,2));
        assertArrayEquals("first".getBytes(),shares.download(fixed,1,1).content());
        assertArrayEquals("second".getBytes(),shares.download(live,1,2).content());
        assertEquals(1,shares.list("owner").get(0).downloads());
        files.restoreVersion("owner",id,2,1);
        assertEquals("first.txt",shares.open(live).items().get(0).name());
        assertEquals(3,files.history("owner",id).size());
    }
    @Test void ownershipExpiryAndRevocationApplyToEveryRead() {
        String token=share(false);
        assertTrue(files.list("other").isEmpty());
        assertTrue(files.history("other",id).isEmpty());
        assertTrue(shares.list("other").isEmpty());
        assertThrows(NotFoundException.class,()->files.read("other",id,1));
        assertThrows(NotFoundException.class,()->files.trash("other",id,1,true));
        assertThrows(NotFoundException.class,()->shares.create("other",new MaterialShareService.Create("x",true,1,List.of(new Version(id,1)))));
        shares.revoke("other",token);
        assertEquals(1,shares.open(token).items().size());
        shares.revoke("owner",token);
        assertThrows(NotFoundException.class,()->shares.download(token,1,1));
        assertThrows(NotFoundException.class,()->shares.open(token));
        String second=share(true);
        db.update("UPDATE material_share SET expires_at='2020-01-01 00:00:00'");
        assertThrows(NotFoundException.class,()->shares.download(second,1,1));
        assertThrows(NotFoundException.class,()->shares.open(second));
    }
    @Test void trashRevokesWholePackageAndDoesNotRevivePublicAccessUponRestore() {
        var other=files.upload("owner",null,0,file("extra"));
        var versions=List.of(new Version(id,1),new Version(other.id(),1));
        var token=shares.create("owner",new MaterialShareService.Create("合同",false,2,versions));
        assertEquals(2,shares.open(token).items().size());
        assertThrows(BadRequestException.class,()->shares.create("owner",new MaterialShareService.Create("x",true,0,versions)));
        files.trash("owner",id,1,true);
        assertThrows(NotFoundException.class,()->files.read("owner",id,1));
        assertThrows(NotFoundException.class,()->shares.download(token,2,1));
        files.trash("owner",id,1,false);
        assertEquals("first.txt",files.read("owner",id,1).name());
        assertThrows(NotFoundException.class,()->shares.open(token));
    }

    @Test void streamSupportsAuthRangeAndVideoMimeWithoutChangingDownloadEndpoint() throws Exception {
        byte[] content = "0123456789abcdef".getBytes(StandardCharsets.UTF_8);
        var video = files.upload("owner", null, 0,
                new MockMultipartFile("file", "demo.mov", "application/octet-stream", content));
        var sessions = new AuthSessionManager(null) {
            @Override public String currentAccountId(jakarta.servlet.http.HttpServletRequest request) {
                return request.getHeader("X-Test-User");
            }
        };
        var current = new CurrentMember(sessions, null) {
            @Override public String id(jakarta.servlet.http.HttpServletRequest request) {
                String user = request.getHeader("X-Test-User");
                if (user == null) throw new cn.wayuwa.wao.common.UnauthorizedException("请先登录");
                return user;
            }
        };
        var tickets = new DownloadTicketService(new FileSettingsService(null) {
            @Override public boolean captchaEnabled() { return false; }
        });
        var api = MockMvcBuilders.standaloneSetup(new PrivateMaterialController(current, files, shares, tickets))
                .setControllerAdvice(new GlobalExceptionHandler()).build();
        String streamPath = "/api/materials/files/" + video.id() + "/versions/1/stream";
        String txtStreamPath = "/api/materials/files/" + id + "/versions/1/stream";

        api.perform(get(streamPath)).andExpect(status().isUnauthorized());
        api.perform(get(streamPath).header("X-Test-User", "other")).andExpect(status().isNotFound());
        api.perform(get(txtStreamPath).header("X-Test-User", "owner")).andExpect(status().isBadRequest());

        api.perform(get(streamPath).header("X-Test-User", "owner"))
                .andExpect(status().isOk())
                .andExpect(header().string("Content-Type", "video/quicktime"))
                .andExpect(header().string("Accept-Ranges", "bytes"))
                .andExpect(header().string("Content-Disposition", org.hamcrest.Matchers.startsWith("inline")))
                .andExpect(header().string("X-Content-Type-Options", "nosniff"))
                .andExpect(content().bytes(content));

        api.perform(get(streamPath).header("X-Test-User", "owner").header("Range", "bytes=0-0"))
                .andExpect(status().isPartialContent())
                .andExpect(header().string("Content-Range", "bytes 0-0/16"))
                .andExpect(content().bytes("0".getBytes(StandardCharsets.UTF_8)));

        api.perform(get(streamPath).header("X-Test-User", "owner").header("Range", "bytes=4-7"))
                .andExpect(status().isPartialContent())
                .andExpect(header().string("Content-Range", "bytes 4-7/16"))
                .andExpect(header().string("Accept-Ranges", "bytes"))
                .andExpect(header().string("Content-Disposition", org.hamcrest.Matchers.startsWith("inline")))
                .andExpect(content().bytes("4567".getBytes(StandardCharsets.UTF_8)));

        api.perform(get(streamPath).header("X-Test-User", "owner").header("Range", "bytes=-3"))
                .andExpect(status().isPartialContent())
                .andExpect(header().string("Content-Range", "bytes 13-15/16"))
                .andExpect(content().bytes("def".getBytes(StandardCharsets.UTF_8)));

        api.perform(get(streamPath).header("X-Test-User", "owner").header("Range", "bytes=16-"))
                .andExpect(status().isRequestedRangeNotSatisfiable())
                .andExpect(header().string("Content-Range", "bytes */16"))
                .andExpect(header().string("Accept-Ranges", "bytes"));

        // 原有下载接口保持 application/octet-stream 与 attachment 不变。
        api.perform(get("/api/materials/files/" + video.id() + "/versions/1").header("X-Test-User", "owner"))
                .andExpect(status().isOk())
                .andExpect(header().string("Content-Type", "application/octet-stream"))
                .andExpect(header().string("Content-Disposition", org.hamcrest.Matchers.startsWith("attachment")));
    }
}
