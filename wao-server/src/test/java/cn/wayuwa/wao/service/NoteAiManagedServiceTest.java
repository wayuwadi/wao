package cn.wayuwa.wao.service;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;
import static org.mockito.ArgumentMatchers.*;
import cn.wayuwa.wao.common.*;
import cn.wayuwa.wao.dto.*;
import cn.wayuwa.wao.mapper.MemberPreferenceMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.*;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.datasource.init.ScriptUtils;

/** 进程内 SQL 验证策略、幂等与来源；不冒充真实模型或 MySQL 验收。 */
class NoteAiManagedServiceTest {
 JdbcTemplate db; TransactionTemplate tx; NoteAiSettingsService settings; NoteAiManagedService managed;
 Map<String,String> values; KnowledgeService knowledge; TextPolishJobService text; ArticleImageService image;
 NoteTagService noteTags;
 @BeforeEach void setup() throws Exception {
  var ds=new DriverManagerDataSource("jdbc:h2:mem:"+UUID.randomUUID()+";MODE=MySQL;DB_CLOSE_DELAY=-1","sa","");
  db=new JdbcTemplate(ds);tx=new TransactionTemplate(new DataSourceTransactionManager(ds));
  db.execute("CREATE TABLE member(id VARCHAR(32) PRIMARY KEY)");db.update("INSERT INTO member VALUES('m')");
  db.execute("CREATE TABLE doc(id VARCHAR(32) PRIMARY KEY,author_id VARCHAR(32),kb_id VARCHAR(32),deleted_at TIMESTAMP,archived_at TIMESTAMP)");db.update("INSERT INTO doc VALUES('n','m','kb-notes',NULL,NULL)");
  db.execute("CREATE TABLE note_ai_workflow(doc_id VARCHAR(32) PRIMARY KEY,member_id VARCHAR(32),base_rev INT,original_title VARCHAR(256),source_markdown_hash CHAR(64),title_status VARCHAR(16),image_status VARCHAR(16),polish_status VARCHAR(16),last_error VARCHAR(500),updated_at TIMESTAMP)");
  try(var connection=ds.getConnection()){
   ScriptUtils.executeSqlScript(connection,new ClassPathResource("db/migration/V176__note_save_ai_settings.sql"));
   ScriptUtils.executeSqlScript(connection,new ClassPathResource("db/migration/V209__note_auto_polish_disabled.sql"));
  }
  values=new LinkedHashMap<>();values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false}");var prefs=mock(MemberPreferenceMapper.class);
  when(prefs.find(anyString(),anyString())).thenAnswer(c->values.get(c.getArgument(1)));
  doAnswer(c->{values.put(c.getArgument(1),c.getArgument(2));return null;}).when(prefs).upsert(anyString(),anyString(),anyString());
  settings=new NoteAiSettingsService(db,prefs,new ObjectMapper());knowledge=mock(KnowledgeService.class);text=mock(TextPolishJobService.class);image=mock(ArticleImageService.class);
  ObjectProvider<KnowledgeService> provider=mock(ObjectProvider.class);when(provider.getObject()).thenReturn(knowledge);
  when(text.submit(any(),any(),any(),any(),any(),any(),any())).thenReturn(new TextPolishJobService.Result("job", "QUEUED", "等待", null, null, null));
  managed=new NoteAiManagedService(db,new ObjectMapper(),settings,provider,text,image,mock(NotePolishVersionService.class));
  noteTags=mock(NoteTagService.class);
  when(noteTags.list(org.mockito.ArgumentMatchers.anyString())).thenReturn(List.of());
  org.springframework.test.util.ReflectionTestUtils.setField(managed,"noteTags",noteTags);
 }
 DocDto doc(String body,String title,int rev){return new DocDto("n",title,"m",null,null,false,List.of(),List.of(),new RichDocContentDto(1,null,body),List.of(),"kb-notes",null,rev);}
 @ParameterizedTest
 @ValueSource(booleans = {false, true})
 void disablingOnlyTheSwitchInvalidatesQueuedAndRunningPolish(boolean running) {
  companion("AUTO");
  values.put(NoteAiSettingsService.DEFAULTS,"{\"title\":false,\"image\":false,\"thinking\":false}");
  var original=doc("保留正文的原始措辞。","标题",1);
  when(knowledge.getDoc("n")).thenReturn(original);
  tx.executeWithoutResult(t->managed.saved(original,"m","标题",null));
  assertThat(managed.status("n","m").polish()).isEqualTo("PENDING");
  if(running){
   tx.executeWithoutResult(t->managed.advance("n"));
   assertThat(managed.status("n","m").polish()).isEqualTo("RUNNING");
   db.execute("CREATE TABLE IF NOT EXISTS text_polish_job(id VARCHAR(32))");
   db.execute("ALTER TABLE text_polish_job ADD COLUMN IF NOT EXISTS ai_run_id VARCHAR(32)");
   db.update("INSERT INTO text_polish_job(id,ai_run_id) VALUES('job','run')");
   assertThat(Boolean.TRUE.equals(tx.execute(t->managed.mayStart("run")))).isTrue();
  }
  String cycle=db.queryForObject("SELECT cycle_id FROM note_ai_save_signal",String.class);
  var off=new DocDto("n",original.title(),"m",null,null,false,List.of(),List.of(),original.content(),
      List.of(),"kb-notes",null,2,List.of(),true,false,"document",null,true);
  when(knowledge.getDoc("n")).thenReturn(off);
  tx.executeWithoutResult(t->{
   settings.lockMember("m");
   db.update("UPDATE doc SET auto_polish_disabled=TRUE WHERE id='n'");
   managed.disableAutoPolish("n","m");
   managed.saved(off,"m",null,null);
  });
  assertThat(db.queryForObject("SELECT cycle_id FROM note_ai_save_signal",String.class)).isEqualTo(cycle);
  if(running){
   assertThat(Boolean.TRUE.equals(tx.execute(t->managed.mayStart("run")))).isFalse();
   when(text.get("m","job")).thenReturn(new TextPolishJobService.Result("job","SUCCEEDED","完成","迟到的改写",null,null));
  }
  // Re-enabling with the same body must not revive the cancelled attempt.
  var on=doc(original.content().markdown(),"标题",3);
  when(knowledge.getDoc("n")).thenReturn(on);
  tx.executeWithoutResult(t->{
   settings.lockMember("m");
   db.update("UPDATE doc SET auto_polish_disabled=FALSE WHERE id='n'");
   managed.saved(on,"m",null,null);
  });
  tx.executeWithoutResult(t->managed.advance("n"));
  tx.executeWithoutResult(t->managed.retry("m","n"));
  assertThat(managed.status("n","m").polish()).isEqualTo("SKIPPED");
  verify(text,times(running?1:0)).submit(any(),any(),any(),any(),any(),any(),any());
  verify(knowledge,never()).updateDerivedNote(any(),any());
 }
 @Test void automaticCoverKeepsLegacyBodyAndDoesNotInvalidateOtherStages(){
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":true,\"polish\":true}");
  String body="早起下楼的真实记录。".repeat(12)+"\n\n第二段保留原样。";
  var current=new java.util.concurrent.atomic.AtomicReference<>(new DocDto("n","首行","m",null,null,false,
      List.of(),List.of(new DocBlockDto(null,null,body,null,null)),null,List.of(),"kb-notes",null,1));
  when(knowledge.getDoc("n")).thenAnswer(c->current.get());
  when(image.startNoteWorkflow(any(),any())).thenReturn(new ArticleImageJobDto("IMAGE","QUEUED","等待",null));
  when(image.get("m","IMAGE")).thenReturn(new ArticleImageJobDto("IMAGE","SUCCEEDED","完成","/api/images/cover/raw"));
  when(text.get("m","job")).thenReturn(new TextPolishJobService.Result("job","QUEUED","等待",null,null,null));
  when(knowledge.updateDerivedNote(eq("n"),any())).thenAnswer(c->{
   PatchDocRequest patch=c.getArgument(1);
   assertThat(patch.expectedRev()).isEqualTo(current.get().rev());
   assertThat(patch.content().markdown()).isEqualTo("![文章总览图](/api/images/cover/raw \"wao-image-size:50%xauto\")\n\n"+body);
   current.set(doc(patch.content().markdown(),current.get().title(),2));return current.get();
  });
  tx.executeWithoutResult(t->managed.saved(current.get(),"m","",null));
  tx.executeWithoutResult(t->managed.advance("n"));
  tx.executeWithoutResult(t->managed.advance("n"));
  assertThat(managed.status("n","m").image()).isEqualTo("DONE");
  assertThat(managed.status("n","m").polish()).isEqualTo("RUNNING");
  assertThat(NoteAiManagedService.fingerprint(body)).isEqualTo(db.queryForObject("SELECT body_hash FROM note_ai_save_signal",String.class));
 }
 @Test void legacyConversionKeepsStructureButNeverResurrectsStaleBlocks(){
  var blocks=List.of(new DocBlockDto(null,"三级标题",null,null,null,3),new DocBlockDto(null,null,"正文\n\n![原图](/api/images/original/raw)",null,null),
      new DocBlockDto(null,null,null,List.of("甲","乙"),null),new DocBlockDto(null,null,null,null,List.of("引用","作者")),new DocBlockDto("提示",null,null,null,null));
  var legacy=new DocDto("n","标题","m",null,null,false,List.of(),blocks,null,List.of(),"kb-notes",null,1);
  assertThat(NoteMarkdown.of(legacy)).isEqualTo("### 三级标题\n\n正文\n\n![原图](/api/images/original/raw)\n\n- 甲\n- 乙\n\n> 引用 —— 作者\n\n!> 提示");
  var intentionallyEmpty=new DocDto("n","标题","m",null,null,false,List.of(),blocks,new RichDocContentDto(1,null,""),List.of(),"kb-notes",null,2);
  assertThat(NoteMarkdown.of(intentionallyEmpty)).isEmpty();
 }
 @Test void removedCoverIsRetryableAndIdenticalBodySaveDoesNotRegenerateIt(){
  var current=doc("记录".repeat(60),"标题",2);when(knowledge.getDoc("n")).thenReturn(current);
  tx.executeWithoutResult(t->managed.saved(current,"m","标题",null));
  db.update("UPDATE note_ai_save_signal SET cover_url='/api/images/old/raw'");
  db.update("UPDATE note_ai_stage_attempt SET state='SKIPPED',reason_code='EXISTING_IMAGE' WHERE stage='image'");
  assertThat(managed.status("n","m").stages().get("image").reasonCode()).isEqualTo("COVER_REMOVED");
  assertThat(managed.status("n","m").stages().get("image").retryable()).isTrue();
  verify(image,never()).startNoteWorkflow(any(),any());
  tx.executeWithoutResult(t->managed.saved(current,"m","标题",null));
  assertThat(db.queryForObject("SELECT cover_url FROM note_ai_save_signal",String.class)).isNull();
  assertThat(managed.status("n","m").image()).isEqualTo("SKIPPED");
  tx.executeWithoutResult(t->managed.saved(doc(current.content().markdown()+"新思考","标题",3),"m","标题",null));
  assertThat(managed.status("n","m").image()).isEqualTo("PENDING");
 }
 @Test void richDocumentIsAuthoritativeForCoverPresence() throws Exception {
  String cover="/api/images/old/raw",body="记录".repeat(60);
  for(boolean present:List.of(false,true)){
   db.update("DELETE FROM note_ai_stage_attempt");db.update("DELETE FROM note_ai_save_signal");
   var tree=new ObjectMapper().readTree(present?"{\"type\":\"doc\",\"content\":[{\"type\":\"image\",\"attrs\":{\"src\":\"/api/images/old/raw\"}}]}":"{\"type\":\"doc\",\"content\":[{\"type\":\"paragraph\"}]}");
   var current=new DocDto("n","标题","m",null,null,false,List.of(),List.of(),new RichDocContentDto(1,tree,"![文章总览图]("+cover+")\n\n"+body),List.of(),"kb-notes",null,1);
   when(knowledge.getDoc("n")).thenReturn(current);
   tx.executeWithoutResult(t->managed.saved(current,"m","标题",null));db.update("UPDATE note_ai_save_signal SET cover_url=?",cover);
   db.update("UPDATE note_ai_stage_attempt SET state='DONE',reason_code='APPLIED' WHERE stage='image'");
   assertThat(managed.status("n","m").stages().get("image").reasonCode()).isEqualTo(present?"APPLIED":"COVER_REMOVED");
  }
 }
 @Test void plainImageUrlIsNotACoverAndPolishDoesNotBringDeletedCoverBack(){
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":false,\"polish\":true}");
  var current=doc("链接 /api/images/old/raw 是资料","标题",1);when(knowledge.getDoc("n")).thenReturn(current);
  tx.executeWithoutResult(t->managed.saved(current,"m","标题",null));db.update("UPDATE note_ai_save_signal SET cover_url='/api/images/old/raw'");
  tx.executeWithoutResult(t->managed.advance("n"));
  when(text.get("m","job")).thenReturn(new TextPolishJobService.Result("job","SUCCEEDED","完成","整理后的资料",null,null));
  when(knowledge.updateDerivedNote(eq("n"),any())).thenAnswer(c->{PatchDocRequest patch=c.getArgument(1);assertThat(patch.content().markdown()).isEqualTo("整理后的资料");return doc(patch.content().markdown(),"标题",2);});
  tx.executeWithoutResult(t->managed.advance("n"));
  assertThat(managed.status("n","m").polish()).isEqualTo("DONE");
 }
 NoteAiCompanionService companion(String mode){
  db.execute("ALTER TABLE note_ai_stage_attempt ADD COLUMN result_mode VARCHAR(16) DEFAULT 'AUTO'");
  db.execute("ALTER TABLE note_ai_stage_attempt ADD COLUMN cancel_requested BOOLEAN DEFAULT FALSE");
  var companion=mock(NoteAiCompanionService.class);
  ObjectProvider<NoteAiCompanionService> provider=mock(ObjectProvider.class);
  when(provider.getObject()).thenReturn(companion);
  when(companion.preference("m")).thenReturn(Map.of("mode",mode));
  when(companion.polishedContent(any(),anyString())).thenAnswer(c->new RichDocContentDto(1,null,c.getArgument(1)));
  org.springframework.test.util.ReflectionTestUtils.setField(managed,"companion",provider);
  return companion;
 }
 @Test void savedIdentityChoiceFlowsToAutomaticImageAndRemainsCycleScoped(){
  var identities=mock(DigitalMemberService.class);
  ObjectProvider<DigitalMemberService> provider=mock(ObjectProvider.class);when(provider.getObject()).thenReturn(identities);
  org.springframework.test.util.ReflectionTestUtils.setField(managed,"digitalMembers",provider);
  var selection=new cn.wayuwa.wao.dto.DigitalMemberDtos.IdentitySelection("none",null,null);
  when(identities.noteSelection(eq("m"),eq("n"),anyString())).thenReturn(selection);
  when(image.startNoteWorkflow(anyString(),any())).thenReturn(new ArticleImageJobDto("image","QUEUED","等待",null));
  var original=doc("这是测试小记正文，用于验证自动配图采用保存时指定的不出现人物设置。".repeat(5),"标题",1);
  when(knowledge.getDoc("n")).thenReturn(original);
  var request=new CreateNoteRequest("标题",List.of(),original.content(),List.of(),false,true,false,null,null,null,selection);
  tx.executeWithoutResult(t->managed.saved(original,"m","标题",request));
  var cycle=org.mockito.ArgumentCaptor.forClass(String.class);
  verify(identities).rememberNoteSelection(eq("m"),eq("n"),cycle.capture(),eq(selection));
  tx.executeWithoutResult(t->managed.advance("n"));
  var imageRequest=org.mockito.ArgumentCaptor.forClass(ArticleImageRequest.class);
  verify(image).startNoteWorkflow(eq("m"),imageRequest.capture());
  assertThat(imageRequest.getValue().identitySelection()).isEqualTo(selection);
  verify(identities).noteSelection("m","n",cycle.getValue());
 }
 @Test void twentyNotesSubmitImagesAndPolishWithoutMemberSlotsEvenWithLegacySerialPreference(){
  values.put(NoteAiSettingsService.DEFAULTS,"{\"executionMode\":\"serial\",\"maxConcurrent\":1}");
  when(image.startNoteWorkflow(anyString(),any())).thenAnswer(c->new ArticleImageJobDto(java.util.UUID.randomUUID().toString(),"QUEUED",null,null));
  var notes=new LinkedHashMap<String,DocDto>();
  when(knowledge.getDoc(anyString())).thenAnswer(c->notes.get(c.getArgument(0)));
  for(int i=0;i<20;i++){
   String id="parallel-note-"+i;
   db.update("INSERT INTO doc(id,author_id,kb_id) VALUES(?, 'm', 'kb-notes')",id);
   var note=new DocDto(id,"合成标题","m",null,null,false,List.of(),List.of(),new RichDocContentDto(1,null,"并行验收合成正文".repeat(20)),List.of(),"kb-notes",null,1);
   notes.put(id,note);tx.executeWithoutResult(t->managed.saved(note,"m","",null));
   tx.executeWithoutResult(t->managed.advance(id));
  }
  verify(image,times(20)).startNoteWorkflow(eq("m"),any());
  verify(text,times(20)).submit(eq("m"),any(),eq("NOTE_BODY"),any(),any(),any(),any());
  assertThat(db.queryForObject("SELECT COUNT(*) FROM note_ai_stage_attempt WHERE stage='image' AND state='RUNNING'",Integer.class)).isEqualTo(20);
 }
 @Test void legacyReviewModeAlsoAppliesCompletedOutputDirectly(){
  var companion=companion("REVIEW");
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":false,\"polish\":true}");
  var original=doc("原始事实","手选标题",1);when(knowledge.getDoc("n")).thenReturn(original);
  tx.executeWithoutResult(t->managed.saved(original,"m","手选标题",null));
  tx.executeWithoutResult(t->managed.advance("n"));
  db.update("UPDATE note_ai_stage_attempt SET result_mode='REVIEW' WHERE stage='polish'");
  when(knowledge.updateDerivedNote(eq("n"),any())).thenReturn(doc("整理后事实","手选标题",2));
  when(text.get("m","job")).thenReturn(new TextPolishJobService.Result("job","SUCCEEDED","完成","整理后事实",null,null));
  tx.executeWithoutResult(t->managed.advance("n"));
  verify(companion).capture(anyMap(),eq("整理后事实"));
  assertThat(managed.status("n","m").stages().get("polish").reasonCode()).isEqualTo("APPLIED");
  verify(knowledge).updateDerivedNote(eq("n"),argThat(p->p.content().markdown().equals("整理后事实")&&p.expectedRev()==1));
 }
 @Test void resourceLossFailsWithRetryInsteadOfCreatingASuggestion(){
  var companion=companion("AUTO");
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":false,\"polish\":true}");
  var original=doc("原始事实","手选标题",1);when(knowledge.getDoc("n")).thenReturn(original);
  when(companion.polishedContent(eq(original),anyString())).thenThrow(new ConflictException("资源引用缺失，请重试"));
  tx.executeWithoutResult(t->managed.saved(original,"m","手选标题",null));
  tx.executeWithoutResult(t->managed.advance("n"));
  when(text.get("m","job")).thenReturn(new TextPolishJobService.Result("job","SUCCEEDED","完成","整理后事实",null,null));
  tx.executeWithoutResult(t->managed.advance("n"));
  verify(companion).capture(anyMap(),eq("整理后事实"));
  assertThat(managed.status("n","m").stages().get("polish").reasonCode()).isEqualTo("EXECUTION_FAILED");
  verify(knowledge,never()).updateDerivedNote(any(),any());
 }
 @Test void retainedCurrentResultAppliesWithoutCallingTheModelAgain(){
  var originals=mock(NoteOriginalService.class);
  org.springframework.test.util.ReflectionTestUtils.setField(managed,"originals",originals);
  companion("AUTO");values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":false,\"polish\":true}");
  var original=doc("原始事实","手选标题",1);when(knowledge.getDoc("n")).thenReturn(original);
  tx.executeWithoutResult(t->managed.saved(original,"m","手选标题",null));
  tx.executeWithoutResult(t->managed.advance("n"));
  db.update("UPDATE note_ai_stage_attempt SET state='DONE',reason_code='REVIEW_REQUIRED' WHERE stage='polish'");
  clearInvocations(originals);
  when(text.get("m","job")).thenReturn(new TextPolishJobService.Result("job","SUCCEEDED","完成","整理后事实",null,null));
  when(knowledge.updateDerivedNote(eq("n"),any())).thenReturn(doc("整理后事实","手选标题",2));
  tx.executeWithoutResult(t->managed.advance("n"));
  assertThat(managed.status("n","m").stages().get("polish").reasonCode()).isEqualTo("APPLIED");
  verify(text,times(1)).submit(any(),any(),any(),any(),any(),any(),any());
  verify(originals).freezeAttempt(anyString());
  verify(knowledge,times(1)).updateDerivedNote(eq("n"),any());
 }
 @Test void retainedResultNeverOverwritesNewlySavedBody(){
  companion("AUTO");values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":false,\"polish\":true}");
  var original=doc("原始事实","手选标题",1);when(knowledge.getDoc("n")).thenReturn(original);
  tx.executeWithoutResult(t->managed.saved(original,"m","手选标题",null));tx.executeWithoutResult(t->managed.advance("n"));
  db.update("UPDATE note_ai_stage_attempt SET state='DONE',reason_code='READY' WHERE stage='polish'");
  when(knowledge.getDoc("n")).thenReturn(doc("后来保存的新事实","手选标题",2));
  when(text.get("m","job")).thenReturn(new TextPolishJobService.Result("job","SUCCEEDED","完成","旧润色事实",null,null));
  tx.executeWithoutResult(t->managed.advance("n"));
  assertThat(managed.status("n","m").polish()).isEqualTo("FAILED");
  verify(text,times(1)).submit(any(),any(),any(),any(),any(),any(),any());
  verify(knowledge,never()).updateDerivedNote(any(),any());
 }
 @Test void importedBookSendsOnlyThoughtsToPolishAndReassemblesExactSource(){
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":false,\"polish\":true}");
  String prefix="![书摘原图](/api/images/original/raw)\n\n## 书摘\n\n> 这是\\*书里原文\\*\n> \n> 第二段\n\n来源：微信读书实际给出的来源\n\n## 我的感想\n\n";
  String thoughts="这是我读完之后的感想与生活经历。";
  var current=new java.util.concurrent.atomic.AtomicReference<>(doc(prefix+thoughts,"手选标题",1));
  when(knowledge.getDoc("n")).thenAnswer(c->current.get());
  when(knowledge.updateDerivedNote(eq("n"),any())).thenAnswer(c->{PatchDocRequest patch=c.getArgument(1);assertThat(patch.expectedRev()).isEqualTo(1);current.set(doc(patch.content().markdown(),current.get().title(),2));return current.get();});
  tx.executeWithoutResult(t->managed.saved(current.get(),"m","手选标题",null));
  tx.executeWithoutResult(t->managed.advance("n"));
  verify(text).submit(eq("m"),any(),eq("NOTE_BODY"),eq(thoughts),any(),any(),any());
  when(text.get("m","job")).thenReturn(new TextPolishJobService.Result("job","SUCCEEDED","完成","整理后的个人感想",null,null));
  tx.executeWithoutResult(t->managed.advance("n"));
  assertThat(current.get().content().markdown()).isEqualTo(prefix+"整理后的个人感想");
  assertThat(managed.status("n","m").polish()).isEqualTo("DONE");
 }
 @Test void quoteWithoutPersonalThoughtsDoesNotRequestPolish(){
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":false,\"polish\":true}");
  var book=doc("## 书摘\n\n> 很长的书摘也不属于个人感想。\n\n## 我的感想\n\n","手选标题",1);
  when(knowledge.getDoc("n")).thenReturn(book);
  tx.executeWithoutResult(t->managed.saved(book,"m","手选标题",null));
  tx.executeWithoutResult(t->managed.advance("n"));
  assertThat(managed.status("n","m").polish()).isEqualTo("SKIPPED");
  verify(text,never()).submit(any(),any(),eq("NOTE_BODY"),any(),any(),any(),any());
 }
 @Test void tagsContinueOnServerMergeManualChoicesAndRejectUnknownAndDeletedNames(){
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":false,\"polish\":false}");
  when(noteTags.list(org.mockito.ArgumentMatchers.anyString())).thenReturn(List.of("提示词","已删除"));
  when(noteTags.lockExisting(org.mockito.ArgumentMatchers.anyString())).thenReturn(List.of("提示词","手选"));
  var initial=doc("常用提示词整理与复用","首行",1);
  var current=new DocDto("n","新标题","m",null,null,false,List.of(),List.of(),initial.content(),List.of(),"kb-notes",null,2,List.of("手选"));
  when(knowledge.getDoc("n")).thenReturn(current);
  when(text.submit(eq("m"),any(),eq("NOTE_TAGS"),eq(initial.content().markdown()),any(),isNull(),isNull(),eq(List.of("提示词","已删除")))).thenReturn(new TextPolishJobService.Result("tag-job","QUEUED","等待",null,null,null));
  tx.executeWithoutResult(t->managed.saved(initial,"m","",null));
  assertThat(managed.status("n","m").tags()).isEqualTo("PENDING");
  tx.executeWithoutResult(t->managed.advance("n"));
  when(text.get("m","tag-job")).thenReturn(new TextPolishJobService.Result("tag-job","SUCCEEDED","完成","提示词\n新标签\n已删除\n提示词",null,null));
  when(knowledge.updateDerivedNote(eq("n"),any())).thenAnswer(c->{PatchDocRequest patch=c.getArgument(1);assertThat(patch.expectedRev()).isEqualTo(2);assertThat(patch.title()).isNull();assertThat(patch.content()).isNull();assertThat(patch.tags()).containsExactly("手选","提示词");return current;});
  tx.executeWithoutResult(t->managed.advance("n"));
  assertThat(managed.status("n","m").tags()).isEqualTo("DONE");
  verify(noteTags,never()).create(any());
 }
 @Test void noTagsOrNoMatchingTagSkipsWithoutCreatingOrChangingContent(){
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":false,\"polish\":false}");
  var initial=doc("常用提示词","标题",1);when(knowledge.getDoc("n")).thenReturn(initial);
  tx.executeWithoutResult(t->managed.saved(initial,"m","",null));
  assertThat(managed.status("n","m").tags()).isEqualTo("SKIPPED");
  when(noteTags.list(org.mockito.ArgumentMatchers.anyString())).thenReturn(List.of("工作"));
  when(noteTags.lockExisting(org.mockito.ArgumentMatchers.anyString())).thenReturn(List.of("工作"));
  when(text.submit(any(),any(),eq("NOTE_TAGS"),any(),any(),any(),any(),anyList())).thenReturn(new TextPolishJobService.Result("tag-job","QUEUED","等待",null,null,null));
  tx.executeWithoutResult(t->managed.manual("m","n","tags",1,"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
  tx.executeWithoutResult(t->managed.advance("n"));
  when(text.get("m","tag-job")).thenReturn(new TextPolishJobService.Result("tag-job","SUCCEEDED","完成","",null,null));
  tx.executeWithoutResult(t->managed.advance("n"));
  assertThat(managed.status("n","m").stages().get("tags").reasonCode()).isEqualTo("NO_MATCHING_TAGS");
  verify(knowledge,never()).updateDerivedNote(any(),any());
 }
 @Test void missingPreferenceDefaultsAndExplicitFalseStayDifferentFromCorruptPreference(){
  values.remove(NoteAiSettingsService.DEFAULTS);
  assertThat(settings.get("m").settings().title()).isTrue();assertThat(settings.get("m").configured()).isFalse();
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":false}");assertThat(settings.get("m").settings().title()).isFalse();assertThat(settings.get("m").settings().polish()).isTrue();
  values.put(NoteAiSettingsService.DEFAULTS,"bad-json");assertThatThrownBy(()->settings.get("m")).isInstanceOf(BadRequestException.class);
 }
 @Test void thinkingIsAutomaticIndependentIdempotentAndNeverWritesBodyOrCover() throws Exception {
  db.execute("CREATE TABLE IF NOT EXISTS text_polish_job(id VARCHAR(32))");
  db.execute("ALTER TABLE text_polish_job ADD COLUMN IF NOT EXISTS ai_run_id VARCHAR(32)");
  values.put(NoteAiSettingsService.DEFAULTS,"{\"title\":false,\"image\":false,\"polish\":false,\"thinking\":true}");
  var current=doc(NoteThinkingImageServiceTest.SOURCE,"手动标题",1);when(knowledge.getDoc("n")).thenReturn(current);
  var companion=companion("AUTO");
  db.execute("CREATE TABLE note_ai_artifact(id CHAR(32),doc_id VARCHAR(32),member_id VARCHAR(32),stage VARCHAR(16),result_text CLOB,application VARCHAR(16),created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)");
  var thinking=mock(NoteThinkingImageService.class);org.springframework.test.util.ReflectionTestUtils.setField(managed,"thinkingImages",thinking);
  var plan=new ObjectMapper().readTree(NoteThinkingImageServiceTest.PLAN);
  var result=new NoteThinkingImageService.Result("/api/images/thought/raw","真实思考提纲","核心发现",List.of("具体追问"),1,plan,true);
  when(thinking.prepare(eq(NoteThinkingImageServiceTest.PLAN),eq(NoteThinkingImageServiceTest.SOURCE),eq(1))).thenReturn(new NoteThinkingImageService.Result("",result.outline(),result.title(),result.questions(),1,plan,true));
  values.put("note-thinking-prompt-v1","只挖掘方法迁移");values.put("note-thinking-image-prompt-v1","深色关系图");
  when(image.startThinkingWorkflow(eq("m"),any())).thenAnswer(c->new ArticleImageJobDto(c.getArgument(1,ArticleImageRequest.class).requestId(),"QUEUED","等待",null));
  doAnswer(c->{Map<String,Object> a=c.getArgument(0);db.update("INSERT INTO note_ai_artifact(id,doc_id,member_id,stage,result_text,application) VALUES(?,?,'m','thinking',?,'PENDING')",a.get("id"),a.get("doc_id"),c.getArgument(1));return null;}).when(companion).capture(anyMap(),anyString());
  doAnswer(c->{db.update("UPDATE note_ai_artifact SET result_text=? WHERE id=?",settings.write(c.getArgument(1)),c.getArgument(0));return null;}).when(companion).updateThinkingResult(anyString(),any());
  doAnswer(c->{db.update("UPDATE note_ai_artifact SET application='APPLIED' WHERE id=?",c.getArgument(0,String.class));return null;}).when(companion).applied(anyString(),any());
  tx.executeWithoutResult(t->managed.saved(current,"m","手动标题",null));
  tx.executeWithoutResult(t->managed.saved(current,"m","手动标题",null));
  assertThat(db.queryForObject("SELECT COUNT(*) FROM note_ai_stage_attempt WHERE stage='thinking'",Integer.class)).isEqualTo(1);
  tx.executeWithoutResult(t->managed.advance("n"));
  verify(text).submit(eq("m"),anyString(),eq("NOTE_THINKING"),eq(NoteThinkingImageServiceTest.SOURCE),isNull(),eq("只挖掘方法迁移"),isNull());
  values.put("note-thinking-image-prompt-v1","其他设备后来改成了漫画");
  when(text.get("m","job")).thenReturn(new TextPolishJobService.Result("job","SUCCEEDED","完成",NoteThinkingImageServiceTest.PLAN,null,null));
  tx.executeWithoutResult(t->managed.advance("n"));
  String drawing=db.queryForObject("SELECT job_id FROM note_ai_stage_attempt WHERE stage='thinking'",String.class);
  assertThat(managed.status("n","m").thinking()).isEqualTo("RUNNING");
  var request=org.mockito.ArgumentCaptor.forClass(ArticleImageRequest.class);verify(image).startThinkingWorkflow(eq("m"),request.capture());
  assertThat(request.getValue().visualPrompt()).isEqualTo("深色关系图");
  assertThat(request.getValue().articleText()).isEqualTo("真实思考提纲");
  when(image.get("m",drawing)).thenReturn(new ArticleImageJobDto(drawing,"RUNNING","绘制中",null));
  tx.executeWithoutResult(t->managed.advance("n"));
  assertThat(managed.mayStart(drawing)).isTrue();
  when(image.get("m",drawing)).thenReturn(new ArticleImageJobDto(drawing,"SUCCEEDED","完成","/api/images/thought/raw"));
  tx.executeWithoutResult(t->managed.advance("n"));
  assertThat(managed.status("n","m").thinking()).isEqualTo("DONE");
  assertThat(managed.status("n","m").thinkingImage().current()).isTrue();
  assertThat(managed.status("n","m").thinkingImage().sourceRev()).isEqualTo(1);
  verify(knowledge,never()).updateDerivedNote(any(),any());verify(thinking,never()).generate(any(),any(),anyInt(),any());
  verify(image,never()).startNoteWorkflow(any(),any());
  tx.executeWithoutResult(t->managed.manual("m","n","thinking",1,"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"));
  tx.executeWithoutResult(t->managed.advance("n"));
  verify(text).submit(eq("m"),eq("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),eq("NOTE_THINKING"),eq(NoteThinkingImageServiceTest.SOURCE),isNull(),eq("只挖掘方法迁移"),contains("核心发现"));
  tx.executeWithoutResult(t->managed.saved(doc("原文改了","手动标题",2),"m","手动标题",null));
  assertThat(managed.status("n","m").thinkingImage().current()).isFalse();
 }
 @Test void thinkingDisabledWhileQueuedCannotPublishAndManualThinkingRequiresAuthor() {
  values.put(NoteAiSettingsService.DEFAULTS,"{\"title\":false,\"image\":false,\"polish\":false,\"thinking\":true}");
  var current=doc("这是一篇真实小记，记录了具体问题。","标题",1);when(knowledge.getDoc("n")).thenReturn(current);
  companion("AUTO");var thinking=mock(NoteThinkingImageService.class);org.springframework.test.util.ReflectionTestUtils.setField(managed,"thinkingImages",thinking);
  tx.executeWithoutResult(t->managed.saved(current,"m","标题",null));tx.executeWithoutResult(t->managed.advance("n"));
  values.put(NoteAiSettingsService.DEFAULTS,"{\"title\":false,\"image\":false,\"polish\":false,\"thinking\":false}");
  when(text.get("m","job")).thenReturn(new TextPolishJobService.Result("job","SUCCEEDED","完成",NoteThinkingImageServiceTest.PLAN,null,null));
  tx.executeWithoutResult(t->managed.advance("n"));verifyNoInteractions(thinking);verify(knowledge,never()).updateDerivedNote(any(),any());
  db.update("INSERT INTO member VALUES('other')");
  assertThatThrownBy(()->tx.executeWithoutResult(t->managed.manual("other","n","thinking",1,"ffffffffffffffffffffffffffffffff"))).isInstanceOf(NotFoundException.class);
 }
 @Test void thinkingRenderFailureKeepsValidatedCopyableOutlineAndNeverWritesBody() {
  values.put(NoteAiSettingsService.DEFAULTS,"{\"title\":false,\"image\":false,\"polish\":false,\"thinking\":true}");
  var current=doc(NoteThinkingImageServiceTest.SOURCE,"标题",1);when(knowledge.getDoc("n")).thenReturn(current);
  var companion=companion("AUTO");var thinking=mock(NoteThinkingImageService.class);org.springframework.test.util.ReflectionTestUtils.setField(managed,"thinkingImages",thinking);
  var result=new NoteThinkingImageService.Result("","经过校验的可复制提纲","一个发现",List.of("具体问题"),1,null,true);
  when(thinking.prepare(anyString(),anyString(),eq(1))).thenReturn(result);
  when(image.startThinkingWorkflow(any(),any())).thenThrow(new BadRequestException("绘图失败，提纲保留"));
  tx.executeWithoutResult(t->managed.saved(current,"m","标题",null));tx.executeWithoutResult(t->managed.advance("n"));
  when(text.get("m","job")).thenReturn(new TextPolishJobService.Result("job","SUCCEEDED","完成",NoteThinkingImageServiceTest.PLAN,null,null));
  tx.executeWithoutResult(t->managed.advance("n"));
  verify(companion).capture(anyMap(),contains("经过校验的可复制提纲"));verify(companion,never()).updateThinkingResult(any(),any());
  assertThat(db.queryForObject("SELECT state FROM note_ai_stage_attempt WHERE stage='thinking'",String.class)).isEqualTo("FAILED");
  verify(knowledge,never()).updateDerivedNote(any(),any());
 }
 @Test void allEightCombinationsAreAppliedWithoutShortBodyGate(){
  for(int mask=0;mask<8;mask++){
   values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":"+((mask&1)!=0)+",\"image\":"+((mask&2)!=0)+",\"polish\":"+((mask&4)!=0)+"}");
   var doc=doc("真实短内容"+mask,"首行",mask+1);tx.executeWithoutResult(s->managed.saved(doc,"m","",null));
   var status=managed.status("n","m");assertThat(status.title()).isEqualTo((mask&1)!=0?"PENDING":"SKIPPED");assertThat(status.polish()).isEqualTo((mask&4)!=0?"PENDING":"SKIPPED");assertThat(status.image()).isEqualTo("SKIPPED");
  }
 }
 @Test void duplicateSaveAndMetadataDoNotRestartButOldNoteBodyStarts(){
  var first=doc("日常记录","手动标题",1);tx.executeWithoutResult(s->managed.saved(first,"m","手动标题",null));
  String cycle=db.queryForObject("SELECT cycle_id FROM note_ai_save_signal",String.class);
  tx.executeWithoutResult(s->managed.saved(doc("日常记录","手动标题",2),"m","手动标题",null));
  assertThat(db.queryForObject("SELECT cycle_id FROM note_ai_save_signal",String.class)).isEqualTo(cycle);
  assertThat(managed.status("n","m").stages().get("title").reasonCode()).isEqualTo("MANUAL_TITLE");
  tx.executeWithoutResult(s->managed.saved(doc("新的日常记录","手动标题",3),"m","手动标题",null));
  assertThat(db.queryForObject("SELECT cycle_id FROM note_ai_save_signal",String.class)).isNotEqualTo(cycle);
 }
 @Test void clearingManualTitleWithNewBodyRestoresAutomaticTitle(){
  tx.executeWithoutResult(t->managed.saved(doc("旧正文","手填标题",1),"m","手填标题",null));
  tx.executeWithoutResult(t->managed.saved(doc("新的正文","新的正文",2),"m","",null));
  assertThat(db.queryForObject("SELECT title_origin FROM note_ai_save_signal",String.class)).isEqualTo("AUTO");
  assertThat(managed.status("n","m").title()).isEqualTo("PENDING");
 }
 @Test void clearingOnlyTitleIsNotManualAndDoesNotSilentlyStartAi(){
  var current=doc("原正文","首行临时标题",2);when(knowledge.getDoc("n")).thenReturn(current);
  tx.executeWithoutResult(t->managed.saved(doc("原正文","手填标题",1),"m","手填标题",null));
  String cycle=db.queryForObject("SELECT cycle_id FROM note_ai_save_signal",String.class);
  tx.executeWithoutResult(t->managed.saved(current,"m","",null));
  assertThat(db.queryForObject("SELECT title_origin FROM note_ai_save_signal",String.class)).isEqualTo("AUTO");
  assertThat(db.queryForObject("SELECT cycle_id FROM note_ai_save_signal",String.class)).isEqualTo(cycle);
  assertThat(managed.status("n","m").stages().get("title").reasonCode()).isEqualTo("TITLE_CLEARED");
  verify(text,never()).submit(any(),any(),any(),any(),any(),any(),any());
 }
 @Test void retryingAnUnauthorizedSaveKeepsItsKnownAutomaticTitleOrigin(){
  var current=doc("机器带入的正文","系统截取标题",1);when(knowledge.getDoc("n")).thenReturn(current);
  tx.executeWithoutResult(t->NoteAiManagedService.withoutAuto("m",()->{managed.saved(current,"m","",null);return null;}));
  tx.executeWithoutResult(t->managed.retry("m","n"));
  assertThat(managed.status("n","m").title()).isEqualTo("PENDING");
 }
 @Test void preferenceFailureStillPersistsBodySignalAndNoDefaultTasks(){
  values.put(NoteAiSettingsService.DEFAULTS,"invalid");tx.executeWithoutResult(s->managed.saved(doc("内容已保存","标题",1),"m",null,null));
  assertThat(db.queryForObject("SELECT COUNT(*) FROM note_ai_save_signal",Integer.class)).isEqualTo(1);
  assertThat(db.queryForObject("SELECT COUNT(*) FROM note_ai_stage_attempt",Integer.class)).isZero();
  assertThat(managed.status("n","m").message()).contains("设置暂不可确认");
 }
 @Test void legacyProjectionCannotBeConsumedByAnOlderScheduler(){
  tx.executeWithoutResult(t->managed.saved(doc("真实记录".repeat(30),"首行",1),"m","",null));
  assertThat(managed.status("n","m").title()).isEqualTo("PENDING");
  assertThat(db.queryForObject("SELECT COUNT(*) FROM note_ai_workflow WHERE title_status IN ('PENDING','RUNNING') OR image_status IN ('PENDING','RUNNING') OR polish_status IN ('PENDING','RUNNING')",Integer.class)).isZero();
 }
 @Test void advancingOneNoteCannotExpireAnotherCurrentNoteForTheSameMember(){
  db.update("INSERT INTO doc(id,author_id,kb_id) VALUES('other','m','kb-notes')");
  var first=doc("第一篇记录","手动标题",1);
  var second=new DocDto("other","手动标题","m",null,null,false,List.of(),List.of(),new RichDocContentDto(1,null,"第二篇记录"),List.of(),"kb-notes",null,1);
  when(knowledge.getDoc("n")).thenReturn(first);when(knowledge.getDoc("other")).thenReturn(second);
  var selection=new CreateNoteRequest("手动标题",List.of(),first.content(),null,false,false,true);
  tx.executeWithoutResult(t->{managed.saved(first,"m","手动标题",selection);managed.saved(second,"m","手动标题",selection);managed.advance("other");});
  when(text.get(any(),any())).thenReturn(new TextPolishJobService.Result("job","SUCCEEDED","完成","第二篇润色",null,null));
  tx.executeWithoutResult(t->managed.advance("n"));
  assertThat(managed.status("other","m").polish()).isEqualTo("RUNNING");
 }
 @Test void closingAndReopeningIncrementsFenceAndCannotReviveOldAttempt(){
  tx.executeWithoutResult(s->managed.saved(doc("短内容","标题",1),"m","",null));
  tx.executeWithoutResult(s->settings.saveLegacy("m",NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false}"));
  assertThat(settings.get("m").settings().titleEpoch()).isEqualTo(1);
  tx.executeWithoutResult(s->settings.saveLegacy("m",NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":true}"));
  when(knowledge.getDoc("n")).thenReturn(doc("短内容","标题",1));tx.executeWithoutResult(s->managed.advance("n"));
  assertThat(managed.status("n","m").title()).isEqualTo("SKIPPED");
  assertThat(managed.status("n","m").stages().get("title").reasonCode()).isEqualTo("DISABLED");
 }
 @Test void longBodyHasActionAndMachineCreationDoesNotStartAi(){
  tx.executeWithoutResult(s->managed.saved(doc("字".repeat(12001),"标题",1),"m","",null));
  assertThat(managed.status("n","m").stages().get("polish").action()).isEqualTo("SELECT_TEXT");
  tx.executeWithoutResult(s->NoteAiManagedService.withoutAuto("m",()->{managed.saved(doc("机器写入的新记录","标题",2),"m",null,null);return null;}));
  assertThat(managed.status("n","m").polish()).isEqualTo("SKIPPED");
 }

 @Test void stageCompletionOrdersPreserveOtherResultsAndManualTitleFence(){
  for(var order:List.of(List.of("title","image","polish"),List.of("title","polish","image"),List.of("image","title","polish"),List.of("image","polish","title"),List.of("polish","title","image"),List.of("polish","image","title"))){
   db.update("DELETE FROM note_ai_stage_attempt");db.update("DELETE FROM note_ai_save_signal");db.update("DELETE FROM note_ai_workflow");
   var current=new java.util.concurrent.atomic.AtomicReference<>(doc("记录".repeat(60),"首行",1));
   when(knowledge.getDoc("n")).thenAnswer(c->current.get());
   when(knowledge.updateDerivedNote(eq("n"),any())).thenAnswer(c->{PatchDocRequest r=c.getArgument(1);var old=current.get();assertThat(r.expectedRev()).isEqualTo(old.rev());var next=doc(r.content()==null?old.content().markdown():r.content().markdown(),r.title()==null?old.title():r.title(),old.rev()+1);current.set(next);return next;});
   when(text.submit(any(),any(),any(),any(),any(),any(),any())).thenAnswer(c->new TextPolishJobService.Result(c.getArgument(2),"QUEUED","等待",null,null,null));
   when(image.startNoteWorkflow(any(),any())).thenReturn(new ArticleImageJobDto("IMAGE","QUEUED","等待",null));
   Set<String> done=new HashSet<>();
   doAnswer(c->{String job=c.getArgument(1);return new TextPolishJobService.Result(job,done.contains(job)?"SUCCEEDED":"QUEUED","等待",job.equals("NOTE_TITLE")?"系统标题":"整理后的内容",null,null);}).when(text).get(any(),any());
   when(image.get(any(),eq("IMAGE"))).thenAnswer(c->new ArticleImageJobDto("IMAGE",done.contains("IMAGE")?"SUCCEEDED":"QUEUED","等待",done.contains("IMAGE")?"/api/images/trusted/raw":null));
   tx.executeWithoutResult(t->managed.saved(current.get(),"m","",null));tx.executeWithoutResult(t->managed.advance("n"));
   for(String stage:order){done.add(stage.equals("title")?"NOTE_TITLE":stage.equals("image")?"IMAGE":"NOTE_BODY");tx.executeWithoutResult(t->managed.advance("n"));}
   assertThat(current.get().title()).isEqualTo("系统标题");assertThat(current.get().content().markdown()).contains("/api/images/trusted/raw","整理后的内容");
   assertThat(managed.status("n","m").title()).isEqualTo("DONE");assertThat(managed.status("n","m").polish()).isEqualTo("DONE");
  }
 }
 @Test void stableManualRequestIsIdempotentAndRejectsDifferentOperation(){
  when(knowledge.getDoc("n")).thenReturn(doc("真实内容","手动标题",1));
  String request="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  tx.executeWithoutResult(t->managed.manual("m","n","title",1,request));
  when(knowledge.getDoc("n")).thenReturn(doc("真实内容","新的标题",2));
  tx.executeWithoutResult(t->managed.manual("m","n","title",1,request));
  assertThat(db.queryForObject("SELECT COUNT(*) FROM note_ai_stage_attempt WHERE id=?",Integer.class,request)).isEqualTo(1);
  assertThatThrownBy(()->tx.executeWithoutResult(t->managed.manual("m","n","polish",2,request))).isInstanceOf(ConflictException.class);
 }
 @Test void chatToNoteLongTextTriggersImageWhileProtectingTitleAndPolishAndRespectingCompatAndSettings(){
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":true,\"image\":true,\"polish\":true}");
  String longChat="关于这次聊天记录转小记自动生成总览图的方案讨论，我们确认统一在服务端校验成员开关与有效纯文本字数门槛，同时保护聊天原话不被自动润色改写，确保全端一致、旧客户端兼容且支持幂等防重。";
  var source=new CreateNoteRequest.SourceConversation("room-1",List.of(101L,102L));
  var chatDoc=new DocDto("n","讨论记录","m",null,null,false,List.of(),List.of(),new RichDocContentDto(1,null,"[101] 娃哥\n\n"+longChat),
      List.of(),"kb-notes",null,1,List.of(),true,false,"document",null,true);
  var newClientReq=new CreateNoteRequest("讨论记录",List.of(),chatDoc.content(),List.of(),false,null,false,null,null,null,null,true,source);
  tx.executeWithoutResult(t->managed.saved(chatDoc,"m","讨论记录",newClientReq));
  var status=managed.status("n","m");
  assertThat(status.image()).isEqualTo("PENDING");
  assertThat(status.polish()).isEqualTo("SKIPPED");
  assertThat(status.stages().get("polish").reasonCode()).isEqualTo("NOTE_DISABLED");
  assertThat(status.title()).isEqualTo("SKIPPED");
  assertThat(status.stages().get("title").reasonCode()).isEqualTo("DISABLED");
  // 同篇相同正文重复触发幂等，不重复创建 image attempt
  tx.executeWithoutResult(t->managed.saved(chatDoc,"m","讨论记录",newClientReq));
  assertThat(db.queryForObject("SELECT COUNT(*) FROM note_ai_stage_attempt WHERE doc_id='n' AND stage='image'",Integer.class)).isEqualTo(1);

  // 兼容未升级旧客户端：带 sourceConversation 且传 autoImage=false 时，成员开关开启仍触发 image=PENDING
  db.update("DELETE FROM note_ai_stage_attempt");db.update("DELETE FROM note_ai_save_signal");db.update("DELETE FROM note_ai_workflow");
  var legacyChatReq=new CreateNoteRequest("讨论记录",List.of(),chatDoc.content(),List.of(),false,false,false,null,null,null,null,true,source);
  tx.executeWithoutResult(t->managed.saved(chatDoc,"m","讨论记录",legacyChatReq));
  assertThat(managed.status("n","m").image()).isEqualTo("PENDING");
  assertThat(managed.status("n","m").stages().get("polish").reasonCode()).isEqualTo("NOTE_DISABLED");
  assertThat(managed.status("n","m").stages().get("title").reasonCode()).isEqualTo("DISABLED");

  // 严格边界：不带 sourceConversation 且显式传 autoImage=false（如资料引用/快捷窗/MCP）仍跳过 image
  db.update("DELETE FROM note_ai_stage_attempt");db.update("DELETE FROM note_ai_save_signal");db.update("DELETE FROM note_ai_workflow");
  var nonChatDisabledReq=new CreateNoteRequest("普通小记",List.of(),chatDoc.content(),List.of(),false,false,false,null,null,null,null,true,null);
  tx.executeWithoutResult(t->managed.saved(chatDoc,"m","普通小记",nonChatDisabledReq));
  assertThat(managed.status("n","m").image()).isEqualTo("SKIPPED");
  assertThat(managed.status("n","m").stages().get("image").reasonCode()).isEqualTo("DISABLED");

  // 尊重成员全局自动配图开关：成员关闭 image 时，即便带 sourceConversation 且正文足够长也必须跳过
  db.update("DELETE FROM note_ai_stage_attempt");db.update("DELETE FROM note_ai_save_signal");db.update("DELETE FROM note_ai_workflow");
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":true,\"image\":false,\"polish\":true}");
  tx.executeWithoutResult(t->managed.saved(chatDoc,"m","讨论记录",newClientReq));
  assertThat(managed.status("n","m").image()).isEqualTo("SKIPPED");
  assertThat(managed.status("n","m").stages().get("image").reasonCode()).isEqualTo("DISABLED");
 }
 @Test void imageThresholdUsesPlainTextExcludingMediaUrlsAndChatHeadersWhileKeepingLinkLabels(){
  values.put(NoteAiSettingsService.DEFAULTS,"{\"thinking\":false,\"title\":false,\"image\":true,\"polish\":false}");
  var source=new CreateNoteRequest.SourceConversation("room-1",List.of(101L,102L,103L));
  // 1. 短文字 + 多张聊天截图 URL（原始字符 > 120，但纯文本不足 80）-> SHORT_IMAGE_INPUT
  String shortWithImages="看一下这两张截图\n\n![image.png](/api/images/11111111111111111111111111111111/raw)\n\n![shot\\[1\\].png](/api/images/22222222222222222222222222222222/raw)";
  var req1=new CreateNoteRequest("看一下这两张截图",List.of(),new RichDocContentDto(1,null,shortWithImages),List.of(),false,null,false,null,null,null,null,true,source);
  tx.executeWithoutResult(t->managed.saved(doc(shortWithImages,"看一下这两张截图",1),"m","看一下这两张截图",req1));
  assertThat(managed.status("n","m").image()).isEqualTo("SKIPPED");
  assertThat(managed.status("n","m").stages().get("image").reasonCode()).isEqualTo("SHORT_IMAGE_INPUT");

  // 2. 多选纯图片消息（带 [seq] 作者前缀）-> 剥离图片与聊天元信息后无有效文字 -> NOT_APPLICABLE
  db.update("DELETE FROM note_ai_stage_attempt");db.update("DELETE FROM note_ai_save_signal");db.update("DELETE FROM note_ai_workflow");
  String multiPureImages="[101] 娃哥\n\n![shot-1.png](/api/images/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/raw)\n\n[102] 娃弟\n\n![image.png](/api/images/bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/raw)";
  var req2=new CreateNoteRequest("测试 · 图片小记（2 张）",List.of(),new RichDocContentDto(1,null,multiPureImages),List.of(),false,null,false,null,null,null,null,true,source);
  tx.executeWithoutResult(t->managed.saved(doc(multiPureImages,"测试 · 图片小记（2 张）",1),"m","测试 · 图片小记（2 张）",req2));
  assertThat(managed.status("n","m").image()).isEqualTo("SKIPPED");
  assertThat(managed.status("n","m").stages().get("image").reasonCode()).isEqualTo("NOT_APPLICABLE");

  // 3. 多选短消息 + 附件链接（含 [seq] 作者 · 与时间行）-> 剥离后仍不足 80 字 -> SHORT_IMAGE_INPUT
  db.update("DELETE FROM note_ai_stage_attempt");db.update("DELETE FROM note_ai_save_signal");db.update("DELETE FROM note_ai_workflow");
  String multiShortAttachment="[101] 娃哥 · 收到\n\n[102] 娃弟 · 好的\n\n娃哥 · 2026-12-20T18:00:00\n\n[103] 娃哥\n\n附上文档\n\n[附件 · 架构设计说明书V2.pdf](/api/conversations/room-1/files/103)";
  var req3=new CreateNoteRequest("测试 · 讨论记录",List.of(),new RichDocContentDto(1,null,multiShortAttachment),List.of(),false,null,false,null,null,null,null,true,source);
  tx.executeWithoutResult(t->managed.saved(doc(multiShortAttachment,"测试 · 讨论记录",1),"m","测试 · 讨论记录",req3));
  assertThat(managed.status("n","m").image()).isEqualTo("SKIPPED");
  assertThat(managed.status("n","m").stages().get("image").reasonCode()).isEqualTo("SHORT_IMAGE_INPUT");

  // 4. 非聊天普通小记：普通 Markdown 链接保留可见文字、不计入超长 URL
  db.update("DELETE FROM note_ai_stage_attempt");db.update("DELETE FROM note_ai_save_signal");db.update("DELETE FROM note_ai_workflow");
  String shortWithLongUrl="参考这份资料 [短链接](https://example.com/very/long/path/that/exceeds/eighty/characters/12345678901234567890)";
  tx.executeWithoutResult(t->managed.saved(doc(shortWithLongUrl,"资料",1),"m","资料",null));
  assertThat(managed.status("n","m").image()).isEqualTo("SKIPPED");
  assertThat(managed.status("n","m").stages().get("image").reasonCode()).isEqualTo("SHORT_IMAGE_INPUT");

  db.update("DELETE FROM note_ai_stage_attempt");db.update("DELETE FROM note_ai_save_signal");db.update("DELETE FROM note_ai_workflow");
  String longWithVisibleLink="一".repeat(70)+"[这是十二个字的可见链接标题](https://example.com/a)";
  tx.executeWithoutResult(t->managed.saved(doc(longWithVisibleLink,"长文带链接",1),"m","长文带链接",null));
  assertThat(managed.status("n","m").image()).isEqualTo("PENDING");
 }
}
