package cn.wayuwa.wao.service;

import java.io.IOException;
import java.io.InputStream;
import org.springframework.core.io.InputStreamResource;

/** 携带已知字节长度的流式 Resource，避免 Spring ResourceHttpMessageConverter 为计算长度而预读整条流。 */
public final class SizedInputStreamResource extends InputStreamResource {
    private final long contentLength;
    private final String filename;

    public SizedInputStreamResource(InputStream inputStream, long contentLength, String filename) {
        super(inputStream);
        this.contentLength = contentLength;
        this.filename = filename;
    }

    @Override
    public long contentLength() throws IOException {
        return contentLength >= 0 ? contentLength : super.contentLength();
    }

    @Override
    public String getFilename() {
        return filename;
    }
}
