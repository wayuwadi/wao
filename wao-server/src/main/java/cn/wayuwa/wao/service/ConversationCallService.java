package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.mapper.CallMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.util.*;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

@Service
@Transactional(isolation=Isolation.READ_COMMITTED)
public class ConversationCallService {
    private final ConversationMapper rooms;
    private final CallMapper calls;
    private final String urls;
    private final String secret;
    public ConversationCallService(ConversationMapper rooms, CallMapper calls,
            @Value("${wao.calls.ice-urls:}") String urls, @Value("${wao.calls.turn-secret:}") String secret) {
        this.rooms = rooms;
        this.calls = calls;
        this.urls = urls;
        this.secret = secret;
    }
    public record Join(String endpoint, List<Map<String,String>> servers) {}
    public record Signal(String recipient, String description) {}

    @Scheduled(fixedDelay = 60000)
    public void expire() { calls.expire(); }

    private void requireMember(String me,String id) {
        rooms.lock(id);
        var access = rooms.access(id,me);
        if (access==null || access.topic()) throw new NotFoundException("会话不可见");
    }

    public Join join(String me, String id, boolean video) {
        calls.expire();
        requireMember(me,id);
        String endpoint=UUID.randomUUID().toString();
        var peers=calls.peers(id,endpoint);
        if (peers.stream().anyMatch(p->p.memberId().equals(me))) throw new ConflictException("当前账号已有设备在通话，请稍后再试");
        if (peers.size()>=8) throw new ConflictException("通话人数已满");
        calls.join(id,me,endpoint,video);
        return new Join(endpoint,iceServers(endpoint));
    }

    public List<CallMapper.Peer> poll(String me,String id,String endpoint,Signal input) {
        requireMember(me,id);
        if (calls.heartbeat(id,me,endpoint)==0) throw new ConflictException("通话已结束");
        var peers=calls.peers(id,endpoint);
        if(input!=null){
            String sdp=input.description();
            if(sdp==null||!sdp.startsWith("v=0")||sdp.getBytes(StandardCharsets.UTF_8).length>60000)
                throw new BadRequestException("无效的通话描述");
            if(endpoint.equals(input.recipient())||peers.stream().noneMatch(p->p.endpoint().equals(input.recipient())))
                throw new NotFoundException("对方已离开通话");
            calls.signal(endpoint,input.recipient(),sdp);
        }
        return peers;
    }

    public void leave(String me,String id,String endpoint){ calls.leave(id,me,endpoint); }

    // 只给已经加入的设备发放临时 TURN 凭据，不将长期密钥下发到浏览器。
    private List<Map<String,String>> iceServers(String endpoint){
        List<Map<String,String>> result=new ArrayList<>();
        for(String item:urls.split(",")){
            String url=item.strip();
            if(url.startsWith("stun:")) result.add(Map.of("urls",url));
            else if(!secret.isBlank()&&(url.startsWith("turn:")||url.startsWith("turns:"))){
                String user=(Instant.now().getEpochSecond()+3600)+":"+endpoint;
                try {
                    Mac mac=Mac.getInstance("HmacSHA1");
                    mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8),"HmacSHA1"));
                    String credential=Base64.getEncoder().encodeToString(mac.doFinal(user.getBytes(StandardCharsets.UTF_8)));
                    result.add(Map.of("urls",url,"username",user,"credential",credential));
                } catch(GeneralSecurityException e){throw new IllegalStateException("中继认证不可用",e);}
            }
        }
        return result;
    }
}
