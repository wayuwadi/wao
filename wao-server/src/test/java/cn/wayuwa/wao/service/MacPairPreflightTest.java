package cn.wayuwa.wao.service;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.init.ResourceDatabasePopulator;
import org.springframework.core.io.ClassPathResource;
import java.util.*;
import static org.assertj.core.api.Assertions.*;
import org.junit.jupiter.api.Test;
@SpringBootTest(properties={"spring.datasource.url=jdbc:h2:mem:macprobe;MODE=MySQL;DB_CLOSE_DELAY=-1","wao.mac.sync-members=first,second"})
class MacPairPreflightTest {
 @Autowired MacSync sync;
 @Autowired JdbcTemplate db;
 @Test void pair() {
  new ResourceDatabasePopulator(new ClassPathResource("db/migration/V220__mac_sync.sql")).execute(db.getDataSource());
  db.execute("create table system_setting(cfg_key varchar(64) primary key,cfg_value text,updated_at timestamp)");
  db.execute("create table kb(id varchar primary key, name varchar,icon varchar,color varchar,project_id varchar,auto boolean,description varchar,group_id varchar,perm varchar,owner_id varchar,ord int,notes boolean,deleted_at timestamp,deleted_by varchar,directory_json varchar)");
  db.execute("create table kb_folder(id varchar primary key,kb_id varchar,name varchar,ord int,deleted_at timestamp,cascade_del boolean)");
  db.execute("create table doc(id varchar primary key,author_id varchar,kb_id varchar,folder_id varchar,ord int,deleted_at timestamp,archived_at timestamp)");
  var item=new MacSync.Item("kb","local-123","Probe","",null,null,null,null,null,false,null);
  var saved=write(item,null,"a");
  var base=list("first").get(0);
  assertThat(base.version()).isEqualTo(saved.version());
  assertThat(list("second")).isEmpty();
  var result=write(withStatus(base,"双人:second"),base,"b");
  assertThat(list("second")).hasSize(1);
  assertThat(list("second").get(0).shared()).isTrue();
  assertThat(list("third")).isEmpty();
  var next=list("first").get(0);
  assertThat(next.version()).isEqualTo(result.version());
  assertThatThrownBy(()->write(withStatus(base,"仅自己"),base,"c")).isInstanceOf(cn.wayuwa.wao.common.ConflictException.class);
  db.update("insert into system_setting(cfg_key,cfg_value) values('conversation.archive.kb-id',?)",next.id());
  assertThatThrownBy(()->write(withStatus(next,"仅自己"),next,"e"))
      .isInstanceOf(cn.wayuwa.wao.common.BadRequestException.class).hasMessageContaining("聊天备份库");
  assertThat(list("second")).hasSize(1);
  db.update("delete from system_setting where cfg_key='conversation.archive.kb-id'");
  write(withStatus(next,"仅自己"),next,"d");
  assertThat(list("second")).isEmpty();
 }
 MacSync.Item withStatus(MacSync.Item i,String status){return new MacSync.Item("kb",i.id(),i.title(),i.body(),status,null,i.folder(),null,i.version(),false,null);}
 List<MacSync.Item> list(String m){return KnowledgeAccessService.asMember(m,()->sync.pull(m,"kb",Map.of()).items());}
 MacSync.Receipt write(MacSync.Item i,MacSync.Item b,String op){return KnowledgeAccessService.asMember("first",()->sync.write("account","first","e".repeat(32),new MacSync.Change(op.repeat(32),i,b,false)));}
}
