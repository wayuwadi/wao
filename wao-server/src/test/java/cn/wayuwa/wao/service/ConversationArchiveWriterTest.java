package cn.wayuwa.wao.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.KbEntity;
import cn.wayuwa.wao.domain.KbFolderEntity;
import cn.wayuwa.wao.dto.DocDto;
import cn.wayuwa.wao.mapper.ConversationDailyArchiveMapper;
import cn.wayuwa.wao.mapper.KbMapper;
import java.time.LocalDate;
import java.util.Set;
import java.util.UUID;
import org.apache.ibatis.session.Configuration;
import org.junit.jupiter.api.Test;
import org.mybatis.spring.SqlSessionFactoryBean;
import org.mybatis.spring.SqlSessionTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

class ConversationArchiveWriterTest {
    @Test
    void onlyExactPrivatePairVisibleOnBothSidesWithDayBoundariesAndAllFileNames() throws Exception {
        var source = new DriverManagerDataSource("jdbc:h2:mem:" + UUID.randomUUID() + ";MODE=MySQL;DB_CLOSE_DELAY=-1", "sa", "");
        var jdbc = new JdbcTemplate(source);
        jdbc.execute("CREATE TABLE system_setting(cfg_key VARCHAR(64), cfg_value VARCHAR(64))");
        jdbc.execute("INSERT INTO system_setting VALUES('conversation.archive.kb-id','kb')");
        jdbc.execute("CREATE TABLE automation_job(id VARCHAR(32), status VARCHAR(16))");
        jdbc.execute("INSERT INTO automation_job VALUES ('conversation-daily-archive','正常')");
        jdbc.execute("CREATE TABLE im_room(id VARCHAR(32), direct_key VARCHAR(64), dissolved BOOLEAN)");
        jdbc.execute("CREATE TABLE im_participant(room_id VARCHAR(32), member_id VARCHAR(32), joined_seq INT)");
        jdbc.execute("CREATE TABLE im_message(room_id VARCHAR(32), seq BIGINT, sender_id VARCHAR(32), created_at TIMESTAMP, body TEXT, file_name TEXT, recalled BOOLEAN, bot_id TEXT, deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL)");
        jdbc.execute("CREATE TABLE im_message_attachment(room_id VARCHAR(32), seq BIGINT, idx INT, file_name TEXT)");
        String key = ConversationService.directKey(Set.of("wd", "wg"));
        jdbc.update("INSERT INTO im_room VALUES('pair',?,false),('group',null,false),('other','other',false)", key);
        jdbc.execute("INSERT INTO im_participant VALUES('pair','wg',0),('pair','wd',1),('group','wg',0),('group','wd',0),('other','wg',0),('other','x',0)");
        jdbc.execute("""
            INSERT INTO im_message(room_id, seq, sender_id, created_at, body, file_name, recalled, bot_id) VALUES
            ('pair',1,'wg','2026-12-14 00:00:00','before join',NULL,false,NULL),
            ('pair',2,'wg','2026-12-14 00:00:00','first',NULL,false,NULL),
            ('pair',3,'wd','2026-12-14 23:59:59.999','second','a',false,NULL),
            ('pair',8,'wg','2026-12-13 23:59:59.999','yesterday',NULL,false,NULL),
            ('pair',4,'wg','2026-12-15 00:00:00','tomorrow',NULL,false,NULL),
            ('pair',5,'wd','2026-12-14 08:00:00','recalled',NULL,true,NULL),
            ('pair',6,'x','2026-12-14 09:00:00','outsider',NULL,false,NULL),
            ('pair',7,NULL,'2026-12-14 10:00:00','robot',NULL,false,'b'),
            ('group',1,'wg','2026-12-14 11:00:00','group',NULL,false,NULL),
            ('other',1,'wg','2026-12-14 11:00:00','other',NULL,false,NULL)
            """);
        jdbc.execute("INSERT INTO im_message_attachment VALUES ('pair',3,1,'photo.jpg'),('pair',3,2,'c')");
        var config = new Configuration();
        config.setMapUnderscoreToCamelCase(true);
        config.addMapper(ConversationDailyArchiveMapper.class);
        var factory = new SqlSessionFactoryBean(); factory.setConfiguration(config); factory.setDataSource(source);
        var db = new SqlSessionTemplate(factory.getObject()).getMapper(ConversationDailyArchiveMapper.class);
        var libs = mock(KbMapper.class);
        var kb = new KbEntity(); kb.setId("kb"); kb.setOwnerId("wd"); kb.setPerm("成员可编辑");
        when(libs.selectByIdForUpdate("kb")).thenReturn(kb);
        var knowledge = mock(KnowledgeService.class);
        var writer = new ConversationArchiveWriter(db, libs, knowledge);
        var day = LocalDate.of(2026,12,14);
        assertThatThrownBy(() -> writer.archive(day)).isInstanceOf(BadRequestException.class);
        verifyNoInteractions(knowledge);
        kb.setPerm("双人:wg");
        var access = new KnowledgeAccessService(libs, null);
        assertThat(access.visible(kb, "wg")).isTrue();
        assertThat(access.visible(kb, "wd")).isTrue();
        assertThat(access.visible(kb, "x")).isFalse();
        var folder = new KbFolderEntity(); folder.setId("folder");
        when(knowledge.ensureAutoFolder(eq("kb"), anyString())).thenReturn(folder);
        var doc = mock(DocDto.class); when(doc.id()).thenReturn("doc");
        when(knowledge.upsertAutoDoc(eq("kb"),eq("folder"),eq("WAO 私聊 · 2026-12-14"),
                argThat(rows -> rows.size()==5 && rows.get(0).p().contains("first") && rows.get(1).p().contains("second")
                        && "![photo.jpg](/api/conversations/pair/files/3/1)".equals(rows.get(3).p())
                        && "[附件 · c](/api/conversations/pair/files/3/2)".equals(rows.get(4).p())),
                eq("wao-direct:" + key),eq(day),anyLong())).thenReturn(doc);
        assertThat(writer.archive(day)).isEqualTo(new ConversationArchiveWriter.Result("doc",2));
        assertThat(writer.archive(day.minusDays(2))).isEqualTo(new ConversationArchiveWriter.Result("",0));
        verify(knowledge, times(1)).ensureAutoFolder(eq("kb"), anyString());
        jdbc.execute("INSERT INTO im_participant VALUES('pair','x',0)");
        assertThat(writer.archive(day).count()).isZero();
        jdbc.execute("UPDATE automation_job SET status='已暂停'");
        assertThatThrownBy(() -> writer.archive(day)).hasMessage("ARCHIVE_DISABLED");
    }
}
