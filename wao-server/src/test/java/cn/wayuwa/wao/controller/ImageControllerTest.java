package cn.wayuwa.wao.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import cn.wayuwa.wao.auth.AuthInterceptor;
import cn.wayuwa.wao.auth.AuthProperties;
import cn.wayuwa.wao.auth.AuthSessionManager;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.ImageBlobEntity;
import cn.wayuwa.wao.mapper.ImageBlobMapper;
import cn.wayuwa.wao.service.ContentService;
import cn.wayuwa.wao.service.FileSettingsService;
import cn.wayuwa.wao.service.ImageService;
import cn.wayuwa.wao.service.NoteAssetPrivacyService;
import cn.wayuwa.wao.service.ProjectService;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class ImageControllerTest {
    private final ImageService images = mock(ImageService.class);
    private final ImageController controller = new ImageController(images, mock(CurrentMember.class), mock(ProjectService.class));

    @Test
    void privateOriginalAndPreviewUsePrivateNoCacheWithEtagAndNeverPublic() {
        var request = new MockHttpServletRequest();
        request.setAttribute("wao.private-note-asset", true);
        var image = new ImageBlobEntity();
        image.setId("image"); image.setContentType("image/png"); image.setContentHash("hash-raw"); image.setContent(new byte[]{1});
        when(images.raw("image")).thenReturn(image);
        when(images.preview("image")).thenReturn(new ImageService.Preview("image/png", new byte[]{2}, "\"preview-hash\""));

        for (var response : List.of(controller.raw("image", request), controller.preview("image", request))) {
            assertThat(response.getHeaders().getCacheControl()).contains("no-cache", "private").doesNotContain("public");
            assertThat(response.getHeaders().getETag()).isNotBlank();
            assertThat(response.getHeaders().getFirst("X-Robots-Tag")).isEqualTo("noindex, nofollow, noarchive");
            assertThat(response.getHeaders().getFirst("Referrer-Policy")).isEqualTo("no-referrer");
            assertThat(response.getHeaders().getFirst("X-Content-Type-Options")).isEqualTo("nosniff");
            assertThat(response.getHeaders().getFirst("Content-Security-Policy"))
                    .isEqualTo("sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
        }
    }

    @Test
    void publicThumbnailRetainsShortPublicCachingAndReturnsEtag() {
        when(images.preview("image")).thenReturn(new ImageService.Preview("image/jpeg", new byte[]{2}));
        var response = controller.preview("image", new MockHttpServletRequest());
        assertThat(response.getHeaders().getCacheControl()).contains("public", "max-age=3600");
        assertThat(response.getHeaders().getETag()).startsWith("\"preview-");
    }

    @Test
    void conditionalIfNoneMatchReturns304FromMetadataWithoutReadingBinaryBytes() {
        var meta = new ImageBlobEntity();
        meta.setId("img1");
        meta.setContentHash("abc123");
        meta.setPreviewKey("previews/img1/prev456");
        when(images.metadata("img1")).thenReturn(meta);

        var rawReq = new MockHttpServletRequest("GET", "/api/images/img1/raw");
        rawReq.addHeader(HttpHeaders.IF_NONE_MATCH, "\"raw-abc123\"");
        var rawResp = controller.raw("img1", rawReq);
        assertThat(rawResp.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(rawResp.getHeaders().getETag()).isEqualTo("\"raw-abc123\"");
        assertThat(rawResp.getBody()).isNull();
        verify(images, never()).raw("img1");

        var prevReq = new MockHttpServletRequest("GET", "/api/images/img1/preview");
        prevReq.addHeader(HttpHeaders.IF_NONE_MATCH, "W/\"preview-prev456\"");
        var prevResp = controller.preview("img1", prevReq);
        assertThat(prevResp.getStatusCode()).isEqualTo(HttpStatus.NOT_MODIFIED);
        assertThat(prevResp.getHeaders().getETag()).isEqualTo("\"preview-prev456\"");
        assertThat(prevResp.getBody()).isNull();
        verify(images, never()).preview("img1");
    }

    @Test
    void privateImageConditionalRequestStillEnforcesAuthAndReusesSinglePermissionCheck() throws Exception {
        var sessions = mock(AuthSessionManager.class);
        var privacy = mock(NoteAssetPrivacyService.class);
        when(privacy.isPrivate("images", "secret")).thenReturn(true);

        var blobMapper = mock(ImageBlobMapper.class);
        var meta = new ImageBlobEntity();
        meta.setId("secret"); meta.setContentType("image/png"); meta.setContentHash("secret-hash");
        meta.setByteSize(3L); meta.setContent(new byte[]{1, 2, 3});
        when(blobMapper.findMeta("secret")).thenReturn(meta);
        when(blobMapper.selectById("secret")).thenReturn(meta);

        var realImageService = new ImageService(blobMapper, mock(ContentService.class), mock(FileSettingsService.class));
        ReflectionTestUtils.setField(realImageService, "knowledgeAssets", privacy);
        var realController = new ImageController(realImageService, mock(CurrentMember.class), mock(ProjectService.class));
        var interceptor = new AuthInterceptor(new AuthProperties(true, false), sessions, privacy);
        var http = MockMvcBuilders.standaloneSetup(realController)
                .setControllerAdvice(new GlobalExceptionHandler(), new NotePrivacyResponseAdvice())
                .addInterceptors(interceptor)
                .build();

        // 1) Unauthenticated request WITH matching If-None-Match MUST get 404 (never 304) and private, no-store.
        http.perform(get("/api/images/secret/raw").header(HttpHeaders.IF_NONE_MATCH, "\"raw-secret-hash\""))
                .andExpect(status().isNotFound())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "private, no-store"));

        // 2) Authenticated but unauthorized member WITH matching If-None-Match MUST get 404 (never 304).
        when(sessions.currentAccountId(any())).thenReturn("acc-other");
        doThrow(new NotFoundException("资源不存在或无权访问")).when(privacy).requireRead("images", "secret");
        http.perform(get("/api/images/secret/raw").header(HttpHeaders.IF_NONE_MATCH, "\"raw-secret-hash\""))
                .andExpect(status().isNotFound())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "private, no-store"));

        // 3) Authorized member gets 200 with ETag & private, no-cache; requireRead runs ONLY once (reused in ImageService).
        reset(privacy);
        when(privacy.isPrivate("images", "secret")).thenReturn(true);
        var okResult = http.perform(get("/api/images/secret/raw"))
                .andExpect(status().isOk())
                .andExpect(header().string(HttpHeaders.ETAG, "\"raw-secret-hash\""))
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "private, no-cache"))
                .andExpect(header().string("X-Robots-Tag", "noindex, nofollow, noarchive"))
                .andExpect(header().string("Referrer-Policy", "no-referrer"))
                .andExpect(content().bytes(new byte[]{1, 2, 3}))
                .andReturn();
        assertThat(okResult.getResponse().getHeaders(HttpHeaders.CACHE_CONTROL)).containsExactly("private, no-cache");
        verify(privacy, times(1)).requireRead("images", "secret");

        // 4) Authorized member with matching If-None-Match gets 304 without reading blob content; requireRead runs once.
        reset(privacy);
        when(privacy.isPrivate("images", "secret")).thenReturn(true);
        var notModified = http.perform(get("/api/images/secret/raw").header(HttpHeaders.IF_NONE_MATCH, "\"raw-secret-hash\""))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.ETAG, "\"raw-secret-hash\""))
                .andExpect(header().string("X-Robots-Tag", "noindex, nofollow, noarchive"))
                .andExpect(content().bytes(new byte[0]))
                .andReturn();
        assertThat(notModified.getResponse().getHeader(HttpHeaders.CACHE_CONTROL))
                .contains("private", "no-cache").doesNotContain("public");
        verify(privacy, times(1)).requireRead("images", "secret");
        // selectById was only called once (during step 3's 200), not during step 4's 304!
        verify(blobMapper, times(1)).selectById("secret");
    }

    @Test
    void svgOriginalAndPreviewAreSandboxedWithoutChangingTheUploadedContent() throws Exception {
        byte[] svg = "<svg xmlns=\"http://www.w3.org/2000/svg\"><style>rect{fill:red}</style><rect width=\"10\" height=\"10\"/></svg>"
                .getBytes(StandardCharsets.UTF_8);
        var original = new ImageBlobEntity(); original.setContentType("image/svg+xml"); original.setContent(svg);
        when(images.raw("vector")).thenReturn(original);
        when(images.preview("vector")).thenReturn(new ImageService.Preview("image/svg+xml", svg));
        var http = MockMvcBuilders.standaloneSetup(controller).build();
        for (String variant : List.of("raw", "preview")) {
            http.perform(get("/api/images/vector/" + variant))
                    .andExpect(status().isOk())
                    .andExpect(content().bytes(svg))
                    .andExpect(header().string("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"))
                    .andExpect(header().string("X-Content-Type-Options", "nosniff"));
        }
    }

    @Test
    void uploadMarksChatTodoImagesAsPrivate() {
        var privacy = mock(NoteAssetPrivacyService.class);
        var currentMember = mock(CurrentMember.class);
        var req = new MockHttpServletRequest("POST", "/api/images");
        when(currentMember.id(req)).thenReturn("m1");
        var ctrl = new ImageController(images, currentMember, mock(ProjectService.class));
        ReflectionTestUtils.setField(ctrl, "noteAssets", privacy);
        var file = new org.springframework.mock.web.MockMultipartFile("file", "image.png", "image/png", new byte[]{1, 2});
        var dto = new cn.wayuwa.wao.dto.ImageItemDto("img-1", "image.png", "2 B", "刚刚",
                ImageService.CHAT_TODO_SOURCE, "/api/images/img-1/raw", "#fff", "#eee", null);
        when(images.upload(file, ImageService.CHAT_TODO_SOURCE, null)).thenReturn(dto);

        ctrl.upload(file, ImageService.CHAT_TODO_SOURCE, null, req);

        verify(privacy).privateUpload("images", "img-1");
        verify(privacy, never()).personalUpload(any(), any(), any());
    }
}
