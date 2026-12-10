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
    @Test void uiUsesTheSameSessionAndImmutableNames(@TempDir Path root) throws Exception {
        var members = mock(CurrentMember.class);
        var request = new MockHttpServletRequest();
        var controller = new DesktopUpdateController(members, "allowed", root.toString());
        assertThrows(ForbiddenException.class, () -> controller.ui("latest.json", request));
        when(members.id(request)).thenReturn("allowed");
        assertEquals(204, controller.ui("latest.json", request).getStatusCode().value());
        var dir = Files.createDirectories(root.resolve("ui/dev"));
        var name = "a".repeat(64) + ".zip";
        Files.writeString(dir.resolve(name), "fixture");
        Files.writeString(dir.resolve("latest.json"), "{}");
        assertEquals(200, controller.ui(name, request).getStatusCode().value());
        assertEquals("no-store", controller.ui("latest.json", request).getHeaders().getCacheControl());
        assertEquals(404, controller.ui("../latest.json", request).getStatusCode().value());
        Files.writeString(root.resolve("latest.json"), "{\"version\":\"2.3.0\"}");
        assertEquals("/api/desktop-updates/mac/WAO-2.3.0.app.tar.gz",
                controller.get("mac", "download", request).getHeaders().getLocation().toString());
        assertEquals("/api/desktop-updates/windows/WAO-2.3.0-setup.exe",
                controller.get("windows", "download", request).getHeaders().getLocation().toString());
        request.setParameter("abi", "b".repeat(64));
        assertEquals(204, controller.ui("latest.json", request).getStatusCode().value());
        Files.createDirectories(dir.resolve("compatible"));
        Files.writeString(dir.resolve("compatible/" + "b".repeat(64) + ".json"), "compatible");
        assertArrayEquals("compatible".getBytes(), controller.ui("latest.json", request).getBody().getContentAsByteArray());
        request.setParameter("abi", "../bad");
        assertEquals(400, controller.ui("latest.json", request).getStatusCode().value());
        request.addHeader("Authorization", "Bearer example");
        assertThrows(ForbiddenException.class, () -> controller.ui(name, request));
    }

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
        Files.writeString(root.resolve("latest.json"), "paired");
        for (String platform : new String[]{"mac", "windows"}) {
            var response = controller.get(platform, "latest.json", request);
            assertEquals("no-store", response.getHeaders().getCacheControl());
            assertArrayEquals("paired".getBytes(), response.getBody().getContentAsByteArray());
        }
        Files.createDirectory(root.resolve("windows"));
        Files.writeString(root.resolve("windows/WAO-2.0.0-setup.exe"), "nsis");
        assertEquals(200, controller.get("windows", "WAO-2.0.0-setup.exe", request).getStatusCode().value());
        assertEquals(404, controller.get("windows", archive, request).getStatusCode().value());
        assertEquals(200, controller.get("mac", archive, request).getStatusCode().value());
        request.addHeader("Authorization", "Bearer example");
        assertThrows(ForbiddenException.class, () -> controller.get("mac","latest.json",request));
    }
}
