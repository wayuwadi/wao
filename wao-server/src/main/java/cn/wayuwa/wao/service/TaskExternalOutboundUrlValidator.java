package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import java.net.Inet4Address;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * 出站 Webhook URL 强校验器：在配置保存期与每次实际发包前执行双重 SSRF 与域名白名单防护。
 */
@Component
public class TaskExternalOutboundUrlValidator {

    private static final int MAX_URL_LENGTH = 2048;

    @FunctionalInterface
    public interface HostResolver {
        InetAddress[] resolve(String host) throws UnknownHostException;
    }

    private final TaskExternalOutboundProperties properties;
    private final HostResolver resolver;

    @Autowired
    public TaskExternalOutboundUrlValidator(TaskExternalOutboundProperties properties) {
        this(properties, InetAddress::getAllByName);
    }

    TaskExternalOutboundUrlValidator(TaskExternalOutboundProperties properties, HostResolver resolver) {
        this.properties = properties;
        this.resolver = resolver;
    }

    /**
     * 校验出站目标 URL 合法性并阻断 SSRF；通过时返回规范化后的 {@link URI}。
     */
    public URI validate(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            throw new BadRequestException("请填写出站 Webhook 地址");
        }
        String trimmed = rawUrl.trim();
        if (trimmed.length() > MAX_URL_LENGTH
                || trimmed.getBytes(StandardCharsets.UTF_8).length > MAX_URL_LENGTH) {
            throw new BadRequestException("出站 Webhook 地址长度不能超过 2048 字节");
        }
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            if (Character.isWhitespace(c) || Character.isISOControl(c)) {
                throw new BadRequestException("出站 Webhook 地址不能包含空白或控制字符");
            }
        }
        URI uri;
        try {
            uri = URI.create(trimmed);
        } catch (IllegalArgumentException ex) {
            throw new BadRequestException("出站 Webhook 地址格式不正确");
        }
        if (uri.getRawUserInfo() != null || uri.getRawFragment() != null) {
            throw new BadRequestException("出站 Webhook 地址不允许包含凭据信息或片段");
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        if (host.isEmpty() || host.endsWith(".")) {
            throw new BadRequestException("出站 Webhook 地址缺少合法主机名");
        }

        // 仅在显式开启测试专用开关时放行本机回环 Mock Server（生产默认严格关闭）。
        if (properties.allowUnsafeLocalForTest() && isTestLoopbackAllowed(scheme, host)) {
            return uri;
        }

        if (!"https".equals(scheme)) {
            throw new BadRequestException("出站 Webhook 地址必须使用 HTTPS 协议");
        }
        int port = uri.getPort();
        if (port != -1 && port != 443) {
            throw new BadRequestException("出站 Webhook 仅允许默认 HTTPS 443 端口");
        }
        if (!matchesAllowedHost(host, properties.allowedHostSuffixes())) {
            throw new BadRequestException("出站 Webhook 域名不在允许白名单内（默认仅允许飞书官方域名）");
        }

        InetAddress[] addresses;
        try {
            addresses = resolver.resolve(host);
        } catch (UnknownHostException ex) {
            throw new BadRequestException("出站 Webhook 域名无法解析，请检查地址");
        }
        if (addresses == null || addresses.length == 0) {
            throw new BadRequestException("出站 Webhook 域名解析为空，已拒绝请求");
        }
        for (InetAddress address : addresses) {
            if (isDisallowedAddress(address)) {
                throw new BadRequestException("出站 Webhook 目标解析到受限内网或保留地址，已拦截");
            }
        }
        return uri;
    }

    /** 将真实 Webhook URL 脱敏为预览串（保留协议、域名与末段尾号，绝不暴露完整触发密钥）。 */
    public String maskUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isBlank()) {
            return "";
        }
        try {
            URI uri = URI.create(rawUrl.trim());
            String scheme = uri.getScheme() == null ? "https" : uri.getScheme().toLowerCase(Locale.ROOT);
            String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
            String authority = uri.getPort() > 0 ? host + ":" + uri.getPort() : host;
            String path = uri.getRawPath() == null ? "" : uri.getRawPath();
            int lastSlash = path.lastIndexOf('/');
            if (lastSlash >= 0 && lastSlash + 1 < path.length()) {
                String prefix = path.substring(0, lastSlash + 1);
                String tail = path.substring(lastSlash + 1);
                String maskedTail = tail.length() <= 4 ? "••••" : "••••" + tail.substring(tail.length() - 4);
                return scheme + "://" + authority + prefix + maskedTail;
            }
            return scheme + "://" + authority + "/••••";
        } catch (IllegalArgumentException ex) {
            return "已配置（格式异常）";
        }
    }

    private static boolean isTestLoopbackAllowed(String scheme, String host) {
        return ("http".equals(scheme) || "https".equals(scheme))
                && ("127.0.0.1".equals(host) || "localhost".equals(host) || "::1".equals(host) || "[::1]".equals(host));
    }

    static boolean matchesAllowedHost(String host, List<String> suffixes) {
        if (suffixes == null || suffixes.isEmpty()) {
            return false;
        }
        for (String suffix : suffixes) {
            if ("*".equals(suffix)) {
                return true;
            }
            if (host.equals(suffix) || host.endsWith("." + suffix)) {
                return true;
            }
        }
        return false;
    }

    static boolean isDisallowedAddress(InetAddress address) {
        if (address == null) {
            return true;
        }
        if (address.isAnyLocalAddress()
                || address.isLoopbackAddress()
                || address.isLinkLocalAddress()
                || address.isSiteLocalAddress()
                || address.isMulticastAddress()) {
            return true;
        }
        byte[] bytes = address.getAddress();
        if (address instanceof Inet4Address || bytes.length == 4) {
            return isDisallowedIpv4Bytes(bytes);
        }
        if (address instanceof Inet6Address && bytes.length == 16) {
            // IPv6 Unique Local fc00::/7 (fc00..fdff)
            int b0 = bytes[0] & 0xFF;
            int b1 = bytes[1] & 0xFF;
            int b2 = bytes[2] & 0xFF;
            int b3 = bytes[3] & 0xFF;
            if ((b0 & 0xFE) == 0xFC) {
                return true;
            }
            // IPv4-mapped IPv6 ::ffff:a.b.c.d
            if (isIpv4MappedIpv6(bytes)) {
                return isDisallowedIpv4Bytes(Arrays.copyOfRange(bytes, 12, 16));
            }
            // NAT64 well-known prefix 64:ff9b::/96 (RFC 6052) 与局部转换前缀 64:ff9b:1::/48 (RFC 8215)
            if (b0 == 0x00 && b1 == 0x64 && b2 == 0xFF && b3 == 0x9B) {
                if (allZero(bytes, 4, 12)) {
                    return true;
                }
                if ((bytes[4] & 0xFF) == 0x00 && (bytes[5] & 0xFF) == 0x01) {
                    return true;
                }
            }
            // 6to4 2002::/16 (RFC 3056)
            if (b0 == 0x20 && b1 == 0x02) {
                return true;
            }
            // Teredo 2001:0000::/32 (RFC 4380)
            if (b0 == 0x20 && b1 == 0x01 && b2 == 0x00 && b3 == 0x00) {
                return true;
            }
            // Discard-Only 100::/64 (RFC 6666)
            if (b0 == 0x01 && b1 == 0x00 && allZero(bytes, 2, 8)) {
                return true;
            }
            // Documentation prefix 2001:db8::/32 (RFC 3849)
            if (b0 == 0x20 && b1 == 0x01 && b2 == 0x0D && b3 == 0xB8) {
                return true;
            }
        }
        return false;
    }

    private static boolean allZero(byte[] bytes, int fromInclusive, int toExclusive) {
        for (int i = fromInclusive; i < toExclusive; i++) {
            if (bytes[i] != 0) return false;
        }
        return true;
    }

    private static boolean isIpv4MappedIpv6(byte[] b) {
        for (int i = 0; i < 10; i++) {
            if (b[i] != 0) return false;
        }
        return (b[10] & 0xFF) == 0xFF && (b[11] & 0xFF) == 0xFF;
    }

    private static boolean isDisallowedIpv4Bytes(byte[] b) {
        int b0 = b[0] & 0xFF;
        int b1 = b[1] & 0xFF;
        int b2 = b[2] & 0xFF;
        // 0.0.0.0/8 (unspecified/current network)
        if (b0 == 0) return true;
        // 10.0.0.0/8 (private)
        if (b0 == 10) return true;
        // 100.64.0.0/10 (Carrier-Grade NAT / Shared Address Space)
        if (b0 == 100 && (b1 & 0xC0) == 64) return true;
        // 127.0.0.0/8 (loopback)
        if (b0 == 127) return true;
        // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
        if (b0 == 169 && b1 == 254) return true;
        // 172.16.0.0/12 (private)
        if (b0 == 172 && (b1 & 0xF0) == 16) return true;
        // 192.0.0.0/24, 192.0.2.0/24, 192.168.0.0/16
        if (b0 == 192 && b1 == 168) return true;
        if (b0 == 192 && b1 == 0 && (b2 == 0 || b2 == 2)) return true;
        // 198.18.0.0/15 (benchmarking), 198.51.100.0/24
        if (b0 == 198 && (b1 == 18 || b1 == 19)) return true;
        if (b0 == 198 && b1 == 51 && b2 == 100) return true;
        // 203.0.113.0/24 (TEST-NET-3)
        if (b0 == 203 && b1 == 0 && b2 == 113) return true;
        // 224.0.0.0/4 (multicast) & 240.0.0.0/4 (reserved & broadcast 255.255.255.255)
        return b0 >= 224;
    }
}
