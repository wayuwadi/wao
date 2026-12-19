package cn.wayuwa.wao.service;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.file.Path;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation;
import software.amazon.awssdk.http.urlconnection.UrlConnectionHttpClient;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;

/** S3-compatible private bucket client; Garage credentials are supplied by the host environment. */
@Component
@ConditionalOnProperty(name = "wao.storage.mode", havingValue = "s3")
public class S3BinaryObjectStore implements BinaryObjectStore, AutoCloseable {
    private final S3Client client;
    private final String bucket;
    private final boolean retainMysqlCopy;

    public S3BinaryObjectStore(
            @Value("${wao.storage.endpoint}") String endpoint,
            @Value("${wao.storage.region:garage}") String region,
            @Value("${wao.storage.bucket}") String bucket,
            @Value("${wao.storage.access-key}") String accessKey,
            @Value("${wao.storage.secret-key}") String secretKey,
            @Value("${wao.storage.retain-mysql:true}") boolean retainMysqlCopy) {
        if (endpoint.isBlank() || bucket.isBlank() || accessKey.isBlank() || secretKey.isBlank()) {
            throw new IllegalArgumentException("S3 object storage configuration is incomplete");
        }
        this.bucket = bucket;
        this.retainMysqlCopy = retainMysqlCopy;
        this.client = S3Client.builder()
                .httpClientBuilder(UrlConnectionHttpClient.builder())
                .endpointOverride(URI.create(endpoint))
                .region(Region.of(region))
                .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create(accessKey, secretKey)))
                .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
                .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true)
                        .chunkedEncodingEnabled(false).build())
                .build();
    }

    @Override public boolean writesEnabled() { return true; }
    @Override public boolean retainMysqlCopy() { return retainMysqlCopy; }

    @Override public void put(String key, byte[] bytes, String contentType) {
        String hash = ImageService.sha256(bytes);
        if (!key.endsWith("/" + hash)) throw new IllegalArgumentException("Object key does not match bytes");
        client.putObject(PutObjectRequest.builder().bucket(bucket).key(key).contentType(contentType)
                        .metadata(java.util.Map.of("sha256", hash)).build(),
                RequestBody.fromBytes(bytes));
    }

    @Override public void put(String key, Path file, long contentLength, String sha256, String contentType) {
        if (sha256 == null || !key.endsWith("/" + sha256)) {
            throw new IllegalArgumentException("Object key does not match sha256");
        }
        client.putObject(PutObjectRequest.builder().bucket(bucket).key(key).contentType(contentType)
                        .contentLength(contentLength)
                        .metadata(java.util.Map.of("sha256", sha256)).build(),
                RequestBody.fromFile(file));
    }

    @Override public byte[] get(String key) {
        return client.getObjectAsBytes(GetObjectRequest.builder().bucket(bucket).key(key).build()).asByteArray();
    }

    @Override public InputStream openStream(String key) {
        return client.getObject(GetObjectRequest.builder().bucket(bucket).key(key).build());
    }

    @Override public byte[] getRange(String key, long start, long end) {
        if (start < 0 || end < start) throw new IllegalArgumentException("Invalid object range");
        var result = client.getObjectAsBytes(GetObjectRequest.builder().bucket(bucket).key(key)
                .range("bytes=" + start + "-" + end).build());
        byte[] bytes = result.asByteArray();
        String expectedHash = key.substring(key.lastIndexOf('/') + 1);
        if (bytes.length != end - start + 1 || result.response().contentRange() == null
                || !result.response().contentRange().startsWith("bytes " + start + "-" + end + "/")
                || !expectedHash.equals(result.response().metadata().get("sha256"))) {
            throw new IllegalStateException("S3 object range response is incomplete");
        }
        return bytes;
    }

    @Override public InputStream openRangeStream(String key, long start, long end) {
        if (start < 0 || end < start) throw new IllegalArgumentException("Invalid object range");
        var response = client.getObject(GetObjectRequest.builder().bucket(bucket).key(key)
                .range("bytes=" + start + "-" + end).build());
        String expectedHash = key.substring(key.lastIndexOf('/') + 1);
        if (response.response().contentRange() == null
                || !response.response().contentRange().startsWith("bytes " + start + "-" + end + "/")
                || !expectedHash.equals(response.response().metadata().get("sha256"))) {
            try { response.close(); } catch (IOException ignored) { }
            throw new IllegalStateException("S3 object range response is incomplete");
        }
        return response;
    }

    @Override public void close() { client.close(); }
}
