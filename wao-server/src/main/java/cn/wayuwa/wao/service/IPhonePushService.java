package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.mapper.IPhonePushMapper;
import jakarta.annotation.PreDestroy;
import java.security.*;
import java.util.HexFormat;
import java.util.concurrent.*;
import org.slf4j.*;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.event.TransactionalEventListener;

@Service
public class IPhonePushService {
    private static final Logger log = LoggerFactory.getLogger(IPhonePushService.class);
    private final IPhonePushMapper db;
    private final VaultCryptoService crypto;
    private final ApplePushClient apple;
    private final ThreadPoolExecutor deliveries = new ThreadPoolExecutor(1, 2, 30, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(256), task -> new Thread(task, "iphone-push"));

    public IPhonePushService(IPhonePushMapper db, VaultCryptoService crypto, ApplePushClient apple) {
        this.db = db;
        this.crypto = crypto;
        this.apple = apple;
    }

    public record Registration(String token, String binding, String topic) {}
    public record Message(String room, long seq) {}

    @Transactional
    public boolean register(String session, String account, Registration input) {
        if (input.token() == null || !input.token().matches("(?:[0-9a-f]{2}){16,256}") ||
                input.binding() == null || !input.binding().matches("[0-9a-f]{32}"))
            throw new BadRequestException("无效的设备注册");
        String key = sessionKey(session, account);
        if (!apple.enabled() || !apple.topic().equals(input.topic())) return false;
        var encrypted = crypto.encrypt(input.token());
        String hash;
        try {
            hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(HexFormat.of().parseHex(input.token())));
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
        db.replacePrevious(key, hash);
        db.insert(key, hash, encrypted.ciphertext(), encrypted.nonce(), input.binding(), apple.topic(), apple.environment());
        return true;
    }

    private String sessionKey(String session, String account) {
        String key = db.sessionKey(session, account, System.currentTimeMillis());
        if (key == null) throw new UnauthorizedException("登录已过期");
        return key;
    }

    @Transactional
    public void unregister(String session, String account) {
        db.unregister(sessionKey(session, account));
    }

    @TransactionalEventListener
    public void committed(Message message) {
        if (!apple.enabled()) return;
        try {
            deliveries.execute(() -> {
                try { deliver(message); }
                catch (RuntimeException e) { log.warn("无法读取 iPhone 消息提醒"); }
            });
        } catch (RejectedExecutionException e) {
            log.warn("iPhone 提醒队列已满或正在关闭");
        }
    }

    void deliver(Message message) {
        for (var device : db.recipients(message.room(), message.seq(), System.currentTimeMillis(),
                apple.topic(), apple.environment())) {
            try {
                var token = crypto.decrypt(device.ciphertext(), device.nonce());
                if (!apple.send(token, device.binding(), message.room(), device.badge()))
                    db.invalidate(device.sessionPk(), device.nonce());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return;
            } catch (Exception e) {
                // HTTP 异常可能包含带设备令牌的 URL。
                log.warn("iPhone 提醒投递失败，类型 {}", e.getClass().getSimpleName());
            }
        }
    }

    @PreDestroy
    void close() { deliveries.shutdownNow(); }
}
