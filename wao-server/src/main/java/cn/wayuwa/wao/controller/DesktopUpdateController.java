package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ForbiddenException;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.Arrays;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.io.ByteArrayResource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.CacheControl;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RestController;

/** Tauri consumes the raw manifest and signed bytes. No public or token-based download. */
@RestController
public class DesktopUpdateController {
    private final CurrentMember members;
    private final Path root;
    private final String allowed;

    public DesktopUpdateController(CurrentMember members,
            @Value("${wao.mac.sync-members:}") String allowed,
            @Value("${wao.desktop.release-dir:${user.home}/.wao/desktop-releases}") String root) {
        this.members = members;
        this.allowed = allowed;
        this.root = Path.of(root);
    }

    @GetMapping("/api/desktop-updates/{platform}/{name}")
    public ResponseEntity<Resource> get(@PathVariable String platform, @PathVariable String name,
                                                  HttpServletRequest request) throws IOException {
        String member = members.id(request);
        if (member == null || member.isBlank() || request.getHeader("Authorization") != null
                || Arrays.stream(allowed.split(",")).map(String::trim).noneMatch(member::equals))
            throw new ForbiddenException("此账号未开放桌面更新");
        if (!platform.equals("mac") && !platform.equals("windows")) return ResponseEntity.notFound().build();
        boolean manifest = name.equals("latest.json");
        String suffix = platform.equals("mac") ? "[.]app[.]tar[.]gz" : "-setup[.]exe";
        if (!manifest && !name.matches("WAO-[0-9]+[.][0-9]+[.][0-9]+(-[a-zA-Z0-9.-]+)?" + suffix))
            return ResponseEntity.notFound().build();
        Path directory = root.resolve(platform);
        // Both platform URLs see one atomic release switch. Keep the old layout
        // readable until the first paired release, including in-flight downloads.
        Path paired = root.resolve("latest.json");
        Path file = manifest && Files.exists(paired, LinkOption.NOFOLLOW_LINKS)
                ? paired : directory.resolve(name);
        if (Files.isSymbolicLink(directory) || !Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS))
            return manifest ? ResponseEntity.noContent().cacheControl(CacheControl.noStore()).build()
                    : ResponseEntity.notFound().build();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .contentType(manifest ? MediaType.APPLICATION_JSON : MediaType.APPLICATION_OCTET_STREAM)
                .body(manifest ? new ByteArrayResource(Files.readAllBytes(file)) : new FileSystemResource(file));
    }
}
