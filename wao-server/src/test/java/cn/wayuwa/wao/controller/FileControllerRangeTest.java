package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import cn.wayuwa.wao.auth.AuthSessionManager;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.domain.FileBlobEntity;
import cn.wayuwa.wao.service.DownloadTicketService;
import cn.wayuwa.wao.service.FileService;
import cn.wayuwa.wao.service.ProjectService;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;

class FileControllerRangeTest {
    private final FileService files = mock(FileService.class);
    private final FileController controller = new FileController(files, mock(CurrentMember.class),
            mock(DownloadTicketService.class), mock(AuthSessionManager.class), mock(ProjectService.class));

    @Test
    void byteRangeKeepsPartialResponseContractAndReadsOnlyRequestedBytes() {
        FileBlobEntity metadata = media();
        when(files.metadata("f1")).thenReturn(metadata);
        when(files.readRange(metadata, 10, 19)).thenReturn(new byte[10]);

        var response = controller.stream("f1", "bytes=10-19");

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.PARTIAL_CONTENT);
        assertThat(response.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE)).isEqualTo("bytes 10-19/100");
        assertThat(response.getHeaders().getContentLength()).isEqualTo(10);
        assertThat(response.getBody()).hasSize(10);
        verify(files).readRange(metadata, 10, 19);
        verify(files, never()).raw("f1");
    }

    @Test
    void invalidRangeReturns416WithoutReadingFileBytes() {
        FileBlobEntity metadata = media();
        when(files.metadata("f1")).thenReturn(metadata);

        var response = controller.stream("f1", "bytes=100-");

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.REQUESTED_RANGE_NOT_SATISFIABLE);
        assertThat(response.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE)).isEqualTo("bytes */100");
        verify(files, never()).raw("f1");
    }

    @Test
    void singleAndTwoByteProbesAndVideoFormatsReturnExpectedHeaders() {
        FileBlobEntity metadata = media();
        when(files.metadata("f1")).thenReturn(metadata);
        when(files.readRange(metadata, 0, 0)).thenReturn(new byte[]{1});
        when(files.readRange(metadata, 0, 1)).thenReturn(new byte[]{1, 2});

        var one = controller.stream("f1", "bytes=0-0");
        assertThat(one.getStatusCode()).isEqualTo(HttpStatus.PARTIAL_CONTENT);
        assertThat(one.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE)).isEqualTo("bytes 0-0/100");
        assertThat(one.getHeaders().getFirst(HttpHeaders.ACCEPT_RANGES)).isEqualTo("bytes");
        assertThat(one.getHeaders().getFirst(HttpHeaders.CONTENT_DISPOSITION)).startsWith("inline");
        assertThat(one.getHeaders().getFirst("X-Content-Type-Options")).isEqualTo("nosniff");
        assertThat(one.getBody()).hasSize(1);

        var two = controller.stream("f1", "bytes=0-1");
        assertThat(two.getStatusCode()).isEqualTo(HttpStatus.PARTIAL_CONTENT);
        assertThat(two.getHeaders().getFirst(HttpHeaders.CONTENT_RANGE)).isEqualTo("bytes 0-1/100");
        assertThat(two.getBody()).hasSize(2);

        for (var item : new String[][]{
                {"clip.mov", "application/octet-stream", "video/quicktime"},
                {"clip.webm", "application/octet-stream", "video/webm"},
                {"clip.m4v", "video/x-m4v", "video/x-m4v"},
                {"clip.ogv", "application/octet-stream", "video/ogg"},
        }) {
            FileBlobEntity entity = new FileBlobEntity();
            entity.setId("v");
            entity.setName(item[0]);
            entity.setContentType(item[1]);
            entity.setContent(new byte[]{1, 2, 3});
            entity.setByteSize(3L);
            when(files.raw("v")).thenReturn(entity);
            var ok = controller.stream("v", null);
            assertThat(ok.getStatusCode()).isEqualTo(HttpStatus.OK);
            assertThat(ok.getHeaders().getContentType().toString()).isEqualTo(item[2]);
            assertThat(ok.getHeaders().getFirst(HttpHeaders.ACCEPT_RANGES)).isEqualTo("bytes");
            assertThat(ok.getHeaders().getFirst(HttpHeaders.CONTENT_DISPOSITION)).startsWith("inline");
        }
    }

    private static FileBlobEntity media() {
        FileBlobEntity metadata = new FileBlobEntity();
        metadata.setId("f1");
        metadata.setName("clip.mp4");
        metadata.setContentType("video/mp4");
        metadata.setByteSize(100L);
        return metadata;
    }
}
