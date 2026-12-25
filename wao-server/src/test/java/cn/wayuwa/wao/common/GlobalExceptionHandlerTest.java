package cn.wayuwa.wao.common;

import static org.hamcrest.Matchers.containsString;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import static org.assertj.core.api.Assertions.assertThat;

class GlobalExceptionHandlerTest {

    @RestController
    @RequestMapping("/api/conversations")
    static class LegacyConversationStubController {
        @DeleteMapping("/{id}")
        public ApiResponse<Void> dissolve(@PathVariable String id) {
            return ApiResponse.ok(null);
        }

        @PatchMapping("/{id}")
        public ApiResponse<Void> settings(@PathVariable String id) {
            return ApiResponse.ok(null);
        }
    }

    @Test
    void unsupportedHttpMethodReturns405WithAllowHeaderInsteadOf500() throws Exception {
        MockMvc mvc = MockMvcBuilders.standaloneSetup(new LegacyConversationStubController())
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();

        mvc.perform(post("/api/conversations/self"))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(header().string(HttpHeaders.ALLOW, containsString("DELETE")))
                .andExpect(header().string(HttpHeaders.ALLOW, containsString("PATCH")))
                .andExpect(jsonPath("$.code").value(40500))
                .andExpect(jsonPath("$.message").value("当前接口不支持该请求方法"));
    }

    @Test
    void methodNotSupportedWithoutAllowedMethodsStillReturns405() {
        GlobalExceptionHandler handler = new GlobalExceptionHandler();
        var response = handler.handleMethodNotSupported(new HttpRequestMethodNotSupportedException("POST"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.METHOD_NOT_ALLOWED);
        assertThat(response.getHeaders().getAllow()).isEmpty();
        assertThat(response.getBody()).isNotNull();
        assertThat(response.getBody().code()).isEqualTo(40500);
        assertThat(response.getBody().message()).isEqualTo("当前接口不支持该请求方法");
    }
}
