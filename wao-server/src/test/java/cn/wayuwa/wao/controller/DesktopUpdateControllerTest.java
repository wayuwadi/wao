package cn.wayuwa.wao.controller;

import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ForbiddenException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.web.MockHttpServletRequest;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class DesktopUpdateControllerTest {
    @Test void servesOnlyAuthorizedPlatformFiles(@TempDir Path root) throws Exception {
        var session = mock(CurrentMember.class);
        var request = new MockHttpServletRequest();
        var controller = new DesktopUpdateController(session, "one, two", root.toString());
        when(session.id(request)).thenReturn("other");
        assertThrows(ForbiddenException.class, () -> controller.get("mac","latest.json",request));
        when(session.id(request)).thenReturn("two");
        assertEquals(204, controller.get("mac","latest.json",request).getStatusCode().value());
        var dir = Files.createDirectory(root.resolve("mac"));
        Files.writeString(dir.resolve("latest.json"), "{}");
        var archive = "WAO-2.0.0-alpha.8.app.tar.gz";
        Files.writeString(dir.resolve(archive), "signed-bytes");
        Files.writeString(dir.resolve("WAO-2.0.0-setup.exe"), "windows");
        assertEquals(200, controller.get("mac","latest.json",request).getStatusCode().value());
        assertEquals("signed-bytes", Files.readString(controller.get("mac",archive,request).getBody().getFile().toPath()));
        assertEquals(404, controller.get("mac","WAO-2.0.0-setup.exe",request).getStatusCode().value());
        assertEquals(404, controller.get("../mac","latest.json",request).getStatusCode().value());
        assertEquals(404, controller.get("mac","../latest.json",request).getStatusCode().value());
        request.addHeader("Authorization", "Bearer example");
        assertThrows(ForbiddenException.class, () -> controller.get("mac","latest.json",request));
    }
}
