package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class DesktopReleaseVersionServiceTest {

    @Test
    void comparesSemverIncludingPrereleaseAndBuildMetadata() {
        assertThat(DesktopReleaseVersionService.isOutdated("2.0.0-alpha.1536", "2.0.0-alpha.1537")).isTrue();
        assertThat(DesktopReleaseVersionService.isOutdated("2.0.0-alpha.9", "2.0.0-alpha.10")).isTrue();
        assertThat(DesktopReleaseVersionService.isOutdated("2.0.0-alpha.1537", "2.0.0")).isTrue();
        assertThat(DesktopReleaseVersionService.isOutdated("2.0.0-alpha.1537", "2.0.0-alpha.1537")).isFalse();
        assertThat(DesktopReleaseVersionService.isOutdated("2.0.0", "2.0.0-alpha.1537")).isFalse();
        assertThat(DesktopReleaseVersionService.isOutdated("v2.0.0-alpha.1536+rebuilt", "2.0.0-alpha.1537")).isTrue();
        assertThat(DesktopReleaseVersionService.isOutdated("invalid", "2.0.0-alpha.1537")).isFalse();
    }

    @Test
    void readsLatestVersionPreferringPairedManifestThenPlatform(@TempDir Path root) throws Exception {
        ObjectMapper json = new ObjectMapper();
        DesktopReleaseVersionService service = new DesktopReleaseVersionService(json, root.toString());
        assertThat(service.latestVersion("mac")).isNull();

        Path macDir = Files.createDirectories(root.resolve("mac"));
        Files.writeString(macDir.resolve("latest.json"), "{\"version\":\"2.0.0-alpha.1536\"}");
        assertThat(service.latestVersion("mac")).isEqualTo("2.0.0-alpha.1536");
        assertThat(service.latestVersion("windows")).isNull();

        Files.writeString(root.resolve("latest.json"), "{\"version\":\"2.0.0-alpha.1537\"}");
        assertThat(service.latestVersion("mac")).isEqualTo("2.0.0-alpha.1537");
        assertThat(service.latestVersion("windows")).isEqualTo("2.0.0-alpha.1537");
    }
}
