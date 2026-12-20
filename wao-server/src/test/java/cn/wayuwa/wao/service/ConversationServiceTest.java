package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.mapper.CallMapper;
import cn.wayuwa.wao.mapper.ConversationMapper;
import cn.wayuwa.wao.mapper.ConversationMapper.Access;
import cn.wayuwa.wao.mapper.ConversationMapper.ExistingAttachment;
import cn.wayuwa.wao.mapper.ConversationMapper.OwnEditState;
import cn.wayuwa.wao.service.ConversationService.*;
import java.util.List;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class ConversationServiceTest {
    final ConversationMapper db = mock(ConversationMapper.class);
    final CallMapper calls = mock(CallMapper.class);
    final VaultCryptoService crypto = new VaultCryptoService(java.util.Base64.getEncoder().encodeToString(new byte[32]));
    final ConversationService service = new ConversationService(db, calls, crypto);
    final ConversationCallService rtc = new ConversationCallService(db,calls,"","");

    @Test void noMembershipMeansNoHistoryReceiptsWritesOrCall() {
        assertThatThrownBy(() -> service.page("c","r",100,"")).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.read("c","r",1)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.send("c","r",new Send("abcdefgh","hi",null),List.of())).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> rtc.join("c","r",false)).isInstanceOf(NotFoundException.class);
        verify(db,never()).messages(anyString(),anyString(),anyLong(),anyString());
        verify(calls,never()).join(anyString(),anyString(),anyString(),anyBoolean());
    }

    @Test void directIdentityIsSymmetricAndRetryDoesNotRestoreRemovedMembers() {
        when(db.contacts()).thenReturn(List.of("a","b","c").stream()
                .map(id -> new MemberDto(id,id,id,"","")).toList());
        String room=service.create("a",new Create(List.of("b"),"ignored","first"));
        when(db.access(room,"b")).thenReturn(new Access(0,2,"a",true,false));
        assertThat(service.create("b",new Create(List.of("a"),"other","next"))).isEqualTo(room);
        verify(db,times(1)).join(room,"a",0);
        assertThatThrownBy(() -> service.settings("b",room,new Settings(null,null,null,List.of("c"),null)))
                .isInstanceOf(BadRequestException.class);
        String group=service.create("a",new Create(List.of("b","c"),"demo","group-key"));
        when(db.access(group,"a")).thenReturn(new Access(0,2,"a",false,false));
        service.create("a",new Create(List.of("b","c"),"demo","group-key"));
        verify(db,times(1)).join(group,"c",0);
    }

    @Test void priorAndFutureMessagesAreInaccessibleAndGroupAdministrationIsScoped() {
        when(db.access("r","b")).thenReturn(new Access(15,20,"a",false,false));
        assertThatThrownBy(() -> service.react("b","r",15,"👍")).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.read("b","r",21)).isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.send("b","r",new Send("abcdefgh","hello",12L),List.of()))
                .isInstanceOf(NotFoundException.class);
        assertThatThrownBy(() -> service.settings("b","r",new Settings(null,null,null,null,"a")))
                .isInstanceOf(ForbiddenException.class);
        service.settings("b","r",new Settings(null,null,null,null,"b"));
        verify(db).leave("r","b");
    }

    @Test void commentReminderUsesAuthorsDirectRoomAndOnlyStoresASourceReference() {
        when(db.contacts()).thenReturn(List.of(new MemberDto("b", "乙", "", "", "")));
        String room = service.create("a", new Create(List.of("b"), null, null));
        when(db.access(room, "a")).thenReturn(new Access(0, 4, "a", true, false));
        when(db.sent(eq(room), eq("a"), anyString())).thenReturn(null, 5L);
        service.sendTaskCommentMention("a", "b", "t", "s", "comment");
        service.sendTaskCommentMention("a", "b", "t", "s", "comment");
        verify(db).insert(eq(room), eq(5L), eq("a"), anyString(), eq("任务评论提及"), isNull(), isNull(), isNull());
        verify(db).setTaskCommentSource(room, 5, "t", "s", "comment");
        verify(db).advance(room, 5);
        assertThatThrownBy(() -> service.taskCommentSource("outsider", room, 5)).isInstanceOf(NotFoundException.class);
        verify(db, never()).taskCommentSource(room, 5);
        var source = new ConversationMapper.TaskCommentSource("t", "s", "comment", "a");
        when(db.access(room, "b")).thenReturn(new Access(0, 5, "a", true, false));
        when(db.taskCommentSource(room, 5)).thenReturn(source);
        assertThat(service.taskCommentSource("b", room, 5)).isEqualTo(source);
    }

    @Test void resendReturnsOriginalSequenceAndStaleEditsAreRejected() {
        when(db.access("r","a")).thenReturn(new Access(0,2,"a",true,false));
        when(db.sent("r","a","abcdefgh")).thenReturn(1L);
        assertThat(service.send("a","r",new Send("abcdefgh","hello",null),List.of())).isEqualTo(1);
        verify(db,never()).advance(anyString(),anyLong());
        assertThatThrownBy(() -> service.change("a","r",1,new Change(1,"new",false)))
                .isInstanceOf(ConflictException.class);
        verify(db,never()).dropMessageAttachments(anyString(),anyLong());
    }

    @Test void urgentSendValidatesRecipientsBeforeWritingAndRetriesOnlyOnce() {
        when(db.access("r", "a")).thenReturn(new Access(0, 2, "a", false, false));
        when(db.urgentCandidates("r", "a")).thenReturn(List.of("b", "c"));
        when(db.sent("r", "a", "test-nonce")).thenReturn(null);
        assertThatThrownBy(() -> service.send("a", "r",
                new Send("test-nonce", "联调", null, null, List.of("b", "outsider")), List.of()))
                .isInstanceOf(BadRequestException.class);
        verify(db, never()).insert(anyString(), anyLong(), anyString(), anyString(), anyString(), any(), any(), any());

        var send = new Send("test-nonce", "联调", null, null, List.of("b", "b"));
        assertThat(service.send("a", "r", send, List.of())).isEqualTo(3);
        when(db.access("r", "a")).thenReturn(new Access(0, 3, "a", false, false));
        when(db.sent("r", "a", "test-nonce")).thenReturn(3L);
        assertThat(service.send("a", "r", send, List.of())).isEqualTo(3);
        verify(db).addUrgentRecipient("r", 3, "b");
        verify(db, never()).addUrgentRecipient("r", 3, "c");
    }

    @Test void onlySenderCanMakeAnExistingMessageUrgentAndAckIsPerRecipient() {
        when(db.access("r", "a")).thenReturn(new Access(0, 5, "a", true, false));
        when(db.access("r", "b")).thenReturn(new Access(0, 5, "a", true, false));
        when(db.canUrgentMessage("r", 4, "a")).thenReturn(true);
        when(db.urgentCandidates("r", "a")).thenReturn(List.of("b"));
        service.makeUrgent("a", "r", 4, List.of("b"));
        verify(db).addUrgentRecipient("r", 4, "b");
        assertThatThrownBy(() -> service.makeUrgent("b", "r", 4, List.of("a")))
                .isInstanceOf(ForbiddenException.class);
        service.read("b", "r", 4);
        verify(db, never()).acknowledgeUrgent(anyString(), anyLong(), anyString());
        service.acknowledgeUrgent("b", "r", 4);
        verify(db).acknowledgeUrgent("r", 4, "b");
    }

    @Test void editingAppendsImagesOnlyAfterRevisionCheckAndKeepsOriginalFileUrls() {
        var image = new Upload("a.png", "image/png", new byte[]{1});
        var extra = new Upload("b.png", "image/png", new byte[]{2});
        String first = "<span data-chat-attachment=\"0\"></span>";
        String next = "<span data-chat-attachment=\"1\"></span>";
        when(db.access("r","a")).thenReturn(new Access(0,2,"a",true,false));
        when(db.ownEditState("r",1,"a")).thenReturn(new OwnEditState(null, 0));
        when(db.existingAttachments("r",1)).thenReturn(List.of());
        var edit = new Change(0,"正文",false,first);
        assertThatThrownBy(() -> service.change("a","r",1,edit,List.of(image))).isInstanceOf(ConflictException.class);
        verify(db,never()).attach(anyString(),anyLong(),any());
        when(db.change("r",1,"a",0,"正文",false)).thenReturn(1);
        service.change("a","r",1,edit,List.of(image));
        verify(db).setPrimaryFile("r",1,"a.png","image/png");
        verify(db).attach("r",1,image.bytes());
        verify(db).setNextAttachmentIdx("r",1,1);
        when(db.ownEditState("r",1,"a")).thenReturn(new OwnEditState(first, 1));
        when(db.existingAttachments("r",1)).thenReturn(List.of(new ExistingAttachment(0,"a.png","image/png",1)));
        when(db.change("r",1,"a",1,"正文",false)).thenReturn(1);
        service.change("a","r",1,new Change(1,"正文",false,next+first),List.of(extra));
        verify(db).attachExtra("r",1,1,"b.png","image/png",extra.bytes());
        verify(db).setRichBody("r",1,next+first);
        verify(db).setNextAttachmentIdx("r",1,2);
        verify(db,never()).dropMessageAttachments("r",1);
    }

    @Test void editingValidatesExistingFilesAndRejectsLostOrInventedIndices() {
        var images = List.of(new Upload("a.png", "image/png", new byte[]{1}));
        String first = "<span data-chat-attachment=\"0\"></span>";
        when(db.access("r","a")).thenReturn(new Access(0,2,"a",true,false));
        when(db.ownEditState("r",1,"a")).thenReturn(new OwnEditState(first, 1));
        when(db.existingAttachments("r",1)).thenReturn(List.of(new ExistingAttachment(0,"a.png","image/png",1)));
        for (String html : List.of(first, first+first, first.replace("0","1"), first+first.replace("0","2"))) {
            assertThatThrownBy(() -> service.change("a","r",1,new Change(1,"正文",false,html),images))
                    .isInstanceOf(ConflictException.class);
        }
        List<ExistingAttachment> twenty = new java.util.ArrayList<>();
        for (int i = 0; i < 20; i++) twenty.add(new ExistingAttachment(i, i + ".png", "image/png", 1));
        when(db.existingAttachments("r",1)).thenReturn(twenty);
        assertThatThrownBy(() -> service.change("a","r",1,new Change(1,"正文",false,first),images))
                .isInstanceOf(BadRequestException.class);
        when(db.existingAttachments("r",1)).thenReturn(List.of(new ExistingAttachment(0,"a.png","image/png",60L*1024*1024)));
        assertThatThrownBy(() -> service.change("a","r",1,new Change(1,"正文",false,first),images))
                .isInstanceOf(BadRequestException.class);
        verify(db,never()).change(anyString(),anyLong(),anyString(),anyInt(),anyString(),anyBoolean());
    }

    @Test void editingTextBetweenImagesKeepsTheirPositionsAndRejectsLegacyPlainEdits() {
        String original = "<p><span data-chat-attachment=\"0\"></span>中间<span data-chat-attachment=\"1\"></span></p>";
        when(db.access("r","a")).thenReturn(new Access(0,2,"a",true,false));
        when(db.ownEditState("r",1,"a")).thenReturn(new OwnEditState(original, 2));
        when(db.existingAttachments("r",1)).thenReturn(List.of(
                new ExistingAttachment(0,"a.png","image/png",1),
                new ExistingAttachment(1,"b.png","image/png",1)));
        assertThatThrownBy(() -> service.change("a","r",1,new Change(1,"纯文本",false)))
                .isInstanceOf(ConflictException.class);
        verify(db,never()).change(anyString(),anyLong(),anyString(),anyInt(),anyString(),anyBoolean());
        when(db.change("r",1,"a",1,"已改",false)).thenReturn(1);
        String edited = original.replace("中间","已改");
        service.change("a","r",1,new Change(1,"已改",false,edited));
        verify(db).setRichBody("r",1,edited);
        verify(db,never()).dropMessageAttachments(anyString(),anyLong());
    }

    @Test void editingSupportsRemovingAndReplacingImagesWithoutReusingIndices() {
        String original = "<p><span data-chat-attachment=\"0\"></span>原文</p>";
        String replacement = "<p><span data-chat-attachment=\"1\"></span></p>";
        when(db.access("r","a")).thenReturn(new Access(0,5,"a",true,false));
        when(db.ownEditState("r",1,"a")).thenReturn(new OwnEditState(original, 1));
        when(db.existingAttachments("r",1)).thenReturn(List.of(new ExistingAttachment(0,"old.png","image/png",10)));
        when(db.change("r",1,"a",1,"",false)).thenReturn(1);

        // 删原图换新图且删光文字：不复用 idx=0，新图获得 idx=1
        var newImg = new Upload("new.png", "image/png", new byte[]{9});
        service.change("a","r",1,new Change(1,"",false,replacement,List.of(0)),List.of(newImg));
        verify(db).dropPrimaryAttachment("r",1);
        verify(db).clearPrimaryFile("r",1);
        verify(db).dropMaterialChatReferences("r",1,List.of(0));
        verify(db).attachExtra("r",1,1,"new.png","image/png",newImg.bytes());
        verify(db).setNextAttachmentIdx("r",1,2);

        // 文字和图片全删空应报 400
        assertThatThrownBy(() -> service.change("a","r",1,new Change(1,"   ",false,"<p></p>",List.of(0))))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("消息不能为空");
        // 撤回时传 removeAttachments 应报 400
        assertThatThrownBy(() -> service.change("a","r",1,new Change(1,"",true,null,List.of(0))))
                .isInstanceOf(BadRequestException.class);

        // 仅删非内联 PDF 文件会被拒绝
        when(db.ownEditState("r",2,"a")).thenReturn(new OwnEditState("<p>文字<span data-chat-attachment=\"1\"></span></p>", 2));
        when(db.existingAttachments("r",2)).thenReturn(List.of(
                new ExistingAttachment(0,"report.pdf","application/pdf",10),
                new ExistingAttachment(1,"pic.png","image/png",10)));
        assertThatThrownBy(() -> service.change("a","r",2,new Change(0,"文字",false,"<p>文字<span data-chat-attachment=\"1\"></span></p>",List.of(0))))
                .isInstanceOf(BadRequestException.class).hasMessageContaining("仅支持移除图片附件");

        // 满 20 张图时删 1 换 1 允许通过
        List<ExistingAttachment> twenty = new java.util.ArrayList<>();
        StringBuilder html = new StringBuilder("<p>");
        for (int i = 0; i < 20; i++) {
            twenty.add(new ExistingAttachment(i, i + ".png", "image/png", 1));
            html.append("<span data-chat-attachment=\"").append(i).append("\"></span>");
        }
        html.append("</p>");
        when(db.ownEditState("r",3,"a")).thenReturn(new OwnEditState(html.toString(), 20));
        when(db.existingAttachments("r",3)).thenReturn(twenty);
        when(db.change("r",3,"a",0,"",false)).thenReturn(1);
        String swapped = html.toString()
                .replace("<span data-chat-attachment=\"0\"></span>", "<span data-chat-attachment=\"20\"></span>");
        service.change("a","r",3,new Change(0,"",false,swapped,List.of(0)),List.of(newImg));
        verify(db).attachExtra("r",3,20,"new.png","image/png",newImg.bytes());
        verify(db).setNextAttachmentIdx("r",3,21);

        // 无 richBody 的旧/iOS 图片消息直接删原图换新图
        when(db.ownEditState("r",4,"a")).thenReturn(new OwnEditState(null, 5));
        when(db.existingAttachments("r",4)).thenReturn(List.of(new ExistingAttachment(2,"ios.png","image/png",10)));
        when(db.change("r",4,"a",0,"新文字",false)).thenReturn(1);
        service.change("a","r",4,new Change(0,"新文字",false,"<p><span data-chat-attachment=\"5\"></span>新文字</p>",List.of(2)),List.of(newImg));
        verify(db).dropExtraAttachmentsByIndices("r",4,List.of(2));
        verify(db).attachExtra("r",4,5,"new.png","image/png",newImg.bytes());
        verify(db).setNextAttachmentIdx("r",4,6);
    }

    @Test void onlyOwnerCanDissolveAndEveryWebhookIsRevokedUnderRoomLock() {
        when(db.access("room","member")).thenReturn(new Access(0,5,"owner",false,false));
        assertThatThrownBy(() -> service.dissolve("member","room")).isInstanceOf(ForbiddenException.class);
        verify(db,never()).removeParticipants(anyString());
        when(db.access("room","owner")).thenReturn(new Access(0,5,"owner",false,false));
        service.dissolve("owner","room");
        verify(db).removeBots("room");
        verify(db).removeParticipants("room");
        verify(db).dissolve("room");
        when(db.hook(anyString())).thenReturn(new ConversationMapper.Hook("b","room","通知"),(ConversationMapper.Hook)null);
        when(db.lastSeq("room")).thenReturn(5L);
        assertThatThrownBy(() -> service.notifyBot("revoked","消息",null)).isInstanceOf(NotFoundException.class);
        verify(db,never()).advance(anyString(),anyLong());
    }

    @Test void groupAdminCanManageBotsProfilesAndMembersButCannotChangeAnotherAdminsRoleOrRemoveThem() {
        when(db.access("r","admin")).thenReturn(new Access(0,5,"owner",false,true));
        when(db.access("r","peer")).thenReturn(new Access(0,5,"owner",false,true));
        when(db.access("r","member")).thenReturn(new Access(0,5,"owner",false,false));
        when(db.contacts()).thenReturn(List.of("member", "peer").stream().map(id -> new MemberDto(id,id,id,"","")).toList());
        service.createBot("admin","r",new Profile("通知","","",null,false,null));
        service.settings("admin","r",new Settings(null,null,"新群名",List.of("member"),null));
        verify(db).rename("r","新群名");
        verify(db).join("r","member",5);
        service.removeMembers("admin","r",List.of("member"));
        verify(db).leave("r","member");
        assertThatThrownBy(() -> service.removeMembers("admin","r",List.of("peer"))).isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> service.settings("admin","r",new Settings(null,null,null,null,"peer"))).isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> service.setGroupAdmin("admin","r","member",true)).isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> service.dissolve("admin","r")).isInstanceOf(ForbiddenException.class);
        verify(db, never()).leave("r","peer");
    }

    @Test void botWritesReturnTheSavedProfileWithoutScanningAllBots() {
        when(db.access("r", "owner")).thenReturn(new Access(0, 5, "owner", false, false));
        var requested = new Profile(" 通知 ", " 描述 ", "", "#4989ff", false, null);
        assertThatThrownBy(() -> service.createBot("owner", "r",
                new Profile("错误", "", "", "blue", false, null))).isInstanceOf(BadRequestException.class);
        verify(db, never()).addBot(anyString(), any(), any(), anyString(), any(), any());

        var created = service.createBot("owner", "r", requested);
        var profile = new ConversationMapper.Bot(created.id(), "通知", "描述", "#4989ff", 0);
        assertThat(created.profile()).isEqualTo(profile);
        assertThat(created.token()).matches("[0-9a-f]{64}");
        verify(db).addBot(eq("r"), eq(profile), isNull(), matches("[0-9a-f]{64}"), any(), any());
        verify(db, never()).setSecret(anyString(), anyString(), anyString(), any(), any());

        var updated = new ConversationMapper.Bot(created.id(), "通知", "描述", "#4989ff", 3);
        when(db.bot("r", created.id())).thenReturn(updated);
        assertThat(service.updateBot("owner", "r", created.id(), requested)).isEqualTo(updated);
        verify(db).botProfile("r", created.id(), "通知", "描述", "#4989ff", false, null);
        assertThatThrownBy(() -> service.updateBot("owner", "r", "unavailable", requested))
                .isInstanceOf(NotFoundException.class);
        verify(db, never()).bots(anyString());
    }

    @Test void onlyGroupOwnerAssignsExistingMembersAndRevocationAppliesImmediately() {
        when(db.access("r","owner")).thenReturn(new Access(0,5,"owner",false,false));
        when(db.access("r","member")).thenReturn(new Access(0,5,"owner",false,false));
        service.setGroupAdmin("owner","r","member",true);
        verify(db).setGroupAdmin("r","member",true);
        service.setGroupAdmin("owner","r","member",false);
        verify(db).setGroupAdmin("r","member",false);
        assertThatThrownBy(() -> service.botDetail("member","r","b")).isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> service.setGroupAdmin("owner","r","absent",true)).isInstanceOf(NotFoundException.class);
    }

    @Test void ordinaryMembersCannotReadOrRotateTheRoomScopedWebhook() {
        when(db.access("r","m")).thenReturn(new Access(0,0,"o",false,false));
        assertThatThrownBy(() -> service.botDetail("m","r","b")).isInstanceOf(ForbiddenException.class);
        assertThatThrownBy(() -> service.resetBot("m","r","b")).isInstanceOf(ForbiddenException.class);
        when(db.access("r","o")).thenReturn(new Access(0,0,"o",false,false));
        when(db.botSecret("r","b")).thenReturn(new ConversationMapper.BotSecret("b",null,null));
        assertThatThrownBy(() -> service.botDetail("o","r","other")).isInstanceOf(NotFoundException.class);
        assertThat(service.botDetail("o","r","b").token()).isNull();
        verify(db,never()).setSecret(anyString(),anyString(),anyString(),any(),any());
        var encrypted = crypto.encrypt("local-test");
        when(db.botSecret("r","b")).thenReturn(new ConversationMapper.BotSecret("b",encrypted.ciphertext(),encrypted.nonce()));
        assertThat(service.botDetail("o","r","b").token()).isEqualTo("local-test");
    }

    @Test void completionIsPerMemberAndUsesCurrentMessageSequence() {
        when(db.access("r","b")).thenReturn(new Access(2,8,"a",false,false));
        service.organize("b","r",new Organization(null,null,null,true));
        verify(db).read("r","b",8);
        verify(db).organize("r","b",null,null,false,true,8);
        verify(db,never()).leave(anyString(),anyString());
    }

    @Test void handshakeCannotTargetAnotherRoomOrAnotherDevice() {
        when(db.access("r","a")).thenReturn(new Access(0,2,"a",true,false));
        assertThatThrownBy(() -> rtc.poll("a","r","other",null)).isInstanceOf(ConflictException.class);
        when(calls.heartbeat("r","a","e")).thenReturn(1);
        assertThatThrownBy(() -> rtc.poll("a","r","e",new ConversationCallService.Signal("outside","v=0")))
                .isInstanceOf(NotFoundException.class);
        verify(calls,never()).signal(anyString(),anyString(),anyString());
    }

    @Test void multiAttachmentSendDownloadRecallAndClientVersionComparison(@org.junit.jupiter.api.io.TempDir java.nio.file.Path releaseRoot) throws Exception {
        java.nio.file.Files.writeString(releaseRoot.resolve("latest.json"), "{\"version\":\"2.0.0-alpha.1537\"}");
        var versionService = new DesktopReleaseVersionService(new com.fasterxml.jackson.databind.ObjectMapper(), releaseRoot.toString());
        var svc = new ConversationService(db, calls, crypto, versionService);

        when(db.access("r", "a")).thenReturn(new Access(0, 4, "a", true, false));
        when(db.sent("r", "a", "multi-nonce")).thenReturn(null);
        var uploads = List.of(
                new Upload("first.png", "image/png", new byte[]{1, 2}),
                new Upload("second.png", "image/png", new byte[]{3, 4}),
                new Upload("doc.txt", "application/octet-stream", new byte[]{5, 6}));
        long seq = svc.send("a", "r", new Send("multi-nonce", "", null, "<p><span data-chat-attachment=\"0\"></span></p>"), uploads);
        assertThat(seq).isEqualTo(5);
        verify(db).insert("r", 5, "a", "multi-nonce", "", null, "first.png", "image/png");
        verify(db).setRichBody("r", 5, "<p><span data-chat-attachment=\"0\"></span></p>");
        verify(db).attach("r", 5, uploads.get(0).bytes());
        verify(db).attachExtra("r", 5, 1, "second.png", "image/png", uploads.get(1).bytes());
        verify(db).attachExtra("r", 5, 2, "doc.txt", "application/octet-stream", uploads.get(2).bytes());

        when(db.attachmentExtra("r", "a", 5, 1)).thenReturn(new ConversationMapper.Binary("second.png", "image/png", new byte[]{3, 4}));
        assertThat(svc.file("a", "r", 5, 1).fileName()).isEqualTo("second.png");
        assertThatThrownBy(() -> svc.file("a", "r", 5, -1)).isInstanceOf(NotFoundException.class);

        when(db.access("r", "a")).thenReturn(new Access(0, 5, "a", true, false));
        when(db.change("r", 5, "a", 0, "", true)).thenReturn(1);
        svc.change("a", "r", 5, new Change(0, "", true));
        verify(db).dropMessageAttachments("r", 5);
        verify(db).dropMessageAttachments("r", 5);

        svc.recordClientVersion("a", "2.0.0-alpha.1536", "macOS");
        svc.recordClientVersion("a", "2.0.0-alpha.1536", "macOS");
        verify(db, times(1)).upsertClientVersion("a", "2.0.0-alpha.1536", "mac");

        when(db.people("a")).thenReturn(List.of(
                new ConversationMapper.Person("r", "b", "乙", 0, 5, null, false, "2.0.0-alpha.1536", "mac", false, 12345L, 67890L, 98765L),
                new ConversationMapper.Person("r", "c", "丙", 0, 5, null, false, "2.0.0-alpha.1537", "windows", false, 0, null, null)));
        var inbox = svc.inbox("a");
        assertThat(inbox.latestClientVersion()).isEqualTo("2.0.0-alpha.1537");
        assertThat(inbox.people().get(0).lastWaterAt()).isEqualTo(12345L);
        assertThat(inbox.people().get(0).lastReadyAt()).isEqualTo(67890L);
        assertThat(inbox.people().get(0).lastOfflineAt()).isEqualTo(98765L);
        assertThat(inbox.people().get(0).clientOutdated()).isTrue();
        assertThat(inbox.people().get(1).lastReadyAt()).isNull();
        assertThat(inbox.people().get(1).lastOfflineAt()).isNull();
        assertThat(inbox.people().get(1).clientOutdated()).isFalse();
    }

    @Test void supportsMultipleReactionsPerMemberOnSameMessageAndIndividualRemoval() {
        when(db.access("r", "a")).thenReturn(new Access(0, 5, "a", true, false));
        when(db.react("r", 2, "a", "👍")).thenReturn(1);
        when(db.react("r", 2, "a", "👌")).thenReturn(1);

        service.react("a", "r", 2, "👍");
        service.react("a", "r", 2, "👌", true);

        verify(db, never()).clearReactions(anyString(), anyLong(), anyString());
        verify(db).react("r", 2, "a", "👍");
        verify(db).react("r", 2, "a", "👌");

        // 幂等重复添加同一表情不会重复写库
        when(db.hasReaction("r", 2, "a", "👍")).thenReturn(true);
        service.react("a", "r", 2, "👍", true);
        verify(db, times(1)).react("r", 2, "a", "👍");

        // 取消单个表情仅删除对应行
        service.react("a", "r", 2, "👍", false);
        verify(db).removeReaction("r", 2, "a", "👍");

        // 传空表情保持旧版清空兼容
        service.react("a", "r", 2, "", true);
        verify(db).clearReactions("r", 2, "a");

        // 超过单条消息个人表情上限拒绝写入
        when(db.hasReaction("r", 2, "a", "🎉")).thenReturn(false);
        when(db.countOwnReactions("r", 2, "a")).thenReturn(20);
        assertThatThrownBy(() -> service.react("a", "r", 2, "🎉", true))
                .isInstanceOf(BadRequestException.class);

        // 消息已撤回且行不存在时抛出冲突
        when(db.countOwnReactions("r", 3, "a")).thenReturn(0);
        when(db.react("r", 3, "a", "👍")).thenReturn(0);
        when(db.hasReaction("r", 3, "a", "👍")).thenReturn(false);
        assertThatThrownBy(() -> service.react("a", "r", 3, "👍", true))
                .isInstanceOf(ConflictException.class);
    }
}
