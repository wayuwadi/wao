package cn.wayuwa.wao.controller;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import cn.wayuwa.wao.auth.CurrentMember;
import cn.wayuwa.wao.common.ConflictException;
import cn.wayuwa.wao.common.GlobalExceptionHandler;
import cn.wayuwa.wao.dto.ConversationDailyArchiveDto;
import cn.wayuwa.wao.service.ConversationDailyArchiveService;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

class ConversationDailyArchiveControllerTest {
    @Test
    void onlyPairCanReadAndUpdateAndCasReturns409() throws Exception {
        var service = mock(ConversationDailyArchiveService.class);
        var current = mock(CurrentMember.class);
        var mvc = MockMvcBuilders.standaloneSetup(new ConversationDailyArchiveController(service, current))
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
        mvc.perform(get("/api/conversations/daily-archive").header("Authorization", "Bearer device-token"))
                .andExpect(status().isUnauthorized());
        mvc.perform(put("/api/conversations/daily-archive").contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":true,\"expectedEnabled\":false}")).andExpect(status().isUnauthorized());
        when(current.id(any())).thenReturn("member");

        mvc.perform(get("/api/conversations/daily-archive")).andExpect(status().isUnauthorized());
        verifyNoInteractions(service);
        when(current.id(any())).thenReturn("wg");
        when(service.state()).thenReturn(new ConversationDailyArchiveDto(false, "Asia/Shanghai", "0 0 0 * * *", null,
                true, true, "kb", null));
        mvc.perform(get("/api/conversations/daily-archive")).andExpect(status().isOk())
                .andExpect(jsonPath("$.data.enabled").value(false)).andExpect(jsonPath("$.data.timezone").value("Asia/Shanghai"));
        mvc.perform(put("/api/conversations/daily-archive").contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":true}")).andExpect(status().isBadRequest());
        when(current.id(any())).thenReturn("wd");
        when(service.configure(true, false)).thenThrow(new ConflictException("状态已更新"));
        mvc.perform(put("/api/conversations/daily-archive").contentType(MediaType.APPLICATION_JSON)
                .content("{\"enabled\":true,\"expectedEnabled\":false}")).andExpect(status().isConflict());
        verify(service).configure(true, false);
    }
}
