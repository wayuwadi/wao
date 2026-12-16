package cn.wayuwa.wao.service;

import java.time.LocalDateTime;
import java.time.ZoneId;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
public class AgendaReminderScheduler {
    private final AgendaService service;
    public AgendaReminderScheduler(AgendaService service) { this.service = service; }

    @Scheduled(fixedDelay = 30000, initialDelay = 60000)
    public void send() {
        for (var key : service.reminderKeys()) {
            try { service.deliver(key, LocalDateTime.now(ZoneId.of("Asia/Shanghai"))); }
            catch (RuntimeException ex) { LoggerFactory.getLogger(getClass()).warn("日程提醒失败，将重试"); }
        }
    }
}
