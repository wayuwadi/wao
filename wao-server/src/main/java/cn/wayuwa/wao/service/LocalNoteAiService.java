package cn.wayuwa.wao.service;

import cn.wayuwa.wao.common.BadRequestException;
import cn.wayuwa.wao.domain.AiAssistantRunEntity;
import cn.wayuwa.wao.mapper.AiAssistantRunMapper;
import cn.wayuwa.wao.mapper.NoteAiWorkflowMapper;
import jakarta.annotation.PreDestroy;
import java.nio.channels.FileChannel;
import java.nio.channels.FileLock;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.time.Duration;
import java.util.Arrays;
import java.util.List;
import java.util.UUID;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.SynchronousQueue;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** 小记、算卦和业务助手共用的本机执行出口，不依赖 Runner。默认关闭，按主机显式启用。 */
@Service
public class LocalNoteAiService {
    @org.springframework.beans.factory.annotation.Autowired(required=false)
    private NoteAssetPrivacyService noteAssets;
    @Autowired(required = false)
    private ObjectProvider<TianrenVisualService> tianrenVisuals;
    @Autowired(required = false)
    private ObjectProvider<DigitalMemberService> digitalMembers;
    @org.springframework.beans.factory.annotation.Autowired(required=false)
    private org.springframework.beans.factory.ObjectProvider<NoteAiManagedService> managedNotes;
    @Autowired(required=false)
    private ObjectProvider<NoteAiCompanionService> companion;
    @Autowired(required=false)
    private ObjectProvider<NoteVisualRecapService> visualRecaps;
    @Autowired(required=false)
    private ObjectProvider<TaskNlService> taskNl;
    @Autowired(required=false)
    private ObjectProvider<ChatAskAiService> chatAskAi;
    public static final String CHAT_ASK_PURPOSE = "CHAT_ASK_AI";
    private static final Logger log = LoggerFactory.getLogger(LocalNoteAiService.class);
    private final AiAssistantRunMapper runs;
    private final ImageService images;
    private final NoteAiWorkflowMapper workflows;
    private final ObjectProvider<NoteAiWorkflowService> workflowService;
    private final Environment environment;
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "wao-local-note-ai"); t.setDaemon(true); return t;
    });
    // 调度只负责短事务推进；每个独立任务拥有自己的 CLI 进程与工作目录。
    private final AtomicInteger executionSequence = new AtomicInteger();
    private final ExecutorService executions;
    private final Set<String> dispatched = ConcurrentHashMap.newKeySet();
    private volatile boolean ready;
    private String unavailable = "本机 AI 执行器尚未启用，请在服务主机启用 Orca 模型池或本机执行服务";
    private Path directory;
    private String capability;
    private FileChannel lockChannel;
    private FileLock lock;

    @Autowired(required = false)
    private OrcaModelPoolService orcaModelPool;

    @Autowired
    private LocalCodexConversationCompletion conversationCompletion;

    @Autowired
    private ReferenceImageService referenceImages;

    @Autowired(required = false)
    private NoteAiSettingsService noteSettings;

    @Autowired(required = false)
    private LocalCodexModelService localModels;

    @Autowired
    private ObjectProvider<NoteDiscoveryService> discoveries;

    public LocalNoteAiService(AiAssistantRunMapper runs, ImageService images, NoteAiWorkflowMapper workflows,
            ObjectProvider<NoteAiWorkflowService> workflowService, Environment environment) {
        this.runs = runs; this.images = images; this.workflows = workflows;
        this.workflowService = workflowService; this.environment = environment;
        int concurrency = environment.getProperty("wao.ai.local-notes.max-concurrency", Integer.class, 2);
        if (concurrency < 1 || concurrency > 16)
            throw new IllegalArgumentException("本机 AI 并发数必须为 1–16");
        executions = new ThreadPoolExecutor(0, concurrency, 60, TimeUnit.SECONDS,
                new SynchronousQueue<>(), r -> {
                    Thread t = new Thread(r, "wao-local-note-ai-job-" + executionSequence.incrementAndGet());
                    t.setDaemon(true); return t;
                });
    }

    /** 只在管理员显式配置本机执行时替代小记的 API 路径。 */
    public boolean enabled() { return environment.getProperty("wao.ai.local-notes.enabled", Boolean.class, false); }

    /** 真实进程目录锁已建立后才报告可用，不以配置布尔值冒充启动成功。 */
    public boolean ready() { return ready; }

    /** 启动后抢占本机目录锁，回收本机中断任务；不碰其他主机、API 或旧 Runner 队列。 */
    @EventListener(ApplicationReadyEvent.class)
    public void start() {
        if (!enabled()) return;
        try {
            directory = Path.of(environment.getProperty("wao.ai.local-notes.directory",
                    Path.of(System.getProperty("user.home"), ".wao", "local-notes").toString())).toAbsolutePath().normalize();
            Files.createDirectories(directory);
            directory = directory.toRealPath();
            lockChannel = FileChannel.open(directory.resolve("executor.lock"), StandardOpenOption.CREATE, StandardOpenOption.WRITE);
            lock = lockChannel.tryLock();
            if (lock == null) throw new IllegalStateException("目录已被占用");
            capability = instanceCapability(directory);
            runs.recoverLocalNoteRuns(capability);
            ready = true;
            worker.scheduleWithFixedDelay(this::tick, 1, 2, TimeUnit.SECONDS);
        } catch (Exception exception) {
            unavailable = "本机小记 AI 启动失败，请检查执行目录、重复服务和数据库连接后重启";
            log.warn("本机小记 AI 未启动：{}", exception.getClass().getSimpleName());
        }
    }

    static String instanceCapability(Path directory) throws Exception {
        Path identity = directory.resolve("instance-id");
        if (!Files.exists(identity)) Files.writeString(identity, UUID.randomUUID().toString(), StandardOpenOption.CREATE_NEW);
        String id = UUID.fromString(Files.readString(identity).trim()).toString().replace("-", "");
        return "local-notes-" + id.substring(0, 20);
    }

    /** 未准备好的本机服务立即给出恢复提示，不回退到额外付费 API。 */
    public void requireAvailable() { if (!ready) throw new BadRequestException(unavailable); }

    /** 返回本主机稳定队列标识；不对浏览器开放节点注册或领取能力。 */
    public String capabilityId() { requireAvailable(); return capability; }

    /** 使用已有持久队列保存小记输入，模型调用由本机 worker 完成。 */
    public String enqueue(String memberId, String prompt, String purpose, String model) {
        requireCapacity();
        String selected = resolveSelection(model, null).model();
        return enqueueRun(memberId, prompt, purpose, selected, reasoningEffort(memberId, selected));
    }

    /** 其他私有功能使用自己的模型与深度快照，不继承小记偏好。 */
    public String enqueueWithEffort(String memberId, String prompt, String purpose, String model, String effort) {
        requireCapacity();
        LocalCodexModelService.ResolvedSelection resolved = resolveSelection(model, effort == null ? "medium" : effort);
        return enqueueRun(memberId, prompt, purpose, resolved.model(), resolved.reasoningEffort());
    }

    /** 是否通过 Orca 多厂商模型池执行问答（支持 auto / orca / codex 一键回滚）。 */
    public boolean useOrcaForAsk() {
        return orcaModelPool != null && orcaModelPool.shouldUseOrca();
    }

    /** 暴露 Orca 模型池服务引用供上层查询执行元信息（未启用时可为 null）。 */
    public OrcaModelPoolService orcaModelPool() {
        return orcaModelPool;
    }

    /** 聊天一键「问 AI」专用入队：显式控制联网开关，提交后再唤醒调度线程减少等待。 */
    public String enqueueChatAsk(String memberId, String prompt, String model, String effort, boolean webSearch) {
        requireCapacity();
        String id = "ac" + UUID.randomUUID().toString().replace("-", "").substring(0, 24);
        if (useOrcaForAsk()) {
            String normalizedModel = OrcaModelPoolService.normalizeRequestedModel(model, null);
            String normalizedEffort = effort == null || effort.isBlank() ? "medium" : effort.strip();
            enqueueRun(id, memberId, prompt, CHAT_ASK_PURPOSE, normalizedModel, normalizedEffort, null, webSearch);
            wakeAfterCommit();
            return id;
        }
        LocalCodexModelService.ResolvedSelection resolved = resolveSelection(model, effort == null ? "low" : effort);
        enqueueRun(id, memberId, prompt, CHAT_ASK_PURPOSE, resolved.model(), resolved.reasoningEffort(), null, webSearch);
        wakeAfterCommit();
        return id;
    }

    /** 主动唤醒调度线程（用于高优先级交互问答，避免固定 2 秒轮询延迟）。 */
    public void wake() {
        if (!ready) return;
        try {
            worker.execute(this::tick);
        } catch (RejectedExecutionException ignored) {
            // 停止中忽略唤醒；未领取任务仍保留在持久队列。
        }
    }

    private void wakeAfterCommit() {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    wake();
                }
            });
        } else {
            wake();
        }
    }

    private String enqueueRun(String memberId, String prompt, String purpose, String model, String effort) {
        return enqueueRun("ac" + UUID.randomUUID().toString().replace("-", "").substring(0, 24),
                memberId, prompt, purpose, model, effort, null, false);
    }

    String enqueueDrawingJob(String runId, String memberId, String prompt, String purpose, String referenceId) {
        requireCapacity();
        LocalCodexModelService.ResolvedSelection resolved = resolveSelection(
                LocalCodexModelService.DEFAULT_MODEL, LocalCodexModelService.DEFAULT_EFFORT);
        if (referenceId != null) referenceImages.requireOwned(memberId, List.of(referenceId));
        return enqueueRun(runId, memberId, prompt, purpose, resolved.model(), resolved.reasoningEffort(), referenceId, false);
    }

    private String enqueueRun(String id, String memberId, String prompt, String purpose, String model,
            String effort, String referenceId, boolean webSearch) {
        AiAssistantRunEntity run = new AiAssistantRunEntity();
        run.setId(id);
        run.setMemberId(memberId); run.setAiCapabilityId(capability); run.setUsagePurpose(purpose);
        run.setRequestedModel(model); run.setReasoningEffort(effort);
        run.setPromptText(prompt); run.setWebSearchEnabled(webSearch); run.setStatus("secure_queued");
        run.setReferenceImageIds(referenceId);
        runs.insertReadOnlyQueued(run);
        return run.getId();
    }

    /** 入队时读取成员设置并按目录容错解析模型支持的档位，固定到本次任务。 */
    public String reasoningEffort(String memberId, String model) {
        String effort = noteSettings == null ? "medium" : noteSettings.get(memberId).settings().reasoningEffort();
        if (effort == null || effort.isBlank()) effort = "medium";
        return resolveSelection(model, effort).reasoningEffort();
    }

    private LocalCodexModelService.ResolvedSelection resolveSelection(String model, String effort) {
        String fallbackModel = model == null || model.isBlank() ? LocalCodexModelService.DEFAULT_MODEL : model.strip();
        String fallbackEffort = effort == null || effort.isBlank() ? LocalCodexModelService.DEFAULT_EFFORT : effort.strip();
        if (localModels == null) {
            return new LocalCodexModelService.ResolvedSelection(fallbackModel, fallbackEffort, false, false);
        }
        LocalCodexModelService.ResolvedSelection resolved = localModels.resolveForExecution(model, effort);
        if (resolved != null) {
            return resolved;
        }
        String selected = localModels.validate(model);
        if (selected == null || selected.isBlank()) selected = fallbackModel;
        String depth = effort == null ? fallbackEffort : localModels.validateEffort(selected, fallbackEffort);
        if (depth == null || depth.isBlank()) depth = fallbackEffort;
        return new LocalCodexModelService.ResolvedSelection(selected, depth, false, false);
    }

    /** 兼容既有调用入口，只检查执行器可用性，不人为限制排队数量。 */
    public void requireCapacity() { requireAvailable(); }

    private void tick() {
        if (!ready) return;
        try {
            advanceWorkflows();
            if (discoveries != null) discoveries.getObject().tick();
            runs.expireLocalNoteQueue(capability);
            if (tianrenVisuals != null) tianrenVisuals.getObject().tick(capability);
            for (var run : runs.selectLocalNoteQueued(capability)) {
                if (Thread.currentThread().isInterrupted()) return;
                dispatch(run);
            }
        } catch (Exception exception) {
            // 不输出原始 CLI 输出、提示词、私有正文或数据库连接信息。
            log.warn("本机小记 AI 推进暂时失败：{}", exception.getClass().getSimpleName());
        }
    }

    void dispatch(AiAssistantRunEntity run) {
        if (!ready || !dispatched.add(run.getId())) return;
        try {
            executions.execute(() -> {
                try { process(run); }
                catch (RuntimeException error) {
                    log.warn("本机 AI 任务状态推进失败：{}", error.getClass().getSimpleName());
                }
                finally { dispatched.remove(run.getId()); }
            });
        } catch (RejectedExecutionException stopped) {
            // 满载或停机时不领取、不失败任务；下一轮从持久队列重试。
            dispatched.remove(run.getId());
        }
    }

    private void advanceWorkflows() {
        String scope = environment.getProperty("wao.ai.local-notes.document-ids", "").trim();
        List<String> ids = scope.isEmpty() ? workflows.pendingDocIds(30)
                : Arrays.stream(scope.split(",")).map(String::trim).filter(id -> !id.isEmpty()).toList();
        for (String id : ids) {
            if (Thread.currentThread().isInterrupted()) return;
            try { workflowService.getObject().advance(id); }
            catch (RuntimeException exception) {
                log.warn("本机小记工作流推进失败：{}", exception.getClass().getSimpleName());
                try { workflowService.getObject().failAdvance(id, exception); }
                catch (RuntimeException saveError) {
                    log.warn("本机小记失败状态保存暂不可用：{}", saveError.getClass().getSimpleName());
                }
            }
        }
    }

    boolean process(AiAssistantRunEntity run) {
        String claim = UUID.randomUUID().toString().replace("-", "");
        if (!capability.equals(run.getAiCapabilityId())
                || runs.claimQueued(run.getId(), null, claim, "secure_queued", "provider_running") != 1) return false;
        String orphanImageId = null;
        long started = System.nanoTime();
        LocalNoteCodexProcess.Result result = null;
        String discoveryError = null;
        boolean isChatAsk = CHAT_ASK_PURPOSE.equals(run.getUsagePurpose());
        try {
            if (isChatAsk && !notifyChatAskStarted(run.getId())) {
                runs.completeProviderFailed(run.getId(), claim, "提问已取消或已结束");
                return true;
            }
            if (!isChatAsk && discoveries != null && !discoveries.getObject().beforeExecution(run)) {
                runs.completeProviderFailed(run.getId(), claim, "发现已暂停、材料更新或预算延后");
                return true;
            }
        if(!isChatAsk && managedNotes != null && !managedNotes.getObject().mayStart(run.getId())) {
            runs.completeProviderFailed(run.getId(),claim,"自动阶段已关闭或来源更新；未执行模型，原内容保留");
            return true;
        }
            String model = run.getRequestedModel() == null ? "gpt-6-astra" : run.getRequestedModel();
            long seconds = environment.getProperty("wao.ai.local-notes.timeout-seconds", Long.class, 300L);
            if (seconds < 1 || seconds > 900) throw new IllegalStateException("本机 AI 超时配置必须为 1–900 秒");
            if(!isChatAsk && companion!=null)companion.getObject().validateChatRun(run,null);
            result = execute(run, model, Duration.ofSeconds(seconds));
            if (DigitalMemberService.IMAGE_PURPOSE.equals(run.getUsagePurpose())) {
                if (digitalMembers == null || result.png() == null) throw new IllegalStateException("本机未返回真实候选形象");
                digitalMembers.getObject().completeImage(run, claim, result.png());
                return true;
            }
            if (TianrenVisualService.IMAGE_PURPOSE.equals(run.getUsagePurpose())) {
                if (tianrenVisuals == null || result.png() == null) throw new IllegalStateException("本机未返回真实卦象配图");
                tianrenVisuals.getObject().completeImage(run, claim, result.png());
                return true;
            }
            String response = (isChatAsk || companion==null)?result.text():companion.getObject().validateChatRun(run,result.text());
            if ("NOTE_VISUAL_RECAP".equals(run.getUsagePurpose())) response = NoteVisualRecapService.validateHtml(response);
            String storedImageId = null;
            if (result.png() != null) {
                boolean thinking=noteAssets!=null&&noteAssets.thinkingImageRun(run.getId());
                var stored = images.store(result.png(), "image/png", thinking?"思考图.png":"文章总览图.png", (thinking?"小记思考图 · ":"文章总览图 · ") + run.getId());
                if (noteAssets != null) noteAssets.personalUpload("images", stored.id(), run.getMemberId());
                storedImageId = stored.id(); response = stored.url();
            }
            // 只有明确返回 CAS 失败才清理孤儿；数据库提交结果未知时不能删除可能已被引用的图片。
            int completed = run.getConversationId() == null
                    ? runs.completeProviderSucceeded(run.getId(), claim, response)
                    : conversationCompletion.complete(run, claim, response);
            if (!isChatAsk && completed == 1 && companion != null) companion.getObject().captureRun(run, response);
            if (completed == 1 && visualRecaps != null && "NOTE_VISUAL_RECAP".equals(run.getUsagePurpose()))
                visualRecaps.getObject().capture(run.getMemberId(), run.getId(), response);
            if (completed == 1 && run.getConversationId() == null) {
                if (isChatAsk) notifyChatAskFinished(run.getId());
                else notifyTaskNl(run.getId());
            }
            if (completed == 0) orphanImageId = storedImageId;
        } catch (Exception exception) {
            discoveryError = "CALL_FAILED";
            log.warn("本机小记 AI 执行失败：{}", exception.getClass().getSimpleName());
            String error = exception instanceof IllegalStateException || exception instanceof BadRequestException || exception instanceof cn.wayuwa.wao.common.ConflictException || exception instanceof cn.wayuwa.wao.common.NotFoundException ? exception.getMessage()
                    : "本机 AI 执行中断或结果无效；原文已保留，请稍后重试或在模型选择器中切换其他可用模型";
            runs.completeProviderFailed(run.getId(), claim, error);
            if (run.getConversationId() == null) {
                if (isChatAsk) notifyChatAskFinished(run.getId());
                else notifyTaskNl(run.getId());
            }
            if (exception instanceof InterruptedException) Thread.currentThread().interrupt();
        } finally {
            if (!isChatAsk && discoveries != null) {
                try { discoveries.getObject().executionFinished(run, result,
                        TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started), discoveryError); }
                catch (RuntimeException error) { log.warn("发现调用状态保存失败：{}", error.getClass().getSimpleName()); }
            }
            if (orphanImageId != null) images.delete(orphanImageId);
        }
        return true;
    }

    LocalNoteCodexProcess.Result execute(AiAssistantRunEntity run, String model, Duration timeout) throws Exception {
        long started = System.nanoTime();
        String prompt = run.getPromptText();
        String effort = run.getReasoningEffort();
        String purpose = run.getUsagePurpose();
        if (effort == null && ("POLISH".equals(purpose) || "BACKGROUND".equals(purpose)
                || "ARTICLE_IMAGE".equals(purpose) || NoteDiscoveryService.GENERATE.equals(purpose)
                || NoteDiscoveryService.REVIEW.equals(purpose))) effort = "medium";
        LocalNoteCodexProcess.Result plan = null;
        boolean useIdentity = true;
        if (digitalMembers != null && AiAssistantService.ARTICLE_IMAGE_PURPOSE.equals(purpose)
                && "default".equals(digitalMembers.getObject().articleImageMode(run.getMemberId(),run.getId()))) {
            plan = callCodex(model, effort, ArticleImageSubjectPolicy.planningPrompt(prompt),
                    Duration.ofNanos(Math.min(timeout.toNanos() / 3, Duration.ofSeconds(45).toNanos())), false, List.of(), run);
            useIdentity = ArticleImageSubjectPolicy.needsSelf(plan.text());
            prompt = useIdentity ? ArticleImageSubjectPolicy.selfPrompt(prompt) : ArticleImageSubjectPolicy.noPersonPrompt(prompt);
        }
        List<ReferenceImageService.Content> references = List.of();
        if (useIdentity && digitalMembers != null && (AiAssistantService.ARTICLE_IMAGE_PURPOSE.equals(run.getUsagePurpose())
                || DigitalMemberService.IMAGE_PURPOSE.equals(run.getUsagePurpose())))
            references = digitalMembers.getObject().references(run.getMemberId(), run.getId());
        if (CHAT_ASK_PURPOSE.equals(purpose) && chatAskAi != null) {
            ChatAskAiService askService = chatAskAi.getIfAvailable();
            if (askService != null) references = askService.loadImagesForRun(run.getId());
        }
        if (run.getReferenceImageIds() != null && !run.getReferenceImageIds().isBlank()) {
            var ids = List.of(run.getReferenceImageIds().split(","));
            if (ids.size() > 4 || ids.size() != ids.stream().distinct().count())
                throw new IllegalStateException("参考图片数量无效；请重新选择后重试");
            referenceImages.requireOwned(run.getMemberId(), ids);
            references = ids.stream().map(id -> referenceImages.raw(run.getMemberId(), id)).toList();
        }
        Duration remaining = timeout.minusNanos(System.nanoTime() - started);
        if (remaining.isNegative() || remaining.isZero()) throw new IllegalStateException("本机 AI 执行超时；原文已保留，请稍后重试");
        boolean image = AiAssistantService.ARTICLE_IMAGE_PURPOSE.equals(purpose)
                || TianrenVisualService.IMAGE_PURPOSE.equals(purpose)
                || DigitalMemberService.IMAGE_PURPOSE.equals(purpose);
        boolean webSearch = CHAT_ASK_PURPOSE.equals(purpose) && Boolean.TRUE.equals(run.getWebSearchEnabled());
        boolean preferOrca = useOrcaForAsk()
                && !image
                && (references.isEmpty() || OrcaModelPoolService.PROVIDER_ORCA.equals(orcaModelPool.providerMode()));
        LocalNoteCodexProcess.Result result;
        if (preferOrca) {
            OrcaModelPoolService.ExecutionResult orcaResult = callOrca(run, model, effort, prompt, remaining);
            result = new LocalNoteCodexProcess.Result(orcaResult.text(), null);
        } else {
            result = webSearch
                    ? callCodex(model, effort, prompt, remaining, image, true, references, run)
                    : callCodex(model, effort, prompt, remaining, image, references, run);
            if (orcaModelPool != null && !image) {
                orcaModelPool.recordExecutionMeta(run.getId(),
                        new cn.wayuwa.wao.dto.AskAiModelDtos.AskAiExecutionMetaDto(
                                model, "codex", model, model, false, null, null));
            }
        }
        return plan == null ? result : new LocalNoteCodexProcess.Result(result.text(),result.png(),
                sumTokens(plan.inputTokens(),result.inputTokens()),sumTokens(plan.cachedInputTokens(),result.cachedInputTokens()),
                sumTokens(plan.outputTokens(),result.outputTokens()),result.cliVersion());
    }

    OrcaModelPoolService.ExecutionResult callOrca(
            AiAssistantRunEntity run, String model, String effort, String prompt, Duration timeout) {
        return orcaModelPool.executeWithFailover(
                run.getId(),
                prompt,
                model,
                effort,
                timeout,
                () -> (managedNotes != null && managedNotes.getObject().cancellationRequested(run.getId()))
                        || (CHAT_ASK_PURPOSE.equals(run.getUsagePurpose()) && isChatAskCancelled(run.getId())));
    }

    private static Long sumTokens(Long first,Long second) {
        return first == null || second == null ? null : first + second;
    }

    LocalNoteCodexProcess.Result callCodex(String model,String effort,String prompt,Duration timeout,
            boolean image,List<ReferenceImageService.Content> references,AiAssistantRunEntity run) throws Exception {
        return callCodex(model, effort, prompt, timeout, image, false, references, run);
    }

    LocalNoteCodexProcess.Result callCodex(String model,String effort,String prompt,Duration timeout,
            boolean image,boolean webSearch,List<ReferenceImageService.Content> references,AiAssistantRunEntity run) throws Exception {
        return LocalNoteCodexProcess.execute(environment.getProperty("wao.ai.local-notes.executable", "codex"),
                model, effort, prompt, directory, timeout, image, webSearch, references,
                () -> (managedNotes!=null&&managedNotes.getObject().cancellationRequested(run.getId()))
                        || (CHAT_ASK_PURPOSE.equals(run.getUsagePurpose()) && isChatAskCancelled(run.getId())));
    }

    private boolean notifyChatAskStarted(String runId) {
        if (chatAskAi == null) return false;
        try {
            ChatAskAiService service = chatAskAi.getIfAvailable();
            return service != null && service.onAiRunStarted(runId);
        } catch (RuntimeException error) {
            log.warn("通知聊天 AI 提问启动失败：{}", error.getClass().getSimpleName());
            return false;
        }
    }

    private boolean isChatAskCancelled(String runId) {
        if (chatAskAi == null) return false;
        try {
            ChatAskAiService service = chatAskAi.getIfAvailable();
            return service != null && service.isCancelledForRun(runId);
        } catch (RuntimeException ignored) {
            return false;
        }
    }

    private void notifyChatAskFinished(String runId) {
        if (chatAskAi == null) return;
        try {
            ChatAskAiService service = chatAskAi.getIfAvailable();
            if (service != null) service.onAiRunFinished(runId);
        } catch (RuntimeException error) {
            log.warn("通知聊天 AI 提问结果失败：{}", error.getClass().getSimpleName());
        }
    }

    private void notifyTaskNl(String runId) {
        if (taskNl == null) return;
        try {
            TaskNlService service = taskNl.getIfAvailable();
            if (service != null) service.onAiRunFinished(runId);
        } catch (RuntimeException error) {
            log.warn("通知任务自然语言异步结果失败：{}", error.getClass().getSimpleName());
        }
    }

    /** 仅停止本实例创建的进程和 worker，保留未领取的持久队列。 */
    @PreDestroy
    public void stop() throws Exception {
        ready = false; worker.shutdownNow(); executions.shutdownNow();
        boolean dispatcherStopped = worker.awaitTermination(10, TimeUnit.SECONDS);
        boolean executionsStopped = executions.awaitTermination(30, TimeUnit.SECONDS);
        // 仍在收尾时保留目录锁，禁止另一个实例重领尚在运行的任务。
        if (!dispatcherStopped || !executionsStopped)
            throw new IllegalStateException("本机 AI 进程尚未停止，执行目录锁继续保留");
        if (lock != null && lock.isValid()) lock.release();
        if (lockChannel != null) lockChannel.close();
    }
}
