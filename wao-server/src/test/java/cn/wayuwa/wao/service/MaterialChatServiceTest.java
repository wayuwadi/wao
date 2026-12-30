package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.NotFoundException;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import static org.junit.jupiter.api.Assertions.*;

class MaterialChatServiceTest {
    @Test void projectsOnlySavedVisibleAttachmentsAndNeverCopiesBytes() {
        JdbcTemplate db = new JdbcTemplate(new DriverManagerDataSource(
            "jdbc:h2:mem:materials;MODE=MySQL;DB_CLOSE_DELAY=-1","sa",""));
        db.execute("CREATE TABLE member(id VARCHAR, name VARCHAR)");
        db.execute("CREATE TABLE im_participant(member_id VARCHAR, room_id VARCHAR, joined_seq BIGINT)");
        db.execute("CREATE TABLE im_room(id VARCHAR, title VARCHAR, dissolved BOOLEAN DEFAULT FALSE, room_kind VARCHAR DEFAULT 'group')");
        db.execute("CREATE TABLE im_message(room_id VARCHAR,seq BIGINT, sender_id VARCHAR,bot_name VARCHAR, file_name VARCHAR, media_type VARCHAR, recalled BOOLEAN, created_at TIMESTAMP, deleted BOOLEAN NOT NULL DEFAULT FALSE, deleted_at TIMESTAMP NULL, deleted_by VARCHAR(32) NULL)");
        db.execute("CREATE TABLE im_attachment(room_id VARCHAR,seq BIGINT)");
        db.execute("CREATE TABLE im_message_attachment(room_id VARCHAR,seq BIGINT,idx INT,file_name VARCHAR, media_type VARCHAR)");
        db.execute("CREATE TABLE material_chat_reference(member_id VARCHAR,room_id VARCHAR,seq BIGINT,idx INT,saved_at TIMESTAMP,PRIMARY KEY(member_id,room_id,seq,idx))");
        db.update("INSERT INTO member VALUES('a','小林')");
        db.update("INSERT INTO im_room(id,title,dissolved,room_kind) VALUES('room','活动',false,'group'),('topic1','历史话题',false,'topic'),('gone','已解散',true,'group')");
        db.update("INSERT INTO im_participant VALUES('a','room',0),('b','room',2),('a','topic1',0),('a','gone',0)");
        db.update("INSERT INTO im_message(room_id,seq,sender_id,bot_name,file_name,media_type,recalled,created_at) VALUES('room',2,'a',null,'x.pdf','application/pdf',false,CURRENT_TIMESTAMP),('topic1',1,'a',null,'t.pdf','application/pdf',false,CURRENT_TIMESTAMP),('gone',1,'a',null,'g.pdf','application/pdf',false,CURRENT_TIMESTAMP)");
        db.update("INSERT INTO im_attachment VALUES('room',2),('topic1',1),('gone',1)");
        db.update("INSERT INTO im_message_attachment VALUES('room',2,1,'y.txt','text/plain')");
        var service=new MaterialChatService(db);
        assertThrows(NotFoundException.class,()->service.save("b","room",2,0));
        assertThrows(NotFoundException.class,()->service.save("a","room",2,9));
        assertThrows(NotFoundException.class,()->service.save("c","room",2,0));
        assertThrows(NotFoundException.class,()->service.save("a","topic1",1,0));
        assertThrows(NotFoundException.class,()->service.save("a","gone",1,0));
        service.save("a","room",2,0);
        service.save("a","room",2,1);
        service.save("a","room",2,1);
        assertEquals(2,service.list("a").size());
        assertTrue(service.list("b").isEmpty());
        service.remove("a","room",2,0);
        var item=service.list("a").get(0);
        assertEquals("小林",item.author());
        assertEquals("y.txt",item.name());
        db.update("UPDATE im_message SET recalled=true");
        assertTrue(service.list("a").isEmpty());
        assertThrows(NotFoundException.class,()->service.save("a","room",2,0));
        db.update("UPDATE im_message SET recalled=false");
        db.update("DELETE FROM im_participant");
        assertTrue(service.list("a").isEmpty());
    }
}
