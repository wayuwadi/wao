package cn.wayuwa.wao.dto;

import com.fasterxml.jackson.annotation.JsonInclude;

/** 下发给浏览器 {@code RTCPeerConnection} 的 ICE 服务器；STUN 条目不得输出 username/credential 空值。 */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record IceServerDto(String urls, String username, String credential) {
    public static IceServerDto stun(String url) {
        return new IceServerDto(url, null, null);
    }

    public static IceServerDto turn(String url, String username, String credential) {
        return new IceServerDto(url, username, credential);
    }
}