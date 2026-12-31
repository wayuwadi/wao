package cn.wayuwa.wao;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;
import java.util.stream.Stream;

import org.junit.jupiter.api.Test;

/**
 * Flyway migration 文件的静态约束。
 *
 * <p>存在的理由：两个分支各自新建了 {@code V18__*.sql}，文件名不同所以 git 静默合并，
 * 但 Flyway 启动时会因为「同一个版本号有多个 migration」直接失败 —— 应用起不来、
 * 健康检查不过、整次部署回滚。这个测试把那次事故变成本地就能发现的编译期约束。
 */
class FlywayMigrationsTest {

    /**
     * 读源码目录而不是 {@code target/classes}：Maven 不会清掉已删除的资源副本，
     * 改过文件名却没 clean 时，编译输出里会同时留着新旧两份，把这个测试变成假警报。
     */
    private List<Path> migrations() throws IOException {
        Path dir = Path.of("src/main/resources/db/migration");
        if (!Files.isDirectory(dir)) {
            dir = Path.of("wao-server/src/main/resources/db/migration");
        }
        try (Stream<Path> files = Files.list(dir)) {
            return files.filter(path -> path.getFileName().toString().endsWith(".sql")).sorted().toList();
        }
    }

    @Test
    void applicationYamlRetainsFlywayValidationAndSupportsParallelAdditions() throws Exception {
        var options = new org.yaml.snakeyaml.LoaderOptions(); options.setAllowDuplicateKeys(false);
        var yaml = new org.yaml.snakeyaml.Yaml(new org.yaml.snakeyaml.constructor.SafeConstructor(options));
        Map<?, ?> root = yaml.load(Files.readString(Path.of("src/main/resources/application.yml")));
        Map<?, ?> spring = (Map<?, ?>) root.get("spring");
        Map<?, ?> flyway = (Map<?, ?>) spring.get("flyway");
        assertThat(flyway.get("out-of-order")).isEqualTo(true);
        assertThat(flyway.get("locations")).isEqualTo("classpath:db/migration");
        assertThat(flyway.containsKey("validate-on-migrate")).isFalse();
    }

    @Test
    void everyMigrationHasItsOwnVersionNumber() throws Exception {
        Map<String, List<String>> byVersion = migrations().stream()
                .map(path -> path.getFileName().toString())
                .collect(Collectors.groupingBy(name -> name.substring(1, name.indexOf("__"))));

        List<String> duplicated = byVersion.entrySet().stream()
                .filter(entry -> entry.getValue().size() > 1)
                .map(entry -> "V" + entry.getKey() + " → " + entry.getValue())
                .toList();

        assertThat(duplicated)
                .as("同一版本号有多个 migration，Flyway 会直接启动失败，必须重新编号")
                .isEmpty();
    }

    @Test
    void sharedChatMigrationKeepsIdempotencyAndIndependentDeliveryState() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V96__shared_chat.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE shared_chat_message")
                .contains("UNIQUE KEY uk_shared_chat_member_token (member_id, client_token)")
                .contains("feishu_status  VARCHAR(16)   NOT NULL")
                .contains("CONSTRAINT fk_shared_chat_member")
                .contains("CONSTRAINT fk_shared_chat_image");
    }

    @Test
    void sharedChatBridgeMigrationKeepsExternalIdempotencyReadAndReactionFacts() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V98__shared_chat_feishu_bridge.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("uk_shared_chat_feishu_message (feishu_message_id)")
                .contains("MODIFY COLUMN content MEDIUMTEXT NOT NULL")
                .contains("CREATE TABLE shared_chat_message_read")
                .contains("uk_shared_chat_read (message_id, reader_key, source)")
                .contains("CREATE TABLE shared_chat_reaction")
                .contains("uk_shared_chat_reaction (message_id, reactor_key, emoji_type)")
                .contains("FOREIGN KEY (reply_to_id)");
    }

    @Test
    void migrationsFollowTheVersionedNamingConvention() throws Exception {
        assertThat(migrations().stream().map(path -> path.getFileName().toString()))
                .allMatch(name -> name.matches("V\\d+__[A-Za-z0-9_]+\\.sql"), "V<数字>__<名字>.sql");
    }

    @Test
    void retiredFeishuTextPolishBotKeepsHistoryAndDisablesOnlyTheOldSwitch() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V153__retire_feishu_text_polish_bot.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("WHERE cfg_key = 'feishu.text-polish.enabled'")
                .doesNotContain("DROP TABLE", "DELETE FROM feishu_text_polish_run");
    }

    @Test
    void knowledgeDocumentArchiveKeepsArchiveSeparateFromTrash() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V138__knowledge_document_archive.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("archived_at DATETIME NULL", "archived_by VARCHAR(32) NULL")
                .contains("idx_doc_kb_archive")
                .doesNotContain("deleted_at = CURRENT_TIMESTAMP");
    }

    @Test
    void chatReviewMigrationKeepsDatabaseEnforcedSingleActiveRunAndLeaseColumns() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V77__chat_review.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("worker_token VARCHAR(64)", "lease_until DATETIME(6)")
                .contains("ALTER TABLE ai_assistant_run", "claim_token VARCHAR(64) NULL")
                .contains("processing_date DATE NULL")
                .contains("active_chat_id VARCHAR(128) GENERATED ALWAYS AS")
                .contains("stage IN ('WAITING', 'SYNCING', 'VERIFYING', 'ANALYZING')")
                .contains("UNIQUE KEY uk_chat_review_active_chat (active_chat_id)")
                .doesNotContain("current_date DATE");
    }

    @Test
    void integratedChatReviewMigrationKeepsRealMessageSnapshotAndArtifactLinks() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V100__shared_chat_review_integration.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("source_kind VARCHAR(24) NOT NULL DEFAULT 'FEISHU_ARCHIVE'")
                .contains("source_message_ids_json JSON NULL")
                .contains("report_url VARCHAR(1024) NULL", "report_doc_id VARCHAR(32) NULL")
                .contains("FOREIGN KEY (report_doc_id)")
                .contains("REFERENCES doc(id) ON DELETE SET NULL");
    }

    @Test
    void webhookRegistryMigrationMovesOnlyEncryptedLegacyValuesAndEnforcesOneDefault() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V78__feishu_webhook_configs.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("webhook_ciphertext VARBINARY(2048)")
                .contains("UNIQUE KEY uk_feishu_webhook_default (default_marker)")
                .contains("url_setting.cfg_value LIKE 'enc:%:%'")
                .contains("FROM_BASE64(SUBSTRING_INDEX(url_setting.cfg_value, ':', -1))")
                .contains("decoded.webhook_nonce IS NOT NULL")
                .contains("OCTET_LENGTH(decoded.webhook_nonce) = 12")
                .contains("decoded.webhook_ciphertext IS NOT NULL")
                .contains("OCTET_LENGTH(decoded.webhook_ciphertext) BETWEEN 16 AND 2048")
                .doesNotContain("open-apis/bot/v2/hook/");
    }

    @Test
    void taskCreatedAtMigrationBackfillsBothServerAndIdempotentClientIds() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V79__task_created_at.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("created_at DATETIME(3) NULL DEFAULT CURRENT_TIMESTAMP(3)")
                .contains("^t[0-9]{13}[0-9a-z]*$")
                .contains("SUBSTRING(id, 2, 13)")
                .contains("SET created_at = NULL");
    }

    @Test
    void workdayRhythmDashboardKeepsHistoricalSnapshotsAndChannelLevelIdempotency() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V84__workday_rhythm_daily_dashboard.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE workday_rhythm_setting")
                .contains("CREATE TABLE workday_rhythm_checklist_item")
                .contains("CREATE TABLE workday_rhythm_checklist_occurrence")
                .contains("UNIQUE KEY uk_rhythm_occurrence_item_date (item_id, occurrence_date)")
                .contains("UNIQUE KEY uk_rhythm_day_document (document_id)")
                .contains("UNIQUE KEY uk_rhythm_delivery_occurrence_channel (occurrence_id, channel)")
                .contains("UNIQUE KEY uk_rhythm_item_member_system (member_id, system_key)");
    }

    @Test
    void workdayRhythmCountdownMigrationKeepsTemplateAndRuntimeState() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V135__workday_rhythm_countdown.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("item_type VARCHAR(16) NOT NULL DEFAULT 'CHECK'")
                .contains("duration_seconds INT NULL")
                .contains("timer_started_at DATETIME(6) NULL")
                .contains("timer_elapsed_seconds INT NOT NULL DEFAULT 0");
    }

    @Test
    void attendanceKeepsRemoteFactsSeparateFromReversibleManualOverrides() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V136__member_attendance.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE attendance_connector")
                .contains("session_ciphertext", "vault_item_id")
                .contains("CREATE TABLE attendance_day")
                .contains("PRIMARY KEY (member_id, attendance_date)")
                .contains("remote_clock_in_at", "manual_clock_in_at", "manual_override")
                .contains("completion_source VARCHAR(16)");
    }

    @Test
    void feishuPersonalQuickCaptureUsesDatabaseLevelEventIdempotency() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V85__feishu_personal_quick_capture.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE feishu_quick_collect_event")
                .contains("event_key       VARCHAR(191) NOT NULL")
                .contains("PRIMARY KEY (event_key)")
                .contains("sender_open_id", "capture_kind", "target_id", "error_message");
    }

    @Test
    void feishuTextPolishMigrationKeepsMessageIdempotencyAndDeliveryStages() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V132__feishu_text_polish_bot.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE feishu_text_polish_run")
                .contains("UNIQUE KEY uk_feishu_text_polish_message (message_id)")
                .contains("prompt_snapshot TEXT", "polished_text   MEDIUMTEXT")
                .contains("status          VARCHAR(24)")
                .doesNotContain("open-apis/bot/v2/hook/");
    }

    @Test
    void systemPeriodicReportKeepsOneSnapshotPerNaturalPeriod() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V88__system_periodic_report.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE system_periodic_report")
                .contains("UNIQUE KEY uk_system_report_period (period_type, period_key)")
                .contains("task_sources_json", "run_sources_json", "ai_run_metered_count", "total_tokens")
                .contains("idx_task_created_at", "idx_task_completed_at", "idx_ai_run_created_at");
    }

    @Test
    void configurableSystemReportBackfillsAggregationSnapshot() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V101__configurable_system_periodic_report.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ADD COLUMN aggregation_options_json JSON NULL")
                .contains("JSON_ARRAY('TASK_CREATED', 'TASK_COMPLETED', 'AI_RUN')")
                .contains("MODIFY COLUMN aggregation_options_json JSON NOT NULL");
    }

    @Test
    void aiRunDeliveryStageBackfillsOnlyVerifiedHistoricalOutcomes() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V109__ai_run_delivery_stage.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ADD COLUMN delivery_stage VARCHAR(32) NOT NULL DEFAULT 'coding'")
                .contains("WHEN status = 'succeeded' THEN 'deployment_succeeded'")
                .contains("WHEN status = 'failed' THEN 'code_failed'")
                .doesNotContain("WHEN status = 'failed' THEN 'deployment_failed'");
    }

    @Test
    void mergedTaskRunMigrationBackfillsHistoryAndKeepsStableOrder() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V91__merged_task_ai_run.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE ai_task_run_task")
                .contains("PRIMARY KEY (run_id, task_id)")
                .contains("UNIQUE KEY uk_ai_task_run_task_order (run_id, ord)")
                .contains("INSERT INTO ai_task_run_task (run_id, task_id, ord)")
                .contains("SELECT id, task_id, 0", "FROM ai_task_run");
    }

    @Test
    void oldestTaskAutoRunMigrationDefaultsToEnabledTwoHourPolicy() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V92__oldest_task_auto_run.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE ai_task_auto_run_state")
                .contains("enabled         BOOLEAN      NOT NULL DEFAULT TRUE")
                .contains("idle_hours      INT          NOT NULL DEFAULT 2")
                .contains("CHECK (idle_hours BETWEEN 1 AND 168)")
                .contains("VALUES ('oldest-task', TRUE, 2)");
    }

    @Test
    void mockAutomationCleanupOnlyTargetsKnownSeedRows() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V107__remove_mock_automation_jobs.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("DELETE FROM automation_run")
                .contains("DELETE FROM automation_job")
                .contains("WHERE job_id IN (")
                .contains("id IN ('j1', 'j2', 'j3', 'j4')")
                .contains("handler IS NULL")
                .doesNotContain("TRUNCATE", "DELETE FROM automation_job;");
    }

    @Test
    void networkOutageMigrationMovesHttpInspectionAfterRecovery() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V94__network_outage_window.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("schedule_label = '每日 06:30'")
                .contains("cron_expr = '0 30 6 * * *'")
                .contains("CURTIME() < '06:30:00'")
                .contains("WHERE id = 'job-http-performance-ai-run'");
    }

    @Test
    void httpInspectionTopTenMigrationOnlyUpgradesThePreviousDefaults() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V116__http_inspection_top_ten.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("'http.inspection.top-n', '10'")
                .contains("IF(cfg_value = '5'")
                .contains("'http.inspection.max-endpoints', '10'")
                .contains("JOIN system_setting AS top_setting")
                .contains("max_setting.cfg_value = '2'")
                .contains("top_setting.cfg_value = '10'")
                .doesNotContain("DELETE FROM system_setting", "UPDATE system_setting SET");
    }

    @Test
    void aiInspectionHistoryMigrationBackfillsOnlyTheFixedRealJob() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V118__ai_inspection_activity_history.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("activity_type VARCHAR(32) NOT NULL DEFAULT 'FEATURE_DEVELOPMENT'")
                .contains("ai_run_id VARCHAR(32) NULL")
                .contains("WHERE job_id = 'job-http-performance-ai-run'")
                .contains("result LIKE '成功 · 已创建 AI Run %'")
                .contains("SET run.activity_type = 'AI_INSPECTION'")
                .doesNotContain("UPDATE ai_task_run SET", "UPDATE automation_run SET ai_run_id = NULL");
    }

    @Test
    void hostedPageSourceMigrationOnlyReclassifiesStableAiRunReportIds() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V120__hosted_page_source_type.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("source_type VARCHAR(32) NOT NULL DEFAULT 'MANUAL_UPLOAD'")
                .contains("SET source_type = 'AI_RUN_REPORT'")
                .contains("WHERE id LIKE 'run-report-%'")
                .doesNotContain("DELETE FROM hosted_page", "TRUNCATE");
    }

    @Test
    void quotaSnapshotHistoryStoresOnlySanitizedRealPercentages() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V121__ai_quota_snapshot_history.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE ai_quota_snapshot")
                .contains("remaining_percent TINYINT", "observed_at       DATETIME")
                .contains("100 - quota_percent")
                .contains("quota_status = 'SYNCED'", "quota_percent IS NOT NULL")
                .doesNotContain("credential_json", "quota_raw_json");
    }

    @Test
    void aiRunExecutionDurationMigrationStoresOnlyMeasuredRunnerTime() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V125__ai_run_execution_duration.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ai_execution_duration_ms BIGINT NULL")
                .contains("Runner 单调时钟累计")
                .doesNotContain("UPDATE ai_task_run", "TIMESTAMPDIFF");
    }

    @Test
    void configurableTaskAutoRunMigrationDefaultsToWaoTodoAndKeepsWebhookOptional() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V97__configurable_task_auto_run.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ADD COLUMN project_id VARCHAR(32) NULL")
                .contains("task_statuses_json JSON NOT NULL DEFAULT (JSON_ARRAY('待办'))")
                .contains("notification_webhook_id VARCHAR(32) NULL")
                .contains("WHERE p.name = 'Wa All in One'");
    }

    @Test
    void batchTaskAutoRunMigrationBackfillsTheSelectedProjectConcurrency() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString().equals("V110__batch_oldest_task_auto_run.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("batch_size INT NOT NULL DEFAULT 2")
                .contains("CHECK (batch_size BETWEEN 1 AND 10)")
                .contains("JOIN ai_project_config c ON c.project_id = s.project_id")
                .contains("LEAST(GREATEST(c.max_parallel_runs, 1), 10)")
                .contains("WHERE s.id = 'oldest-task'");
    }

    @Test
    void lunarCalendarReminderMigrationKeepsExistingRowsCompatible() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V103__lunar_calendar_group_reminders.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("calendar_type VARCHAR(16) NOT NULL DEFAULT 'SOLAR'")
                .contains("notification_type VARCHAR(16) NOT NULL DEFAULT 'DIRECT'")
                .contains("lunar_leap_month TINYINT(1) NOT NULL DEFAULT 0")
                .contains("chat_id VARCHAR(128) NULL")
                .doesNotContain("DROP TABLE", "RENAME TABLE");
    }

    @Test
    void notificationCenterLoginEventsKeepOnlyMinimalSuccessfulLoginFacts() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V111__notification_center_login_events.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE account_login_event")
                .contains("idx_login_event_member_time (member_id, logged_in_at)")
                .contains("idx_login_event_time (logged_in_at)")
                .contains("ON DELETE CASCADE")
                .doesNotContainIgnoringCase("ip_address", "user_agent", "email", "provider_subject", "password");
    }

    @Test
    void feishuReactionDispatchKeepsEventAndRunIdempotencyInMysql() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V112__feishu_reaction_ai_run_trigger.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE feishu_quick_collect_ai_run_trigger")
                .contains("PRIMARY KEY (event_key)")
                .contains("REFERENCES task (id) ON DELETE CASCADE")
                .contains("REFERENCES ai_task_run (id) ON DELETE SET NULL");
    }

    @Test
    void dailyReminderMigrationSeedsAllRequestedTimesOnTheRealHandler() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V123__daily_notification_reminders.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("'0 50 8 * * *'", "'0 0 12 * * *'", "'0 30 12 * * *'", "'0 0 18 * * *'")
                .contains("'feishu-notification'")
                .contains("'通知设置 · 每日提醒'")
                .doesNotContain("INSERT INTO automation_run");
    }

    @Test
    void clockOutReminderMigrationUsesWorkdayAwareHandler() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V142__clock_out_reminder_workdays.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("WHERE id = 'job-reminder-clock-out'")
                .contains("handler = 'workday-feishu-notification'")
                .contains("schedule_label = '工作日 18:00'");
    }

    @Test
    void noteMiningKeepsArtifactsTraceableWithoutCouplingSnapshotsToLiveDocs() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V169__note_mining_content_artifacts.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE note_mining_job")
                .contains("source_snapshot_json JSON NOT NULL")
                .contains("CREATE TABLE note_mining_artifact")
                .contains("'INSIGHT', 'REMINDER', 'ARTICLE_SEED'")
                .contains("CREATE TABLE note_mining_artifact_source")
                .contains("doc_rev INT NOT NULL", "excerpt VARCHAR(500) NOT NULL")
                .doesNotContain("fk_note_mining_source_doc");
    }

    @Test
    void conversationMultiReactionMigrationAllowsMultipleEmojisPerMember() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V230__conversation_multi_reactions.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ALTER TABLE im_reaction")
                .contains("ADD COLUMN created_at DATETIME(6)")
                .contains("DROP PRIMARY KEY")
                .contains("ADD PRIMARY KEY (room_id, seq, member_id, emoji)");
    }

    @Test
    void perfBatch1MigrationCreatesAssetRefDocLinkBackfillsAndCompositeIndexes() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V244__doc_asset_ref_doc_link_and_indexes.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE doc_asset_ref")
                .contains("PRIMARY KEY (asset_type, asset_id, doc_id)")
                .contains("idx_doc_asset_ref_doc (doc_id)")
                .contains("INSERT IGNORE INTO doc_asset_ref")
                .contains("CREATE TABLE doc_link")
                .contains("PRIMARY KEY (source_doc_id, target_doc_id)")
                .contains("idx_doc_link_target (target_doc_id)")
                .contains("INSERT IGNORE INTO doc_link")
                .contains("idx_internal_notification_member_created ON internal_notification (member_id, created_at)")
                .contains("idx_ai_run_requested_finished ON ai_task_run (requested_by, finished_at)")
                .contains("idx_task_project_owner ON task (project_id, owner_id)")
                .contains("idx_task_updated_at ON task (updated_at)");
    }

    @Test
    void multiSourceAgendaFeedMigrationPreservesEncryptedRowsAndAddsUniqueExternalKey() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V246__multi_source_agenda_feeds.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ALTER TABLE agenda_feed")
                .contains("ADD COLUMN id VARCHAR(64)")
                .contains("ADD COLUMN source_type VARCHAR(24)")
                .contains("ADD COLUMN external_key VARCHAR(255)")
                .contains("ADD COLUMN hide_title BOOLEAN")
                .contains("DROP PRIMARY KEY")
                .contains("ADD PRIMARY KEY (id)")
                .contains("CREATE INDEX idx_agenda_feed_member")
                .contains("CREATE UNIQUE INDEX uk_agenda_feed_member_ext")
                .doesNotContain("DROP TABLE", "DELETE FROM agenda_feed");
    }

    @Test
    void conversationAskAiMigrationAlignsCharsetsAndGuardsIdempotency() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V250__conversation_ask_ai.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE im_ai_ask")
                .contains("CHARACTER SET ascii COLLATE ascii_bin")
                .contains("UNIQUE KEY uk_im_ai_ask_req (room_id, requester_id, client_request_id)")
                .contains("UNIQUE KEY uk_im_ai_ask_answer (room_id, answer_seq)")
                .contains("idx_im_ai_ask_status_created")
                .contains("FOREIGN KEY (room_id, target_seq) REFERENCES im_message(room_id, seq) ON DELETE CASCADE")
                .contains("FOREIGN KEY (room_id, answer_seq) REFERENCES im_message(room_id, seq) ON DELETE CASCADE")
                .contains("FOREIGN KEY (requester_id) REFERENCES member(id)");
    }

    @Test
    void topicAndOrcaConnectorMigrationExtendsRoomsKeepsDirectIsolationAndStoresEncryptedWebhooks() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V252__conversation_topics_and_orca_connector.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ALTER TABLE im_room")
                .contains("ADD COLUMN room_kind VARCHAR(16)")
                .contains("UPDATE im_room SET room_kind = 'direct' WHERE direct_key IS NOT NULL")
                .contains("CREATE TABLE im_topic_meta")
                .contains("orca_trigger_policy")
                .contains("ALTER TABLE member_orca_dispatch")
                .contains("dispatch_kind")
                .contains("target_chat_id")
                .contains("result_chat_id")
                .contains("CREATE TABLE orca_connector_token")
                .contains("CREATE TABLE orca_connector_webhook")
                .contains("url_cipher")
                .doesNotContain("DROP TABLE", "DELETE FROM im_room");
    }

    @Test
    void directChatOfflineMigrationAddsNullableLastOfflineAtColumn() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V253__direct_chat_offline.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ALTER TABLE im_participant ADD COLUMN last_offline_at BIGINT NULL DEFAULT NULL;")
                .doesNotContain("DROP TABLE", "DELETE FROM im_participant");
    }

    @Test
    void orcaRelayTokensMigrationCreatesIsolatedTableWithUniqueHashAndMemberFk() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V254__orca_relay_tokens.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE orca_relay_token")
                .contains("UNIQUE KEY uk_orca_relay_token_hash (token_hash)")
                .contains("KEY idx_orca_relay_token_member (member_id, revoked_at, created_at)")
                .contains("FOREIGN KEY (member_id) REFERENCES member(id)")
                .doesNotContain("DROP TABLE", "orca_connector_token", "workspace_mcp_token");
    }

    @Test
    void drawingEngineMigrationAddsEngineColumnWithExcalidrawDefault() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V255__drawing_engine.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ALTER TABLE drawing_file")
                .contains("ADD COLUMN engine VARCHAR(16) NOT NULL DEFAULT 'excalidraw' AFTER title")
                .doesNotContain("DROP TABLE", "DELETE FROM drawing_file");
    }

    @Test
    void directChatMeditateMigrationAddsMeditateColumnsWithoutDestructiveStatements() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V256__direct_chat_meditate.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ALTER TABLE im_participant")
                .contains("ADD COLUMN last_meditate_at BIGINT NULL DEFAULT NULL")
                .contains("ADD COLUMN meditate_day VARCHAR(10) NULL DEFAULT NULL")
                .contains("ADD COLUMN meditate_count INT NOT NULL DEFAULT 0")
                .doesNotContain("DROP TABLE", "DELETE FROM im_participant");
    }

    @Test
    void memberPresenceMigrationCreatesIsolatedPresenceTableCompatibleWithMysqlAndH2() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V258__im_member_presence.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE im_member_presence")
                .contains("member_id VARCHAR(32) PRIMARY KEY")
                .contains("online_since BIGINT NULL DEFAULT NULL")
                .contains("previous_online_at BIGINT NULL DEFAULT NULL")
                .contains("last_online_at BIGINT NULL DEFAULT NULL")
                .contains("last_platform VARCHAR(16) NULL DEFAULT NULL")
                .contains("last_seen_at BIGINT NULL DEFAULT NULL")
                .contains("FOREIGN KEY (member_id) REFERENCES member(id) ON DELETE CASCADE")
                .doesNotContain("DROP TABLE", "ALTER TABLE im_participant", "ALTER TABLE im_member_client");
    }

    @Test
    void taskSubtaskSortOrderMigrationAddsNullableSortOrderAndCompositeIndex() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V259__task_subtask_sort_order.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ALTER TABLE task")
                .contains("ADD COLUMN sort_order INT NULL")
                .contains("CREATE INDEX idx_task_parent_sort ON task (parent_task_id, sort_order)")
                .doesNotContain("DROP TABLE", "DELETE FROM task", "UPDATE task");
    }

    @Test
    void voiceRecordingMigrationCreatesPrivateTablesAndIdempotentKey() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V260__voice_recording.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE voice_recording_folder")
                .contains("idx_voice_rec_folder_owner_sort (owner_member_id, sort_order)")
                .contains("CREATE TABLE voice_recording")
                .contains("UNIQUE KEY uk_voice_recording_owner_source_ext (owner_member_id, source, external_voice_id)")
                .contains("ON DELETE SET NULL")
                .doesNotContain("DROP TABLE", "DELETE FROM");
    }

    @Test
    void conversationMessageSoftDeleteMigrationAddsColumnsAndIndexWithoutDestructiveStatements() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V262__conversation_message_soft_delete.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ALTER TABLE im_message")
                .contains("ADD COLUMN deleted BOOLEAN NOT NULL DEFAULT FALSE")
                .contains("ADD COLUMN deleted_at DATETIME(6) NULL")
                .contains("ADD COLUMN deleted_by VARCHAR(32) NULL")
                .contains("CREATE INDEX ix_im_message_room_deleted_seq")
                .contains("ON im_message (room_id, deleted, seq)")
                .doesNotContain("DROP TABLE", "DELETE FROM", "UPDATE im_message");
    }

    @Test
    void vaultItemWidenSiteMigrationWidensSiteColumnLosslessly() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V264__vault_item_widen_site.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("ALTER TABLE vault_item MODIFY COLUMN site VARCHAR(2048) NULL")
                .doesNotContain("DROP TABLE", "DELETE FROM", "TRUNCATE", "UPDATE vault_item");
    }

    @Test
    void autoEvolveSessionMigrationCreatesIsolatedSessionTableAndIndex() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V265__auto_evolve_session.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE auto_evolve_session")
                .contains("owner_member_id")
                .contains("min_quota_pct")
                .contains("delivered_prs_json")
                .contains("events_json")
                .contains("summary_markdown")
                .contains("idx_auto_evolve_owner_updated")
                .doesNotContain("DROP TABLE", "DELETE FROM", "TRUNCATE");
    }

    @Test
    void taskExternalSyncMigrationCreatesIsolatedMappingTableAndSafeConditionalPrebinds() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V266__task_external_sync.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE task_external_sync")
                .contains("source_table_id        VARCHAR(128) /*!50000 COLLATE utf8mb4_bin */ NOT NULL DEFAULT ''")
                .contains("record_id              VARCHAR(128) /*!50000 COLLATE utf8mb4_bin */ NULL")
                .contains("ux_task_external_sync_record")
                .contains("ux_task_external_sync_ticket")
                .contains("ix_task_external_sync_task")
                .contains("work_item_number")
                .contains("p1797476396032")
                .contains("Amer2026123031", "Amer2026123032", "Amer2026123033", "Amer2026123034", "Amer2026123035")
                .contains("NOT EXISTS")
                .doesNotContain("ALTER TABLE task", "UPDATE task", "DELETE FROM", "DROP TABLE", "TRUNCATE");
    }

    @Test
    void taskExternalOutboundSyncMigrationCreatesEncryptedConfigTableAndAdditiveSyncColumns() throws Exception {
        Path migration = migrations().stream()
                .filter(path -> path.getFileName().toString()
                        .equals("V267__task_external_outbound_sync.sql"))
                .findFirst().orElseThrow();
        String sql = Files.readString(migration);

        assertThat(sql)
                .contains("CREATE TABLE task_external_outbound_config")
                .contains("webhook_url_ciphertext  VARBINARY(4096) NOT NULL")
                .contains("webhook_url_nonce")
                .contains("bearer_token_ciphertext")
                .contains("bearer_token_nonce")
                .contains("ux_task_external_outbound_cfg_project")
                .contains("ALTER TABLE task_external_sync")
                .contains("last_outbound_hash")
                .contains("last_outbound_plain_desc_hash")
                .contains("last_outbound_at")
                .contains("last_outbound_status")
                .contains("last_outbound_http_status")
                .contains("last_outbound_error")
                .contains("last_source_status")
                .doesNotContain("ALTER TABLE task ", "UPDATE task", "DELETE FROM", "DROP TABLE", "TRUNCATE");
    }
}
