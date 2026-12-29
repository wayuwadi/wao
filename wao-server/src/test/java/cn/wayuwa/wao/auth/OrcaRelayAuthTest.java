package cn.wayuwa.wao.auth;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import cn.wayuwa.wao.common.UnauthorizedException;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

/** 验证 AuthInterceptor 仅对精确的 Orca 接力节点端点放行 Bearer 委托鉴权，管理类与派发创建接口仍严格要求主站会话。 */
class OrcaRelayAuthTest {

    private static final String VALID_DISPATCH_ID = "0123456789abcdef0123456789abcdef";

    @Test
    void allowsBearerOnlyOnExactRelayNodeEndpointsAndRejectsManagementOrMissingHeader() {
        var interceptor = new AuthInterceptor(new AuthProperties(true, false), mock(AuthSessionManager.class));

        // 允许携带 Authorization 委托给 MemberOrcaRelayController 校验的精确接力端点
        for (String[] allowed : new String[][] {
            {"GET", "/api/orca/relay/verify"},
            {"PUT", "/api/orca/nodes/heartbeat"},
            {"POST", "/api/orca/dispatches/claim"},
            {"POST", "/api/orca/dispatches/" + VALID_DISPATCH_ID + "/complete"},
            {"POST", "/api/orca/dispatches/" + VALID_DISPATCH_ID + "/receipt"},
            {"GET", "/api/orca/dispatches/" + VALID_DISPATCH_ID + "/files/2"},
            {"GET", "/api/orca/dispatches/" + VALID_DISPATCH_ID + "/files/2/1"},
        }) {
            var req = new MockHttpServletRequest(allowed[0], allowed[1]);
            req.addHeader("Authorization", "Bearer wao_orca_relay_sample");
            assertThat(interceptor.preHandle(req, new MockHttpServletResponse(), null))
                    .as("%s %s with Bearer should delegate to controller", allowed[0], allowed[1])
                    .isTrue();

            var missingAuth = new MockHttpServletRequest(allowed[0], allowed[1]);
            assertThatThrownBy(() -> interceptor.preHandle(missingAuth, new MockHttpServletResponse(), null))
                    .as("%s %s without session or Bearer must be 401", allowed[0], allowed[1])
                    .isInstanceOf(UnauthorizedException.class);
        }

        // 管理接口、派发创建/取消、节点列表/删除、非合法 dispatchId 路径、原始聊天附件接口绝不放行 Bearer
        for (String[] forbidden : new String[][] {
            {"GET", "/api/orca/nodes"},
            {"GET", "/api/orca/targets"},
            {"GET", "/api/orca/bots"},
            {"DELETE", "/api/orca/nodes/mac_home_1111"},
            {"GET", "/api/orca/dispatches"},
            {"GET", "/api/orca/dispatches/" + VALID_DISPATCH_ID},
            {"POST", "/api/orca/dispatches"},
            {"POST", "/api/orca/dispatches/" + VALID_DISPATCH_ID + "/cancel"},
            {"GET", "/api/orca/relay-tokens"},
            {"POST", "/api/orca/relay-tokens"},
            {"DELETE", "/api/orca/relay-tokens/" + VALID_DISPATCH_ID},
            {"POST", "/api/orca/dispatches/short/complete"},
            {"POST", "/api/orca/dispatches/short/receipt"},
            {"POST", "/api/conversations/r1/messages/2/conversions/" + VALID_DISPATCH_ID + "/receipt"},
            {"GET", "/api/orca/dispatches/not-hex-id/files/2"},
            {"GET", "/api/orca/dispatches/" + VALID_DISPATCH_ID + "/files/2/1/extra"},
            {"GET", "/api/conversations/" + VALID_DISPATCH_ID + "/files/2"},
        }) {
            var req = new MockHttpServletRequest(forbidden[0], forbidden[1]);
            req.addHeader("Authorization", "Bearer wao_orca_relay_sample");
            assertThatThrownBy(() -> interceptor.preHandle(req, new MockHttpServletResponse(), null))
                    .as("%s %s must remain session-only", forbidden[0], forbidden[1])
                    .isInstanceOf(UnauthorizedException.class);
        }
    }
}
