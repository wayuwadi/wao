package cn.wayuwa.wao.service;

import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;

import cn.wayuwa.wao.common.NotFoundException;
import cn.wayuwa.wao.domain.AutomationJobEntity;
import cn.wayuwa.wao.domain.AutomationRunEntity;
import cn.wayuwa.wao.dto.AutomationJobDto;
import cn.wayuwa.wao.dto.AutomationRunDto;
import cn.wayuwa.wao.dto.CreateJobRequest;
import cn.wayuwa.wao.dto.MemberDto;
import cn.wayuwa.wao.dto.PatchJobRequest;
import cn.wayuwa.wao.mapper.AutomationJobMapper;
import cn.wayuwa.wao.mapper.AutomationRunMapper;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.stereotype.Service;

/**
 * 自动化域服务：任务的增删改查、手动触发、暂停 / 恢复 / 重新授权。
 *
 * <p>steps 只用于说明真实执行器会做什么，不能当成可执行逻辑。任务必须通过 {@code handler} 关联已经登记的
 * {@link JobHandler}；缺失或未知的执行器会留下明确失败记录，不能生成模拟成功结果。
 */
@Service
public class AutomationService {

    private static final Logger log = LoggerFactory.getLogger(AutomationService.class);
    static final int CHUNK_SIZE = 500;
    private static final TypeReference<List<String>> STEPS_TYPE = new TypeReference<>() { };
    private static final ZoneId ZONE = ZoneId.of("Asia/Shanghai");
    private static final DateTimeFormatter STORED_TIME_LABEL = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm");
    private static final DateTimeFormatter CLOCK_LABEL = DateTimeFormatter.ofPattern("HH:mm");

    private final AutomationJobMapper jobMapper;
    private final AutomationRunMapper runMapper;
    private final ObjectMapper json;
    /** 已登记的真实执行器，按 {@link JobHandler#name()} 索引。 */
    private final Map<String, JobHandler> handlers;
    private final MemberService members;

    private record ExecutionResult(String message, int durationMs, String aiRunId) { }

    public AutomationService(AutomationJobMapper jobMapper, AutomationRunMapper runMapper, ObjectMapper json,
            List<JobHandler> handlers, MemberService members) {
        this.jobMapper = jobMapper;
        this.runMapper = runMapper;
        this.json = json;
        this.handlers = handlers.stream().collect(Collectors.toMap(JobHandler::name, h -> h));
        this.members = members;
    }

    /** 列出全部自动化任务（含近期运行记录，最近一次在前）。 */
    public List<AutomationJobDto> listJobs() {
        List<AutomationJobEntity> jobs = jobMapper.selectList(
                new LambdaQueryWrapper<AutomationJobEntity>()
                        .select(AutomationJobEntity::getId, AutomationJobEntity::getName,
                                AutomationJobEntity::getIcon, AutomationJobEntity::getScheduleLabel,
                                AutomationJobEntity::getStatus, AutomationJobEntity::getLastRunLabel,
                                AutomationJobEntity::getDescription, AutomationJobEntity::getSource,
                                AutomationJobEntity::getTarget, AutomationJobEntity::getStepsJson,
                                AutomationJobEntity::getCronExpr, AutomationJobEntity::getNextFireAt,
                                AutomationJobEntity::getHandler)
                        .orderByAsc(AutomationJobEntity::getOrd));
        if (jobs == null || jobs.isEmpty()) {
            return List.of();
        }
        List<AutomationJobEntity> visibleJobs = jobs.stream()
                .filter(j -> !archive(j.getId()))
                .toList();
        if (visibleJobs.isEmpty()) {
            return List.of();
        }
        List<String> visibleJobIds = visibleJobs.stream()
                .map(AutomationJobEntity::getId)
                .filter(id -> id != null && !id.isBlank())
                .distinct()
                .toList();
        List<AutomationRunEntity> runs = loadRunsByJobIds(visibleJobIds);
        Map<String, List<AutomationRunEntity>> runsByJob = runs.stream()
                .collect(Collectors.groupingBy(AutomationRunEntity::getJobId));
        Map<String, String> memberNames = memberNames(runs);
        return visibleJobs.stream()
                .map(j -> toDto(j, runsByJob.getOrDefault(j.getId(), List.of()), memberNames))
                .toList();
    }

    private List<AutomationRunEntity> loadRunsByJobIds(List<String> jobIds) {
        if (jobIds == null || jobIds.isEmpty()) {
            return List.of();
        }
        List<AutomationRunEntity> runs = new ArrayList<>();
        for (int from = 0; from < jobIds.size(); from += CHUNK_SIZE) {
            List<String> chunk = jobIds.subList(from, Math.min(from + CHUNK_SIZE, jobIds.size()));
            List<AutomationRunEntity> batch = runMapper.selectList(
                    new LambdaQueryWrapper<AutomationRunEntity>()
                            .select(AutomationRunEntity::getId, AutomationRunEntity::getJobId,
                                    AutomationRunEntity::getRunTimeLabel, AutomationRunEntity::getRunAt,
                                    AutomationRunEntity::getResult, AutomationRunEntity::getAiRunId,
                                    AutomationRunEntity::getExecutorId, AutomationRunEntity::getDurationMs)
                            .in(AutomationRunEntity::getJobId, chunk)
                            .orderByAsc(AutomationRunEntity::getOrd));
            if (batch != null && !batch.isEmpty()) {
                runs.addAll(batch);
            }
        }
        return runs;
    }

    private static boolean archive(String value) {
        return ConversationDailyArchiveService.JOB_ID.equals(value) || "feishu-daily-archive".equals(value);
    }

    private static boolean retiredHandler(AutomationJobEntity job) {
        return archive(job.getId()) || archive(job.getHandler())
                || "feishu-chat-sync".equals(job.getHandler()) || "shared-chat-nightly-sync".equals(job.getHandler()) || "http-performance-ai-run".equals(job.getHandler()) || "weknora-content-sync".equals(job.getHandler());
    }

    private static void requireOrdinaryJob(AutomationJobEntity job) {
        if (archive(job.getId()))
            throw new cn.wayuwa.wao.common.BadRequestException("每日归档请通过私聊备份设置管理，运行凭证不能删除");
    }

    private static void requireActiveHandler(AutomationJobEntity job) {
        if (retiredHandler(job)) throw new cn.wayuwa.wao.common.BadRequestException("该自动化执行器已下线");
    }

    /** 按 id 获取任务详情。 */
    public AutomationJobDto getJob(String id) {
        AutomationJobEntity e = requireJob(id);
        requireOrdinaryJob(e);
        List<AutomationRunEntity> runs = runMapper.selectList(new LambdaQueryWrapper<AutomationRunEntity>()
                .select(AutomationRunEntity::getId, AutomationRunEntity::getRunTimeLabel,
                        AutomationRunEntity::getRunAt, AutomationRunEntity::getResult,
                        AutomationRunEntity::getAiRunId, AutomationRunEntity::getExecutorId,
                        AutomationRunEntity::getDurationMs)
                .eq(AutomationRunEntity::getJobId, id).orderByAsc(AutomationRunEntity::getOrd));
        return toDto(e, runs, memberNames(runs));
    }

    /** 新建自动化任务。 */
    public AutomationJobDto createJob(CreateJobRequest req) {
        if (archive(req.handler()))
            throw new cn.wayuwa.wao.common.BadRequestException("每日归档请通过私聊备份设置管理");
        validateCron(req.cronExpr());
        AutomationJobEntity e = new AutomationJobEntity();
        e.setId("j" + System.currentTimeMillis());
        e.setName(req.name().trim());
        e.setIcon(blankOr(req.icon(), "ri-flashlight-line"));
        e.setScheduleLabel(blankOr(req.schedule(), req.cronExpr() != null ? req.cronExpr() : "仅手动触发"));
        e.setCronExpr(req.cronExpr());
        e.setStatus("正常");
        e.setLastRunLabel("尚未运行");
        e.setDescription(req.desc());
        e.setSource(req.source());
        e.setTarget(req.target());
        e.setStepsJson(write(req.steps() == null ? List.of() : req.steps()));
        e.setNextFireAt(computeNextFire(req.cronExpr()));
        e.setHandler(req.handler());
        e.setOrd(nextOrd(jobMapper.selectCount(null)));
        jobMapper.insert(e);
        return toDto(e, List.of(), Map.of());
    }

    /** 局部更新自动化任务。 */
    public AutomationJobDto updateJob(String id, PatchJobRequest req) {
        AutomationJobEntity e = requireJob(id);
        requireOrdinaryJob(e);
        if (archive(req.handler()))
            throw new cn.wayuwa.wao.common.BadRequestException("每日归档请通过私聊备份设置管理");
        if (req.name() != null && !req.name().isBlank()) {
            e.setName(req.name().trim());
        }
        if (req.icon() != null && !req.icon().isBlank()) {
            e.setIcon(req.icon());
        }
        if (req.schedule() != null && !req.schedule().isBlank()) {
            e.setScheduleLabel(req.schedule());
        }
        if (req.desc() != null) {
            e.setDescription(req.desc());
        }
        if (req.source() != null) {
            e.setSource(req.source());
        }
        if (req.target() != null) {
            e.setTarget(req.target());
        }
        if (req.steps() != null) {
            e.setStepsJson(write(req.steps()));
        }
        if (req.cronExpr() != null) {
            validateCron(req.cronExpr());
            String cron = req.cronExpr().isBlank() ? null : req.cronExpr();
            e.setCronExpr(cron);
            e.setNextFireAt(computeNextFire(cron));
        }
        if (req.handler() != null) e.setHandler(req.handler().isBlank() ? null : req.handler());
        jobMapper.updateById(e);
        return getJob(id);
    }

    /** 删除自动化任务，级联删除其运行记录。 */
    public void deleteJob(String id) {
        requireOrdinaryJob(requireJob(id));
        runMapper.delete(new LambdaQueryWrapper<AutomationRunEntity>().eq(AutomationRunEntity::getJobId, id));
        jobMapper.deleteById(id);
    }

    /**
     * 手动触发一次运行；「待修复」状态的任务会运行失败并提示需要先重新授权。
     *
     * <p>登记了真实执行器（{@code handler}）的任务会真的去跑一遍，运行记录写的是执行器返回的结果；
     * 没有可用执行器时失败关闭，不伪造成功。
     */
    public AutomationJobDto runJob(String id, String executorId) {
        AutomationJobEntity e = requireJob(id);
        requireActiveHandler(e);
        if ("待修复".equals(e.getStatus())) {
            recordRun(e, "失败 · 需要先重新授权", executorId, 0, null);
        } else {
            ExecutionResult execution = execute(e, null);
            recordRun(e, execution.message(), executorId, execution.durationMs(), execution.aiRunId());
        }
        jobMapper.updateById(e);
        return getJob(id);
    }

    /** 暂停任务：停止按计划自动执行，可仍手动触发。 */
    public AutomationJobDto pauseJob(String id) {
        AutomationJobEntity e = requireJob(id);
        requireOrdinaryJob(e);
        e.setStatus("已暂停");
        jobMapper.updateById(e);
        return getJob(id);
    }

    /** 恢复已暂停的任务。 */
    public AutomationJobDto resumeJob(String id) {
        AutomationJobEntity e = requireJob(id);
        requireActiveHandler(e);
        e.setStatus("正常");
        if (e.getCronExpr() != null) {
            e.setNextFireAt(computeNextFire(e.getCronExpr()));
        }
        jobMapper.updateById(e);
        return getJob(id);
    }

    /** 重新授权：把「待修复」任务恢复为「正常」。 */
    public AutomationJobDto reauthJob(String id) {
        AutomationJobEntity e = requireJob(id);
        requireActiveHandler(e);
        e.setStatus("正常");
        if (e.getCronExpr() != null) {
            e.setNextFireAt(computeNextFire(e.getCronExpr()));
        }
        jobMapper.updateById(e);
        return getJob(id);
    }

    /** 供 {@link JobSchedulerService} 调用：按 Cron 到期自动执行一次，并推进下一次触发时间。 */
    public void executeScheduled(AutomationJobEntity e) {
        if (retiredHandler(e)) return;
        LocalDateTime scheduledFireAt = e.getNextFireAt();
        LocalDateTime nextFireAt = computeNextFireAfter(e.getCronExpr(), scheduledFireAt);
        int claimed = jobMapper.update(null, new LambdaUpdateWrapper<AutomationJobEntity>()
                .eq(AutomationJobEntity::getId, e.getId())
                .eq(AutomationJobEntity::getNextFireAt, e.getNextFireAt())
                .set(AutomationJobEntity::getNextFireAt, nextFireAt));
        if (claimed == 0) {
            return;
        }
        e.setNextFireAt(nextFireAt);
        ExecutionResult execution = execute(e, scheduledFireAt);
        recordRun(e, execution.message(), null, execution.durationMs(), execution.aiRunId());
        jobMapper.updateById(e);
    }

    /**
     * 跑一次任务本体：只有真实执行器存在时才调用；缺失或未知执行器时失败关闭。
     *
     * <p>执行器抛异常不往上传 —— 一次失败只该变成一条「失败 · 原因」的运行记录，
     * 不该让手动触发接口 500，也不该中断调度器对其它任务的轮询。
     *
     * @param e               任务
     * @param scheduledFireAt 本次计划触发时间；手动触发时为空
     * @return 真实执行结果与实测耗时
     */
    private ExecutionResult execute(AutomationJobEntity e, LocalDateTime scheduledFireAt) {
        JobHandler handler = e.getHandler() == null ? null : handlers.get(e.getHandler());
        if (handler == null) {
            return new ExecutionResult("失败 · 未配置真实执行器", 0, null);
        }
        long startedAt = System.nanoTime();
        try {
            JobExecutionResult result = handler.executeWithMetadata(e, scheduledFireAt);
            return new ExecutionResult(result.message(), elapsedMillis(startedAt), result.aiRunId());
        } catch (RuntimeException ex) {
            log.warn("自动化任务 {} 执行失败：{}", e.getId(), ex.getMessage());
            return new ExecutionResult("失败 · " + shortReason(ex), elapsedMillis(startedAt), null);
        }
    }

    /** 把单次执行的单调时钟耗时安全压到数据库 INT 范围。 */
    private static int elapsedMillis(long startedAt) {
        long elapsed = TimeUnit.NANOSECONDS.toMillis(Math.max(0, System.nanoTime() - startedAt));
        return (int) Math.min(Integer.MAX_VALUE, elapsed);
    }

    /** 运行记录那一列只有 64 字符，失败原因取前一段就够定位。 */
    private static String shortReason(RuntimeException ex) {
        String message = ex.getMessage() == null ? ex.getClass().getSimpleName() : ex.getMessage();
        return message.length() <= 48 ? message : message.substring(0, 48) + "…";
    }

    /** 查询已到期且需要自动执行的任务（cronExpr 非空、未暂停、到期）。供调度器轮询使用。 */
    public List<AutomationJobEntity> dueJobs(LocalDateTime now) {
        return jobMapper.selectList(new LambdaQueryWrapper<AutomationJobEntity>()
                .select(AutomationJobEntity::getId, AutomationJobEntity::getName,
                        AutomationJobEntity::getDescription, AutomationJobEntity::getCronExpr,
                        AutomationJobEntity::getNextFireAt, AutomationJobEntity::getHandler)
                .isNotNull(AutomationJobEntity::getCronExpr)
                .ne(AutomationJobEntity::getStatus, "已暂停")
                .le(AutomationJobEntity::getNextFireAt, now));
    }

    private void recordRun(AutomationJobEntity e, String result, String executorId, int durationMs, String aiRunId) {
        LocalDateTime runAt = LocalDateTime.now(ZONE);
        AutomationRunEntity run = new AutomationRunEntity();
        run.setId("r" + System.currentTimeMillis());
        run.setJobId(e.getId());
        run.setRunTimeLabel(runAt.format(STORED_TIME_LABEL));
        run.setRunAt(runAt);
        run.setResult(result);
        run.setAiRunId(aiRunId);
        run.setExecutorId(executorId);
        run.setDurationMs(durationMs);
        run.setOrd(0);
        runMapper.insert(run);
        // 让新记录排在最前（最近一次在前），其余顺延。
        runMapper.selectList(new LambdaQueryWrapper<AutomationRunEntity>()
                        .select(AutomationRunEntity::getId, AutomationRunEntity::getOrd)
                        .eq(AutomationRunEntity::getJobId, e.getId()).ne(AutomationRunEntity::getId, run.getId())
                        .orderByAsc(AutomationRunEntity::getOrd))
                .forEach(r -> {
                    r.setOrd((r.getOrd() == null ? 0 : r.getOrd()) + 1);
                    runMapper.updateById(r);
                });
        e.setLastRunLabel(run.getRunTimeLabel() + " · " + result);
    }

    private AutomationJobEntity requireJob(String id) {
        AutomationJobEntity e = jobMapper.selectById(id);
        if (e == null) {
            throw new NotFoundException("自动化任务不存在：" + id);
        }
        return e;
    }

    private LocalDateTime computeNextFire(String cronExpr) {
        return computeNextFireAfter(cronExpr, LocalDateTime.now(ZONE));
    }

    /** 从给定计划点推进而不是从实际执行时刻推进，服务恢复后才能逐日补齐漏跑日期。 */
    private LocalDateTime computeNextFireAfter(String cronExpr, LocalDateTime after) {
        if (cronExpr == null || cronExpr.isBlank()) {
            return null;
        }
        return CronExpression.parse(cronExpr).next(after == null ? LocalDateTime.now(ZONE) : after);
    }

    private void validateCron(String cronExpr) {
        if (cronExpr != null && !cronExpr.isBlank()) {
            CronExpression.parse(cronExpr);
        }
    }

    private AutomationJobDto toDto(AutomationJobEntity e, List<AutomationRunEntity> runs,
            Map<String, String> memberNames) {
        List<AutomationRunDto> runPairs = runs.stream()
                .map(r -> new AutomationRunDto(r.getId(), displayTime(r), executorName(r.getExecutorId(), memberNames),
                        r.getResult(), r.getRunAt(), r.getDurationMs(), r.getAiRunId()))
                .toList();
        String last = runs.isEmpty() ? e.getLastRunLabel()
                : displayTime(runs.get(0)) + " · " + runs.get(0).getResult();
        return new AutomationJobDto(e.getId(), e.getName(), e.getIcon(), e.getScheduleLabel(), e.getStatus(),
                last, e.getDescription(), e.getSource(), e.getTarget(), readSteps(e.getStepsJson()),
                runPairs, e.getCronExpr(), e.getNextFireAt(), e.getHandler());
    }

    /** 用真实时间戳按当前上海日期生成相对文案；无法恢复时间戳的旧记录保留原文案。 */
    private String displayTime(AutomationRunEntity run) {
        LocalDateTime value = run.getRunAt();
        if (value == null) return run.getRunTimeLabel();
        LocalDateTime now = LocalDateTime.now(ZONE);
        String clock = value.format(CLOCK_LABEL);
        if (value.toLocalDate().equals(now.toLocalDate())) return "今天 " + clock;
        if (value.toLocalDate().equals(now.toLocalDate().minusDays(1))) return "昨天 " + clock;
        if (value.getYear() == now.getYear()) {
            return value.getMonthValue() + "月" + value.getDayOfMonth() + "日 " + clock;
        }
        return value.getYear() + "年" + value.getMonthValue() + "月" + value.getDayOfMonth() + "日 " + clock;
    }

    private Map<String, String> memberNames(List<AutomationRunEntity> runs) {
        boolean hasMemberExecutor = runs.stream()
                .anyMatch(run -> run.getExecutorId() != null && !run.getExecutorId().isBlank());
        if (!hasMemberExecutor) return Map.of();
        return members.list().stream().collect(Collectors.toUnmodifiableMap(
                MemberDto::id, MemberDto::name, (left, right) -> left));
    }

    private String executorName(String executorId, Map<String, String> memberNames) {
        if (executorId == null || executorId.isBlank()) return "定时任务";
        return memberNames.getOrDefault(executorId, executorId);
    }

    private List<String> readSteps(String value) {
        if (value == null || value.isBlank()) {
            return new ArrayList<>();
        }
        try {
            return json.readValue(value, STEPS_TYPE);
        } catch (JsonProcessingException ex) {
            return new ArrayList<>();
        }
    }

    private String write(Object value) {
        try {
            return json.writeValueAsString(value);
        } catch (JsonProcessingException ex) {
            return "[]";
        }
    }

    private static String blankOr(String value, String fallback) {
        return value == null || value.isBlank() ? fallback : value.trim();
    }

    private static int nextOrd(Long existingCount) {
        return (existingCount == null ? 0 : existingCount.intValue()) + 1;
    }
}
