package cn.wayuwa.wao.service;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

/** Private object storage for user asset bytes. Keys never leave the server API. */
public interface BinaryObjectStore {
    /** Whether new asset writes should target the object store. */
    boolean writesEnabled();

    /** Keep a MySQL copy during rollout so an older node can still serve new rows. */
    boolean retainMysqlCopy();

    /** Write immutable bytes under a unique key; failure must abort the database write. */
    void put(String key, byte[] bytes, String contentType);

    /** Stream immutable bytes from a staged local file without loading the full file into heap. */
    default void put(String key, Path file, long contentLength, String sha256, String contentType) {
        try {
            put(key, Files.readAllBytes(file), contentType);
        } catch (IOException ex) {
            throw new UncheckedIOException("Failed to read staged file for object upload", ex);
        }
    }

    /** Read bytes or throw when an object is unavailable. */
    byte[] get(String key);

    /** Open a streaming InputStream for an object without buffering the entire payload into heap. */
    default InputStream openStream(String key) {
        return new ByteArrayInputStream(get(key));
    }

    /** Read an inclusive byte range; stores without native range support may use a full read. */
    default byte[] getRange(String key, long start, long end) {
        byte[] bytes = get(key);
        if (start < 0 || end < start || end >= bytes.length) {
            throw new IllegalArgumentException("Object range is out of bounds");
        }
        return Arrays.copyOfRange(bytes, Math.toIntExact(start), Math.toIntExact(end + 1));
    }

    /** Open a streaming InputStream for an inclusive byte range. */
    default InputStream openRangeStream(String key, long start, long end) {
        return new ByteArrayInputStream(getRange(key, start, end));
    }
}
