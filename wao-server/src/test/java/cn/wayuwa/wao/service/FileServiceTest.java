package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.when;
import org.mockito.ArgumentCaptor;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.FileBlobEntity;
import cn.wayuwa.wao.dto.FileSettingsDto;
import cn.wayuwa.wao.mapper.FileBlobMapper;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;

class FileServiceTest {
    @Test void oversizedMarkdownIsRejectedBeforeReadingStoredBytes() {
        var metadata = new FileBlobEntity();
        metadata.setId("large"); metadata.setName("large.md");
        metadata.setByteSize(200L * 1024 * 1024);
        when(mapper.findMeta("large")).thenReturn(metadata);
        assertThatThrownBy(() -> service.preview("large")).hasMessageContaining("2MB");
        verify(mapper, never()).selectById("large");
    }
    private final FileBlobMapper mapper = mock(FileBlobMapper.class);
    private final FileSettingsService settings = mock(FileSettingsService.class);
    private final FileService service = new FileService(mapper, settings);

    private void defaultLimit() {
        when(settings.get()).thenReturn(new FileSettingsDto(50, 10, true));
    }

    @Test
    void uploadPersistsAndReturnsDirectDownloadLink() {
        defaultLimit();
        when(mapper.insert(any(FileBlobEntity.class))).thenReturn(1);
        var file = new MockMultipartFile("file", "../验收.pdf", "application/pdf", "ok".getBytes());

        var item = service.upload(file, "wg");

        assertThat(item.name()).isEqualTo("验收.pdf");
        assertThat(item.contentType()).isEqualTo("application/pdf");
        assertThat(item.link()).endsWith("/download");
        assertThat(item.icon()).isEqualTo("ri-file-pdf-2-line");
        assertThat(item.createdAt()).isNotBlank();
        assertThat(item.byteSize()).isEqualTo(2L);
        verify(mapper).insert(any(FileBlobEntity.class));
    }

    @Test
    void s3UploadAndReadKeepPrivateDownloadContractWithoutMysqlBody() throws Exception {
        defaultLimit();
        BinaryObjectStore objects = mock(BinaryObjectStore.class);
        when(objects.writesEnabled()).thenReturn(true);
        FileService s3 = new FileService(mapper, settings, objects);
        byte[] bytes = "file-body".getBytes();
        String expectedHash = ImageService.sha256(bytes);

        var item = s3.upload(new MockMultipartFile("file", "a.pdf", "application/pdf", bytes), "wg");

        ArgumentCaptor<FileBlobEntity> saved = ArgumentCaptor.forClass(FileBlobEntity.class);
        verify(mapper).insert(saved.capture());
        assertThat(saved.getValue().getContent()).isNull();
        assertThat(saved.getValue().getContentHash()).isEqualTo(expectedHash);
        assertThat(saved.getValue().getObjectKey()).isEqualTo("files/" + item.id() + "/" + expectedHash);
        verify(objects).put(org.mockito.ArgumentMatchers.eq(saved.getValue().getObjectKey()),
                any(java.nio.file.Path.class), org.mockito.ArgumentMatchers.eq((long) bytes.length),
                org.mockito.ArgumentMatchers.eq(expectedHash), org.mockito.ArgumentMatchers.eq("application/pdf"));
        when(mapper.findMeta(item.id())).thenReturn(saved.getValue());
        when(objects.openStream(saved.getValue().getObjectKey())).thenReturn(new java.io.ByteArrayInputStream(bytes));
        var resource = s3.openResource(saved.getValue());
        try (var in = resource.getInputStream()) {
            assertThat(in.readAllBytes()).isEqualTo(bytes);
        }
        assertThat(resource.contentLength()).isEqualTo(bytes.length);
        verify(objects, never()).get(saved.getValue().getObjectKey());
        verify(mapper, never()).selectById(item.id());
        assertThat(item.link()).isEqualTo("/api/files/" + item.id() + "/download");
    }

    @Test
    void uploadStreamsWithoutCallingGetBytesAndCleansStagedTempFile() throws Exception {
        defaultLimit();
        BinaryObjectStore objects = mock(BinaryObjectStore.class);
        when(objects.writesEnabled()).thenReturn(true);
        java.util.concurrent.atomic.AtomicReference<java.nio.file.Path> stagedPath = new java.util.concurrent.atomic.AtomicReference<>();
        java.util.concurrent.atomic.AtomicReference<byte[]> uploadedBytes = new java.util.concurrent.atomic.AtomicReference<>();
        org.mockito.Mockito.doAnswer(invocation -> {
            java.nio.file.Path path = invocation.getArgument(1);
            stagedPath.set(path);
            uploadedBytes.set(java.nio.file.Files.readAllBytes(path));
            return null;
        }).when(objects).put(org.mockito.ArgumentMatchers.anyString(), any(java.nio.file.Path.class),
                org.mockito.ArgumentMatchers.anyLong(), org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.anyString());

        byte[] payload = "streaming-upload-body".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        var streamOnlyFile = mock(org.springframework.web.multipart.MultipartFile.class);
        when(streamOnlyFile.isEmpty()).thenReturn(false);
        when(streamOnlyFile.getSize()).thenReturn((long) payload.length);
        when(streamOnlyFile.getOriginalFilename()).thenReturn("big.bin");
        when(streamOnlyFile.getContentType()).thenReturn("application/octet-stream");
        when(streamOnlyFile.getInputStream()).thenReturn(new java.io.ByteArrayInputStream(payload));
        when(streamOnlyFile.getBytes()).thenThrow(new AssertionError("must not call getBytes()"));

        FileService s3 = new FileService(mapper, settings, objects);
        s3.upload(streamOnlyFile, "wg");

        assertThat(uploadedBytes.get()).isEqualTo(payload);
        assertThat(stagedPath.get()).isNotNull();
        assertThat(java.nio.file.Files.exists(stagedPath.get())).isFalse();
        verify(streamOnlyFile, never()).getBytes();
    }

    @Test
    void openResourceFallsBackToMysqlCopyWhenS3StreamFails() throws Exception {
        BinaryObjectStore objects = mock(BinaryObjectStore.class);
        FileService s3 = new FileService(mapper, settings, objects);
        FileBlobEntity metadata = new FileBlobEntity();
        metadata.setId("f-stream");
        metadata.setName("a.bin");
        metadata.setByteSize(8L);
        metadata.setObjectKey("files/f-stream/hash");
        FileBlobEntity retained = new FileBlobEntity();
        retained.setId("f-stream");
        retained.setContent("retained".getBytes(java.nio.charset.StandardCharsets.UTF_8));
        when(mapper.selectOne(any())).thenReturn(retained);
        when(objects.openStream(metadata.getObjectKey())).thenThrow(new IllegalStateException("offline"));

        var resource = s3.openResource(metadata);
        try (var in = resource.getInputStream()) {
            assertThat(in.readAllBytes()).isEqualTo("retained".getBytes(java.nio.charset.StandardCharsets.UTF_8));
        }

        retained.setContent(null);
        assertThatThrownBy(() -> s3.openResource(metadata))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .hasMessageContaining("503");
        verify(mapper, never()).selectById("f-stream");
    }

    @Test
    void jdbcStreamingUploadReplaceAndDownloadWorkOnH2WithoutWholeByteArray() throws Exception {
        var ds = new org.springframework.jdbc.datasource.DriverManagerDataSource(
                "jdbc:h2:mem:" + java.util.UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", "");
        var jdbc = new org.springframework.jdbc.core.JdbcTemplate(ds);
        jdbc.execute("""
                CREATE TABLE file_blob (
                  id VARCHAR(64) PRIMARY KEY,
                  name VARCHAR(255) NOT NULL,
                  display_name VARCHAR(255),
                  content_type VARCHAR(160) NOT NULL,
                  byte_size BIGINT NOT NULL,
                  created_by VARCHAR(64),
                  project_id VARCHAR(64),
                  created_at TIMESTAMP NOT NULL,
                  content LONGBLOB,
                  object_key VARCHAR(255),
                  content_hash VARCHAR(64)
                )
                """);
        defaultLimit();
        var jdbcService = new FileService(mapper, settings, new DisabledBinaryObjectStore());
        org.springframework.test.util.ReflectionTestUtils.setField(jdbcService, "dataSource", ds);
        org.springframework.test.util.ReflectionTestUtils.setField(jdbcService, "jdbcTemplate", jdbc);

        byte[] first = "first-stream-content".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        var uploaded = jdbcService.upload(new MockMultipartFile("file", "demo.bin", "application/octet-stream", first), "wg");
        var meta = new FileBlobEntity();
        meta.setId(uploaded.id());
        meta.setName("demo.bin");
        meta.setContentType("application/octet-stream");
        meta.setByteSize((long) first.length);
        meta.setContentHash(ImageService.sha256(first));
        try (var in = jdbcService.openResource(meta).getInputStream()) {
            assertThat(in.readAllBytes()).isEqualTo(first);
        }
        assertThat(jdbc.queryForObject("SELECT content_hash FROM file_blob WHERE id = ?", String.class, uploaded.id()))
                .isEqualTo(ImageService.sha256(first));

        byte[] second = "replaced-stream-content-v2".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        when(mapper.findMeta(uploaded.id())).thenReturn(meta);
        jdbcService.replace(uploaded.id(), new MockMultipartFile("file", "demo2.bin", "application/octet-stream", second));
        meta.setByteSize((long) second.length);
        try (var in = jdbcService.openResource(meta).getInputStream()) {
            assertThat(in.readAllBytes()).isEqualTo(second);
        }
        assertThat(jdbc.queryForObject("SELECT content_hash FROM file_blob WHERE id = ?", String.class, uploaded.id()))
                .isEqualTo(ImageService.sha256(second));
    }

    @Test
    void s3ReadFallsBackToRetainedMysqlBytesOnlyWhenObjectReadFails() {
        BinaryObjectStore objects = mock(BinaryObjectStore.class);
        FileService s3 = new FileService(mapper, settings, objects);
        FileBlobEntity metadata = new FileBlobEntity();
        metadata.setId("f1");
        metadata.setObjectKey("files/f1/hash");
        FileBlobEntity retained = new FileBlobEntity();
        retained.setId("f1");
        retained.setContent("retained".getBytes());
        when(mapper.findMeta("f1")).thenReturn(metadata);
        when(mapper.selectOne(any())).thenReturn(retained);
        when(objects.get(metadata.getObjectKey())).thenThrow(new IllegalStateException("offline"));

        assertThat(s3.raw("f1").getContent()).isEqualTo("retained".getBytes());
        retained.setContent(null);
        assertThatThrownBy(() -> s3.raw("f1"))
                .isInstanceOf(org.springframework.web.server.ResponseStatusException.class)
                .hasMessageContaining("503");
        verify(mapper, never()).selectById("f1");
    }

    @Test
    void mediaRangeUsesS3PartialReadWithoutLoadingTheMysqlBlob() {
        BinaryObjectStore objects = mock(BinaryObjectStore.class);
        FileService s3 = new FileService(mapper, settings, objects);
        FileBlobEntity metadata = new FileBlobEntity();
        metadata.setId("f1");
        metadata.setByteSize(100L);
        metadata.setObjectKey("files/f1/immutable-hash");
        when(objects.getRange(metadata.getObjectKey(), 10, 19)).thenReturn(new byte[10]);

        assertThat(s3.readRange(metadata, 10, 19)).hasSize(10);

        verify(objects).getRange(metadata.getObjectKey(), 10, 19);
        verify(objects, never()).get(metadata.getObjectKey());
        verify(mapper, never()).selectById("f1");
    }

    @Test
    void mediaRangeFallsBackToRetainedMysqlCopyIfS3IsUnavailable() {
        BinaryObjectStore objects = mock(BinaryObjectStore.class);
        FileService s3 = new FileService(mapper, settings, objects);
        FileBlobEntity metadata = new FileBlobEntity();
        metadata.setId("f1");
        metadata.setByteSize(5L);
        metadata.setObjectKey("files/f1/immutable-hash");
        FileBlobEntity stored = new FileBlobEntity();
        stored.setId("f1");
        stored.setByteSize(5L);
        stored.setObjectKey(metadata.getObjectKey());
        stored.setContent("12345".getBytes());
        when(mapper.selectOne(any())).thenReturn(stored);
        when(objects.getRange(metadata.getObjectKey(), 1, 3)).thenThrow(new IllegalStateException("offline"));
        when(objects.get(metadata.getObjectKey())).thenThrow(new IllegalStateException("offline"));

        assertThat(s3.readRange(metadata, 1, 3)).isEqualTo("234".getBytes());
        verify(mapper, never()).findMeta("f1");
        verify(mapper, never()).selectById("f1");
    }

    @Test
    void dualWriteRetainsMysqlCopyIfObjectUploadFails() {
        defaultLimit();
        BinaryObjectStore objects = mock(BinaryObjectStore.class);
        when(objects.writesEnabled()).thenReturn(true);
        when(objects.retainMysqlCopy()).thenReturn(true);
        org.mockito.Mockito.doThrow(new IllegalStateException("offline"))
                .when(objects).put(org.mockito.ArgumentMatchers.anyString(), any(java.nio.file.Path.class),
                        org.mockito.ArgumentMatchers.anyLong(), org.mockito.ArgumentMatchers.anyString(),
                        org.mockito.ArgumentMatchers.anyString());
        FileService dual = new FileService(mapper, settings, objects);

        dual.upload(new MockMultipartFile("file", "a.pdf", "application/pdf", new byte[] {8}), "wg");

        ArgumentCaptor<FileBlobEntity> saved = ArgumentCaptor.forClass(FileBlobEntity.class);
        verify(mapper).insert(saved.capture());
        assertThat(saved.getValue().getContent()).containsExactly(8);
        assertThat(saved.getValue().getObjectKey()).isNull();
    }

    @Test
    void emptyFileIsRejected() {
        defaultLimit();
        var file = new MockMultipartFile("file", "empty.txt", "text/plain", new byte[0]);
        assertThatThrownBy(() -> service.upload(file, "wg")).isInstanceOf(BadRequestException.class);
    }

    @Test
    void configuredUploadLimitIsEnforcedByTheServer() {
        when(settings.get()).thenReturn(new FileSettingsDto(1, 10, true));
        var file = new MockMultipartFile("file", "large.bin", "application/octet-stream",
                new byte[1024 * 1024 + 1]);

        assertThatThrownBy(() -> service.upload(file, "wg"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("1MB");
    }

    @Test
    void rejectsFileAboveTwoHundredMbBeforeReadingItsBody() throws Exception {
        when(settings.get()).thenReturn(new FileSettingsDto(200, 10, true));
        var file = mock(org.springframework.web.multipart.MultipartFile.class);
        when(file.isEmpty()).thenReturn(false);
        when(file.getSize()).thenReturn(200L * 1024 * 1024 + 1);

        assertThatThrownBy(() -> service.upload(file, "wg"))
                .isInstanceOf(BadRequestException.class)
                .hasMessageContaining("200MB");
        verify(file, never()).getBytes();
    }

    @Test
    void projectUploadKeepsProjectClassificationAndMarkdownPreviewUsesUtf8() {
        defaultLimit();
        var file = new MockMultipartFile("file", "报告.md", "text/markdown", "# 验收\n内容".getBytes());

        var item = service.upload(file, "wg", "p1");
        ArgumentCaptor<FileBlobEntity> saved = ArgumentCaptor.forClass(FileBlobEntity.class);
        verify(mapper).insert(saved.capture());
        assertThat(saved.getValue().getProjectId()).isEqualTo("p1");
        assertThat(item.projectId()).isEqualTo("p1");

        when(mapper.findMeta(item.id())).thenReturn(saved.getValue());
        when(mapper.selectById(item.id())).thenReturn(saved.getValue());
        assertThat(service.preview(item.id()).content()).contains("# 验收", "内容");
    }

    @Test
    void previewRejectsNonMarkdownAndInvalidUtf8() {
        FileBlobEntity text = new FileBlobEntity();
        text.setId("f1"); text.setName("说明.txt"); text.setContentType("text/plain"); text.setContent("ok".getBytes());
        when(mapper.findMeta("f1")).thenReturn(text);
        when(mapper.selectById("f1")).thenReturn(text);
        assertThatThrownBy(() -> service.preview("f1")).isInstanceOf(BadRequestException.class)
                .hasMessageContaining("Markdown");

        text.setName("说明.md"); text.setContentType("text/markdown"); text.setContent(new byte[] {(byte) 0xc3, 0x28});
        assertThatThrownBy(() -> service.preview("f1")).isInstanceOf(BadRequestException.class)
                .hasMessageContaining("UTF-8");
    }

    @Test
    void renamePersistsTrimmedDisplayNameWithoutChangingOriginalName() {
        FileBlobEntity metadata = new FileBlobEntity();
        metadata.setId("f1"); metadata.setName("architecture.html"); metadata.setDisplayName("产品架构");
        metadata.setContentType("text/html"); metadata.setByteSize(10L);
        when(mapper.updateDisplayName("f1", "产品架构")).thenReturn(1);
        when(mapper.findMeta("f1")).thenReturn(metadata);

        var item = service.renameDisplayName("f1", "  产品架构  ");

        assertThat(item.name()).isEqualTo("architecture.html");
        assertThat(item.displayName()).isEqualTo("产品架构");
        verify(mapper).updateDisplayName("f1", "产品架构");
    }

    @Test
    void renameRejectsBlankOrOversizedDisplayName() {
        assertThatThrownBy(() -> service.renameDisplayName("f1", "  "))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("1～255");
        assertThatThrownBy(() -> service.renameDisplayName("f1", "x".repeat(256)))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("1～255");
    }
    @Test
    void replacementKeepsIdentityAndClassificationAndOnlyWritesContentColumns() {
        defaultLimit();
        var metadata = new FileBlobEntity();
        metadata.setId("f1"); metadata.setName("new.pdf"); metadata.setDisplayName("保留名称");
        metadata.setProjectId("p1"); metadata.setCreatedBy("wg"); metadata.setByteSize(3L);
        when(mapper.findMeta("f1")).thenReturn(metadata);
        var bytes = "new".getBytes();
        String hash = ImageService.sha256(bytes);
        when(mapper.replaceContent("f1", "new.pdf", "application/pdf", 3L, bytes, null, hash)).thenReturn(1);
        var result = service.replace("f1", new MockMultipartFile("file", "../new.pdf", "application/pdf", bytes));
        assertThat(result.id()).isEqualTo("f1");
        assertThat(result.projectId()).isEqualTo("p1");
        assertThat(result.displayName()).isEqualTo("保留名称");
        assertThat(result.link()).isEqualTo("/api/files/f1/download");
        verify(mapper).replaceContent("f1", "new.pdf", "application/pdf", 3L, bytes, null, hash);
        org.mockito.Mockito.verify(mapper, org.mockito.Mockito.never()).insert(any(FileBlobEntity.class));
    }

    @Test
    void replacementValidationAndReadFailuresNeverWriteOrDeleteOldContent() throws Exception {
        defaultLimit();
        when(mapper.findMeta("f1")).thenReturn(new FileBlobEntity());
        var broken = mock(org.springframework.web.multipart.MultipartFile.class);
        when(broken.isEmpty()).thenReturn(false);
        when(broken.getSize()).thenReturn(10L);
        when(broken.getInputStream()).thenThrow(new java.io.IOException("读取失败"));
        assertThatThrownBy(() -> service.replace("f1", broken)).hasMessageContaining("读取上传文件失败");
        assertThatThrownBy(() -> service.replace("f1", new MockMultipartFile("file", new byte[0])))
                .isInstanceOf(BadRequestException.class);
        when(settings.get()).thenReturn(new FileSettingsDto(1, 10, true));
        assertThatThrownBy(() -> service.replace("f1", new MockMultipartFile("file", new byte[1024 * 1024 + 1])))
                .hasMessageContaining("1MB");
        org.mockito.Mockito.verify(mapper, org.mockito.Mockito.never()).replaceContent(
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.anyString(), org.mockito.ArgumentMatchers.anyLong(),
                org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.anyString());
    }

    @Test
    void replacementOfMissingOrConcurrentlyDeletedFileReturnsNotFound() {
        defaultLimit();
        var file = new MockMultipartFile("file", "new.pdf", "application/pdf", "new".getBytes());
        assertThatThrownBy(() -> service.replace("gone", file))
                .isInstanceOf(cn.wayuwa.wao.common.NotFoundException.class);
        when(mapper.findMeta("gone")).thenReturn(new FileBlobEntity());
        assertThatThrownBy(() -> service.replace("gone", file))
                .isInstanceOf(cn.wayuwa.wao.common.NotFoundException.class);
    }

    @Test
    @SuppressWarnings("unchecked")
    void previewAndRawProjectOnlyContentColumnWithLimitOneAndAvoidDuplicateMetaLookup() {
        FileBlobEntity meta = new FileBlobEntity();
        meta.setId("f-md");
        meta.setName("guide.md");
        meta.setContentType("text/markdown");
        meta.setByteSize(9L);
        FileBlobEntity contentRow = new FileBlobEntity();
        contentRow.setContent("# hi\nbody".getBytes(java.nio.charset.StandardCharsets.UTF_8));
        when(mapper.findMeta("f-md")).thenReturn(meta);
        when(mapper.selectOne(any())).thenReturn(contentRow);

        var preview = service.preview("f-md");

        assertThat(preview.id()).isEqualTo("f-md");
        assertThat(preview.content()).isEqualTo("# hi\nbody");
        verify(mapper, org.mockito.Mockito.times(1)).findMeta("f-md");
        verify(mapper, never()).selectById("f-md");

        ArgumentCaptor<QueryWrapper<FileBlobEntity>> captor =
                ArgumentCaptor.forClass(QueryWrapper.class);
        verify(mapper).selectOne(captor.capture());
        QueryWrapper<FileBlobEntity> wrapper = captor.getValue();
        assertThat(wrapper.getSqlSelect()).isEqualTo("content");
        assertThat(List.of(wrapper.getSqlSelect().split(","))).doesNotContain("name", "display_name", "object_key");
        assertThat(wrapper.getSqlSegment()).contains("LIMIT 1");
    }

}
