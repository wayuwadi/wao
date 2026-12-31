use chrono::{DateTime, FixedOffset};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::Path,
    sync::Mutex,
    time::{Duration, Instant},
};

use super::orca_monitor::OrcaNeedsYouSnapshot;

const MAIN_BUILD_DIR: &str = "Library/Application Support/WAO-Main-Build";
const MAX_AVAILABLE_JSON_BYTES: u64 = 65_536;
const MAX_RESULT_JSON_BYTES: u64 = 16_384;
const MAX_STATUS_FILE_BYTES: u64 = 1_024;
pub(crate) const SOFT_RELOAD_COOLDOWN: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SoftReloadResult {
    pub(crate) reloaded: bool,
    pub(crate) message: String,
}

#[derive(Debug, Default)]
pub(crate) struct SoftReloadGuard {
    last_triggered: Mutex<Option<Instant>>,
}

impl SoftReloadGuard {
    pub(crate) fn try_acquire(&self) -> Result<(), Duration> {
        self.try_acquire_at(Instant::now(), SOFT_RELOAD_COOLDOWN)
    }

    pub(crate) fn try_acquire_at(&self, now: Instant, cooldown: Duration) -> Result<(), Duration> {
        let mut guard = match self.last_triggered.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some(prev) = *guard {
            let elapsed = now.saturating_duration_since(prev);
            if elapsed < cooldown {
                return Err(cooldown.saturating_sub(elapsed));
            }
        }
        *guard = Some(now);
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DesktopHealthStatus {
    pub(crate) current_version: String,
    pub(crate) current_commit: Option<String>,
    pub(crate) update_state: String,
    pub(crate) target_version: Option<String>,
    pub(crate) behind: usize,
    pub(crate) relay_online: bool,
    pub(crate) orca_relay_online: bool,
    pub(crate) auto_evolve_status: String,
    pub(crate) summary: String,
}

#[derive(Debug, Deserialize)]
struct MainBuildResultFile {
    #[serde(default)]
    commit: Option<String>,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct AgyQuotaTraySnapshot {
    pub(crate) weekly_remaining_percent: Option<u8>,
    pub(crate) five_hour_remaining_percent: Option<u8>,
    pub(crate) next_reset_epoch_secs: Option<i64>,
    pub(crate) offline: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub(crate) enum AutoEvolveTrayStatus {
    #[default]
    Idle,
    Running,
    Stopping,
    Offline,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub(crate) struct AutoEvolveTraySnapshot {
    pub(crate) run_id: Option<String>,
    pub(crate) status: AutoEvolveTrayStatus,
    pub(crate) current_round: i32,
    pub(crate) max_rounds: Option<i32>,
    pub(crate) stop_at_epoch_secs: Option<i64>,
    pub(crate) last_notice: Option<String>,
}

impl AutoEvolveTraySnapshot {
    pub(crate) fn is_active(&self) -> bool {
        matches!(
            self.status,
            AutoEvolveTrayStatus::Running | AutoEvolveTrayStatus::Stopping
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum MainBuildUpdateStatus {
    UpToDate,
    Preparing {
        target_version: String,
        behind: usize,
    },
    Ready {
        target_version: String,
        behind: usize,
    },
    Failed {
        target_version: String,
        behind: usize,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct MainBuildUpdateSnapshot {
    pub(crate) current_version: String,
    pub(crate) status: MainBuildUpdateStatus,
}

impl MainBuildUpdateSnapshot {
    pub(crate) fn up_to_date(current_version: impl Into<String>) -> Self {
        Self {
            current_version: current_version.into(),
            status: MainBuildUpdateStatus::UpToDate,
        }
    }
}

#[derive(Debug, Deserialize)]
struct MainBuildAvailableFile {
    commit: String,
    version: String,
    #[serde(default, rename = "packageId")]
    package_id: Option<String>,
    #[serde(default, rename = "failedAt")]
    failed_at: Option<u64>,
}

fn is_valid_commit_sha(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn alpha_sequence(version: &Version) -> Option<usize> {
    version.pre.as_str().strip_prefix("alpha.")?.parse().ok()
}

fn read_bounded_regular_file(path: &Path, max_bytes: u64) -> Option<Vec<u8>> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > max_bytes {
        return None;
    }
    fs::read(path).ok()
}

fn read_status_line(dir: &Path) -> Option<String> {
    let bytes = read_bounded_regular_file(&dir.join("status"), MAX_STATUS_FILE_BYTES)?;
    let text = String::from_utf8(bytes).ok()?;
    let line = text.lines().next().map(str::trim).unwrap_or("");
    if line.is_empty() {
        None
    } else {
        Some(line.to_owned())
    }
}

/// Strictly read-only inspection of `WAO-Main-Build/available.json` and `status`.
/// Never follows symlinks, never modifies any file, and degrades cleanly to `UpToDate`
/// on missing/malformed files.
pub(crate) fn read_main_build_snapshot_from_dir(
    dir: &Path,
    current_version: &str,
) -> MainBuildUpdateSnapshot {
    let clean_current = current_version.trim().to_owned();
    let Ok(running_ver) = Version::parse(&clean_current) else {
        return MainBuildUpdateSnapshot::up_to_date(clean_current);
    };
    let Some(bytes) = read_bounded_regular_file(&dir.join("available.json"), MAX_AVAILABLE_JSON_BYTES) else {
        return MainBuildUpdateSnapshot::up_to_date(clean_current);
    };
    let Ok(available) = serde_json::from_slice::<MainBuildAvailableFile>(&bytes) else {
        return MainBuildUpdateSnapshot::up_to_date(clean_current);
    };
    let commit = available.commit.trim();
    let target_version = available.version.trim().to_owned();
    if !is_valid_commit_sha(commit) {
        return MainBuildUpdateSnapshot::up_to_date(clean_current);
    }
    let Ok(target_ver) = Version::parse(&target_version) else {
        return MainBuildUpdateSnapshot::up_to_date(clean_current);
    };
    if !target_ver.cmp_precedence(&running_ver).is_gt() {
        return MainBuildUpdateSnapshot::up_to_date(clean_current);
    }

    let behind = match (alpha_sequence(&target_ver), alpha_sequence(&running_ver)) {
        (Some(t), Some(r)) => t.saturating_sub(r),
        _ => 0,
    };
    let status_line = read_status_line(dir);
    let has_package_id = available
        .package_id
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    let status_marks_ready = status_line
        .as_deref()
        .is_some_and(|line| line.starts_with("本机更新已就绪") && line.contains(&target_version));
    let status_marks_failed = status_line
        .as_deref()
        .is_some_and(|line| line.contains("失败"));

    let status = if has_package_id || status_marks_ready {
        MainBuildUpdateStatus::Ready {
            target_version,
            behind,
        }
    } else if available.failed_at.is_some() || status_marks_failed {
        MainBuildUpdateStatus::Failed {
            target_version,
            behind,
        }
    } else {
        MainBuildUpdateStatus::Preparing {
            target_version,
            behind,
        }
    };

    MainBuildUpdateSnapshot {
        current_version: clean_current,
        status,
    }
}

pub(crate) fn read_main_build_snapshot(
    home: &Path,
    current_version: &str,
) -> MainBuildUpdateSnapshot {
    read_main_build_snapshot_from_dir(&home.join(MAIN_BUILD_DIR), current_version)
}

fn read_result_file(dir: &Path) -> Option<MainBuildResultFile> {
    let bytes = read_bounded_regular_file(&dir.join("result.json"), MAX_RESULT_JSON_BYTES)?;
    serde_json::from_slice::<MainBuildResultFile>(&bytes).ok()
}

/// Pure on-demand read-only assembly of desktop health status from existing `WAO-Main-Build`
/// metadata (`available.json` / `result.json` / `status`) and in-memory relay states.
/// Zero new polling threads, timers, or subprocesses.
pub(crate) fn build_desktop_health_status_from_dir(
    dir: &Path,
    current_version: &str,
    current_commit: Option<&str>,
    orca_relay_online: bool,
    auto_evolve: &AutoEvolveTraySnapshot,
) -> DesktopHealthStatus {
    let clean_version = current_version.trim().to_owned();
    let clean_commit = current_commit
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);
    let relay_online = orca_relay_online && auto_evolve.status != AutoEvolveTrayStatus::Offline;
    let auto_evolve_status = match auto_evolve.status {
        AutoEvolveTrayStatus::Idle => "idle",
        AutoEvolveTrayStatus::Running => "running",
        AutoEvolveTrayStatus::Stopping => "stopping",
        AutoEvolveTrayStatus::Offline => "offline",
    }
    .to_owned();

    let (update_state, target_version, behind, version_part) =
        inspect_main_build_health(dir, &clean_version, clean_commit.as_deref());
    let relay_part = if relay_online { "中继在线" } else { "中继离线" };
    let summary = format!("v{clean_version} · {version_part} · {relay_part}");

    DesktopHealthStatus {
        current_version: clean_version,
        current_commit: clean_commit,
        update_state,
        target_version,
        behind,
        relay_online,
        orca_relay_online,
        auto_evolve_status,
        summary,
    }
}

pub(crate) fn build_desktop_health_status(
    home: &Path,
    current_version: &str,
    current_commit: Option<&str>,
    orca_relay_online: bool,
    auto_evolve: &AutoEvolveTraySnapshot,
) -> DesktopHealthStatus {
    build_desktop_health_status_from_dir(
        &home.join(MAIN_BUILD_DIR),
        current_version,
        current_commit,
        orca_relay_online,
        auto_evolve,
    )
}

fn inspect_main_build_health(
    dir: &Path,
    clean_current: &str,
    current_commit: Option<&str>,
) -> (String, Option<String>, usize, String) {
    let Ok(running_ver) = Version::parse(clean_current) else {
        return ("unknown".to_owned(), None, 0, "主干状态未知".to_owned());
    };
    let Some(bytes) = read_bounded_regular_file(&dir.join("available.json"), MAX_AVAILABLE_JSON_BYTES) else {
        return ("unknown".to_owned(), None, 0, "主干状态未知".to_owned());
    };
    let Ok(available) = serde_json::from_slice::<MainBuildAvailableFile>(&bytes) else {
        return ("unknown".to_owned(), None, 0, "主干状态未知".to_owned());
    };
    let commit = available.commit.trim();
    let target_version = available.version.trim().to_owned();
    if !is_valid_commit_sha(commit) {
        return ("unknown".to_owned(), None, 0, "主干状态未知".to_owned());
    }
    let Ok(target_ver) = Version::parse(&target_version) else {
        return ("unknown".to_owned(), None, 0, "主干状态未知".to_owned());
    };
    if current_commit.is_some_and(|c| c == commit) || !target_ver.cmp_precedence(&running_ver).is_gt() {
        return ("up_to_date".to_owned(), None, 0, "已是最新".to_owned());
    }

    let behind = match (alpha_sequence(&target_ver), alpha_sequence(&running_ver)) {
        (Some(t), Some(r)) => t.saturating_sub(r),
        _ => 0,
    };
    let status_line = read_status_line(dir);
    let result_file = read_result_file(dir);
    let has_package_id = available
        .package_id
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    let status_marks_ready = status_line
        .as_deref()
        .is_some_and(|line| line.starts_with("本机更新已就绪") && line.contains(&target_version));
    let result_marks_ready = result_file
        .as_ref()
        .and_then(|r| r.commit.as_deref())
        .map(str::trim)
        .is_some_and(|c| c == commit);
    let status_marks_failed = status_line
        .as_deref()
        .is_some_and(|line| line.contains("失败"));
    let result_marks_failed = result_file
        .as_ref()
        .is_some_and(|r| {
            r.commit.as_deref().map(str::trim).unwrap_or("").is_empty()
                && r.error
                    .as_deref()
                    .map(str::trim)
                    .is_some_and(|e| !e.is_empty())
        });

    if has_package_id || status_marks_ready || result_marks_ready {
        let label = if behind > 0 {
            format!("新包待更新（落后 {behind}）")
        } else {
            "新包待更新".to_owned()
        };
        return ("ready".to_owned(), Some(target_version), behind, label);
    }
    if available.failed_at.is_some() || status_marks_failed || result_marks_failed {
        return (
            "failed".to_owned(),
            Some(target_version),
            behind,
            "更新准备失败".to_owned(),
        );
    }
    let label = if behind > 0 {
        format!("新包准备中（落后 {behind}）")
    } else {
        "新包准备中".to_owned()
    };
    ("preparing".to_owned(), Some(target_version), behind, label)
}

pub(crate) fn format_tray_health_status_label(
    update: &MainBuildUpdateSnapshot,
    relay_online: bool,
) -> String {
    let version_part = match &update.status {
        MainBuildUpdateStatus::UpToDate => format!("v{} 最新", update.current_version),
        MainBuildUpdateStatus::Ready { behind, .. } => {
            if *behind > 0 {
                format!("v{} 落后 {} 版待更新", update.current_version, behind)
            } else {
                format!("v{} 新包待更新", update.current_version)
            }
        }
        MainBuildUpdateStatus::Preparing { behind, .. } => {
            if *behind > 0 {
                format!("v{} 落后 {} 版准备中", update.current_version, behind)
            } else {
                format!("v{} 新包准备中", update.current_version)
            }
        }
        MainBuildUpdateStatus::Failed { .. } => {
            format!("v{} 更新准备失败", update.current_version)
        }
    };
    let relay_part = if relay_online { "中继在线" } else { "中继离线" };
    format!("状态 · {version_part} · {relay_part}")
}

pub(crate) fn format_remaining_duration(remaining_secs: i64) -> String {
    if remaining_secs <= 0 {
        return "即将截止".to_owned();
    }
    if remaining_secs < 60 {
        return "剩余 <1 分钟".to_owned();
    }
    let total_minutes = (remaining_secs + 59) / 60;
    let hours = total_minutes / 60;
    let minutes = total_minutes % 60;
    if hours == 0 {
        format!("剩余 {minutes} 分钟")
    } else if minutes == 0 {
        format!("剩余 {hours} 小时")
    } else {
        format!("剩余 {hours} 小时 {minutes} 分钟")
    }
}

pub(crate) fn format_agy_quota_reset_time(reset_epoch_secs: i64, now_epoch_secs: i64) -> String {
    if reset_epoch_secs <= now_epoch_secs {
        return "即将刷新".to_owned();
    }
    let Some(shanghai) = FixedOffset::east_opt(8 * 3600) else {
        return "即将刷新".to_owned();
    };
    let (Some(reset_utc), Some(now_utc)) = (
        DateTime::from_timestamp(reset_epoch_secs, 0),
        DateTime::from_timestamp(now_epoch_secs, 0),
    ) else {
        return "即将刷新".to_owned();
    };
    let reset_dt = reset_utc.with_timezone(&shanghai);
    let now_dt = now_utc.with_timezone(&shanghai);
    if reset_dt.date_naive() == now_dt.date_naive() {
        format!("{} 刷新", reset_dt.format("%H:%M"))
    } else {
        format!("{} 刷新", reset_dt.format("%m-%d %H:%M"))
    }
}

pub(crate) fn format_agy_quota_status_label(
    snap: &AgyQuotaTraySnapshot,
    now_epoch_secs: i64,
) -> String {
    let mut metrics = Vec::with_capacity(2);
    if let Some(weekly) = snap.weekly_remaining_percent {
        metrics.push(format!("周 {}%", weekly.min(100)));
    }
    if let Some(five_hour) = snap.five_hour_remaining_percent {
        metrics.push(format!("5h {}%", five_hour.min(100)));
    }
    if metrics.is_empty() {
        return if snap.offline {
            "⚡ AGY 额度 · 离线（暂不可用）".to_owned()
        } else {
            "⚡ AGY 额度 · 暂不可用".to_owned()
        };
    }
    let joined = metrics.join(" · ");
    if snap.offline {
        return format!("⚡ AGY 额度 · {joined}（离线快照）");
    }
    if let Some(reset_secs) = snap.next_reset_epoch_secs.filter(|&ts| ts > 0) {
        let reset_text = format_agy_quota_reset_time(reset_secs, now_epoch_secs);
        format!("⚡ AGY 额度 · {joined} · {reset_text}")
    } else if snap.weekly_remaining_percent == Some(100)
        && snap.five_hour_remaining_percent == Some(100)
    {
        format!("⚡ AGY 额度 · {joined} · 满额待用")
    } else {
        format!("⚡ AGY 额度 · {joined}")
    }
}

pub(crate) fn format_auto_evolve_status_label(
    snap: &AutoEvolveTraySnapshot,
    now_epoch_secs: i64,
) -> String {
    match snap.status {
        AutoEvolveTrayStatus::Idle => "✨ 自进化 · 空闲".to_owned(),
        AutoEvolveTrayStatus::Offline => "✨ 自进化 · 离线（等待联网）".to_owned(),
        AutoEvolveTrayStatus::Running | AutoEvolveTrayStatus::Stopping => {
            let phase = if snap.status == AutoEvolveTrayStatus::Running {
                "运行中"
            } else {
                "急停收敛中"
            };
            let round_part = match snap.max_rounds.filter(|&m| m > 0) {
                Some(max) => format!("第 {}/{} 轮", snap.current_round.max(0), max),
                None if snap.current_round > 0 => format!("第 {} 轮", snap.current_round),
                None => "启动中".to_owned(),
            };
            let time_part = snap
                .stop_at_epoch_secs
                .map(|stop_at| format_remaining_duration(stop_at - now_epoch_secs));
            match time_part {
                Some(rem) => format!("✨ 自进化 · {phase}（{round_part} · {rem}）"),
                None => format!("✨ 自进化 · {phase}（{round_part}）"),
            }
        }
    }
}

pub(crate) fn format_update_status_label(snap: &MainBuildUpdateSnapshot) -> String {
    match &snap.status {
        MainBuildUpdateStatus::UpToDate => {
            format!("版本 v{} · 已是最新", snap.current_version)
        }
        MainBuildUpdateStatus::Preparing { target_version, .. } => {
            format!("版本 v{} → v{}（后台准备中）", snap.current_version, target_version)
        }
        MainBuildUpdateStatus::Ready { target_version, .. } => {
            format!("版本 v{} → v{}（新包已就绪）", snap.current_version, target_version)
        }
        MainBuildUpdateStatus::Failed { target_version, .. } => {
            format!("版本 v{} → v{}（后台准备失败）", snap.current_version, target_version)
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum TrayMenuEntry {
    Item {
        id: String,
        label: String,
        enabled: bool,
    },
    Separator,
    Quit,
}

impl TrayMenuEntry {
    fn enabled(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self::Item {
            id: id.into(),
            label: label.into(),
            enabled: true,
        }
    }

    fn disabled(id: impl Into<String>, label: impl Into<String>) -> Self {
        Self::Item {
            id: id.into(),
            label: label.into(),
            enabled: false,
        }
    }
}

pub(crate) fn build_tray_menu_entries(
    orca_snapshot: Option<&OrcaNeedsYouSnapshot>,
    agy_quota: &AgyQuotaTraySnapshot,
    auto_evolve: &AutoEvolveTraySnapshot,
    update: &MainBuildUpdateSnapshot,
    relay_online: bool,
    now_epoch_secs: i64,
) -> Vec<TrayMenuEntry> {
    let mut entries = Vec::with_capacity(38);

    // 0. 托盘顶部实时 AGY 额度余量只读展示
    entries.push(TrayMenuEntry::disabled(
        "agy-quota-status",
        format_agy_quota_status_label(agy_quota, now_epoch_secs),
    ));

    // 1. 菜单栏快捷中控（高频模块一键直达）
    entries.push(TrayMenuEntry::enabled("open", "打开 WAO"));
    entries.push(TrayMenuEntry::enabled("home", "打开主页"));
    entries.push(TrayMenuEntry::enabled("global-search", "全局搜索（⌘K）"));
    entries.push(TrayMenuEntry::enabled("daily-review", "今日复盘"));
    entries.push(TrayMenuEntry::enabled("communication", "打开消息"));
    entries.push(TrayMenuEntry::enabled("note", "快捷小记"));
    entries.push(TrayMenuEntry::enabled("weread-reader", "微信读书伴随窗"));
    entries.push(TrayMenuEntry::enabled("weread-boss-hide", "老板键切换（⌘⇧B）"));
    entries.push(TrayMenuEntry::enabled("voice-recordings", "录音纪要"));
    entries.push(TrayMenuEntry::Separator);

    // 2. 自进化实时状态与一键急停 / 空闲态一键唤起
    entries.push(TrayMenuEntry::disabled(
        "auto-evolve-status",
        format_auto_evolve_status_label(auto_evolve, now_epoch_secs),
    ));
    if auto_evolve.is_active() {
        entries.push(TrayMenuEntry::enabled(
            "auto-evolve-emergency-stop",
            "🛑 紧急停止自进化",
        ));
    } else if auto_evolve.status == AutoEvolveTrayStatus::Idle {
        entries.push(TrayMenuEntry::enabled(
            "auto-evolve-open",
            "✨ 开启自进化…",
        ));
    }
    entries.push(TrayMenuEntry::Separator);

    // 3. Orca 待我决定
    if let Some(snap) = orca_snapshot {
        if !snap.running {
            entries.push(TrayMenuEntry::disabled("orca-status", "Orca 未运行"));
        } else if snap.items.is_empty() {
            entries.push(TrayMenuEntry::disabled("orca-status", "Orca · 暂无待决定"));
        } else {
            entries.push(TrayMenuEntry::disabled(
                "orca-status",
                format!("Orca 待我决定（{}）", snap.needs_you_count),
            ));
            for item in snap.items.iter().take(8) {
                let short_title: String = item.title.chars().take(28).collect();
                let origin = match item
                    .server_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    Some(server) => format!("{} · {}", item.bot_name, server),
                    None => item.bot_name.clone(),
                };
                let label = format!("[{origin}] {short_title} #{}", item.number);
                entries.push(TrayMenuEntry::enabled(
                    format!("orca-item:{}:{}", item.bot_id, item.number),
                    label,
                ));
            }
            if snap.items.len() > 8 {
                entries.push(TrayMenuEntry::enabled(
                    "orca-picker-open",
                    format!("查看全部 {} 条…（⌘⇧?）", snap.items.len()),
                ));
            }
        }
        entries.push(TrayMenuEntry::Separator);
    }

    // 4. 截图与贴图
    entries.push(TrayMenuEntry::enabled("screenshot", "截图"));
    entries.push(TrayMenuEntry::enabled("pin-clipboard", "贴图剪贴板"));
    entries.push(TrayMenuEntry::enabled("togglePins", "隐藏或显示所有贴图"));
    entries.push(TrayMenuEntry::enabled("restoreLast", "恢复上一个隐藏贴图"));
    entries.push(TrayMenuEntry::enabled("recoverPins", "关闭所有贴图的鼠标穿透"));
    entries.push(TrayMenuEntry::Separator);

    // 5. 其他工作区模块
    entries.push(TrayMenuEntry::enabled("task", "添加任务"));
    entries.push(TrayMenuEntry::enabled("todo", "打开任务（待办）"));
    entries.push(TrayMenuEntry::enabled("drawing", "打开画板（草图）"));
    entries.push(TrayMenuEntry::enabled("vault", "打开密码本"));
    entries.push(TrayMenuEntry::enabled("calendar", "打开日程（日历）"));
    entries.push(TrayMenuEntry::enabled("lookup", "查词"));
    entries.push(TrayMenuEntry::Separator);

    // 6. 本机更新感知与一键重启更新
    entries.push(TrayMenuEntry::disabled(
        "update-version-status",
        format_update_status_label(update),
    ));
    match &update.status {
        MainBuildUpdateStatus::Ready { target_version, .. } => {
            entries.push(TrayMenuEntry::enabled(
                "tray-update-restart",
                format!("一键重启更新（v{target_version}）"),
            ));
        }
        MainBuildUpdateStatus::Failed { .. } => {
            entries.push(TrayMenuEntry::enabled(
                "tray-update-restart",
                "检查并重试本机更新",
            ));
        }
        MainBuildUpdateStatus::UpToDate | MainBuildUpdateStatus::Preparing { .. } => {}
    }
    entries.push(TrayMenuEntry::Separator);

    // 7. 桌面健康状态与温和重载
    entries.push(TrayMenuEntry::disabled(
        "desktop-health-status",
        format_tray_health_status_label(update, relay_online),
    ));
    entries.push(TrayMenuEntry::enabled(
        "soft-reload-webview",
        "温和重载界面（释放内存）",
    ));
    entries.push(TrayMenuEntry::Separator);

    entries.push(TrayMenuEntry::Quit);
    entries
}

pub(crate) fn resolve_tray_quick_action(event_id: &str) -> Option<&'static str> {
    match event_id {
        "file-pick" => Some("file-pick"),
        "file-folder" => Some("file-folder"),
        "wao-settings" => Some("settings"),
        "auto-evolve-open" => Some("auto-evolve"),
        "open" => Some("open"),
        "home" => Some("home"),
        "global-search" => Some("global-search"),
        "daily-review" => Some("daily-review"),
        "voice-recordings" => Some("voice-recordings"),
        "tray-update-restart" => Some("tray-update-restart"),
        "task" => Some("task"),
        "todo" => Some("todo"),
        "note" => Some("note"),
        "drawing" => Some("drawing"),
        "vault" => Some("vault"),
        "calendar" => Some("calendar"),
        "lookup" => Some("lookup"),
        _ => None,
    }
}

pub(crate) fn tray_menu_signature(entries: &[TrayMenuEntry]) -> String {
    let mut out = String::new();
    for entry in entries {
        match entry {
            TrayMenuEntry::Item { id, label, enabled } => {
                out.push_str(if *enabled { "E|" } else { "D|" });
                out.push_str(id);
                out.push('|');
                out.push_str(label);
                out.push('\n');
            }
            TrayMenuEntry::Separator => out.push_str("---\n"),
            TrayMenuEntry::Quit => out.push_str("Q\n"),
        }
    }
    out
}

#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn render_tray_menu_tree(entries: &[TrayMenuEntry]) -> String {
    let mut lines = Vec::with_capacity(entries.len());
    for entry in entries {
        match entry {
            TrayMenuEntry::Item { id, label, enabled } => {
                let tag = if *enabled { "[action]" } else { "[status]" };
                lines.push(format!("{tag} ({id}) {label}"));
            }
            TrayMenuEntry::Separator => lines.push("────────".to_owned()),
            TrayMenuEntry::Quit => lines.push("[quit] 退出 WAO".to_owned()),
        }
    }
    lines.join("\n")
}

pub(crate) fn materialize_tray_menu(
    app: &tauri::AppHandle,
    entries: &[TrayMenuEntry],
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{MenuBuilder, MenuItem};
    let mut builder = MenuBuilder::new(app);
    for entry in entries {
        match entry {
            TrayMenuEntry::Item {
                id,
                label,
                enabled: true,
            } => {
                builder = builder.text(id, label);
            }
            TrayMenuEntry::Item {
                id,
                label,
                enabled: false,
            } => {
                builder = builder.item(&MenuItem::with_id(app, id, label, false, None::<&str>)?);
            }
            TrayMenuEntry::Separator => {
                builder = builder.separator();
            }
            TrayMenuEntry::Quit => {
                builder = builder.quit();
            }
        }
    }
    builder.build()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::HashSet;

    fn assert_unique_ids_and_no_sensitive_leaks(entries: &[TrayMenuEntry]) {
        let mut seen = HashSet::new();
        for entry in entries {
            if let TrayMenuEntry::Item { id, label, .. } = entry {
                assert!(
                    seen.insert(id.clone()),
                    "duplicate tray menu item id detected: {id}"
                );
                assert!(
                    !label.contains("/Users/")
                        && !label.contains("Library/Application Support")
                        && !label.contains("wao_orca_relay_")
                        && !label.contains("Bearer "),
                    "sensitive path or token leaked in tray label: {label}"
                );
            }
        }
    }

    #[test]
    fn countdown_formatting_covers_boundary_durations() {
        assert_eq!(format_remaining_duration(-10), "即将截止");
        assert_eq!(format_remaining_duration(0), "即将截止");
        assert_eq!(format_remaining_duration(1), "剩余 <1 分钟");
        assert_eq!(format_remaining_duration(59), "剩余 <1 分钟");
        assert_eq!(format_remaining_duration(60), "剩余 1 分钟");
        assert_eq!(format_remaining_duration(61), "剩余 2 分钟");
        assert_eq!(format_remaining_duration(3540), "剩余 59 分钟");
        assert_eq!(format_remaining_duration(3541), "剩余 1 小时");
        assert_eq!(format_remaining_duration(3600), "剩余 1 小时");
        assert_eq!(format_remaining_duration(4500), "剩余 1 小时 15 分钟");
        assert_eq!(format_remaining_duration(7200), "剩余 2 小时");
    }

    #[test]
    fn tray_menu_builds_all_states_with_unique_ids_and_expected_copy() {
        let now = 1_798_640_000_i64;

        // 1. 空闲态 + 已是最新：不露出急停按钮与重启更新按钮，但露出「✨ 开启自进化…」
        let idle_entries = build_tray_menu_entries(
            None,
            &AgyQuotaTraySnapshot::default(),
            &AutoEvolveTraySnapshot::default(),
            &MainBuildUpdateSnapshot::up_to_date("2.0.0-alpha.2016"),
            true,
            now,
        );
        assert_unique_ids_and_no_sensitive_leaks(&idle_entries);
        let idle_tree = render_tray_menu_tree(&idle_entries);
        assert!(idle_tree.contains("[status] (agy-quota-status) ⚡ AGY 额度 · 暂不可用"));
        assert!(idle_tree.contains("(home) 打开主页"));
        assert!(idle_tree.contains("[action] (global-search) 全局搜索（⌘K）"));
        assert!(idle_tree.contains("[action] (daily-review) 今日复盘"));
        assert!(idle_tree.contains("(note) 快捷小记"));
        assert!(idle_tree.contains("(weread-reader) 微信读书伴随窗"));
        assert!(idle_tree.contains("(weread-boss-hide) 老板键切换（⌘⇧B）"));
        assert!(idle_tree.contains("(voice-recordings) 录音纪要"));
        assert!(idle_tree.contains("(auto-evolve-status) ✨ 自进化 · 空闲"));
        assert!(idle_tree.contains("[action] (auto-evolve-open) ✨ 开启自进化…"));
        assert!(!idle_tree.contains("auto-evolve-emergency-stop"));
        assert!(idle_tree.contains("(update-version-status) 版本 v2.0.0-alpha.2016 · 已是最新"));
        assert!(!idle_tree.contains("tray-update-restart"));
        assert!(idle_tree.contains("[status] (desktop-health-status) 状态 · v2.0.0-alpha.2016 最新 · 中继在线"));
        assert!(idle_tree.contains("[action] (soft-reload-webview) 温和重载界面（释放内存）"));

        // 2. 自进化运行中：清晰显示轮次、剩余时间，并露出「紧急停止自进化」（不露出开启项）
        let running_snap = AutoEvolveTraySnapshot {
            run_id: Some("run-wave4-1".to_owned()),
            status: AutoEvolveTrayStatus::Running,
            current_round: 2,
            max_rounds: Some(5),
            stop_at_epoch_secs: Some(now + 4500),
            last_notice: None,
        };
        let running_entries = build_tray_menu_entries(
            None,
            &AgyQuotaTraySnapshot::default(),
            &running_snap,
            &MainBuildUpdateSnapshot::up_to_date("2.0.0-alpha.2016"),
            true,
            now,
        );
        assert_unique_ids_and_no_sensitive_leaks(&running_entries);
        let running_tree = render_tray_menu_tree(&running_entries);
        assert!(running_tree.contains("✨ 自进化 · 运行中（第 2/5 轮 · 剩余 1 小时 15 分钟）"));
        assert!(running_tree.contains("[action] (auto-evolve-emergency-stop) 🛑 紧急停止自进化"));
        assert!(!running_tree.contains("auto-evolve-open"));

        // 3. 自进化停止中（STOPPING）：显示急停收敛中并保留急停入口（不露出开启项）
        let stopping_snap = AutoEvolveTraySnapshot {
            run_id: Some("run-wave4-1".to_owned()),
            status: AutoEvolveTrayStatus::Stopping,
            current_round: 2,
            max_rounds: Some(5),
            stop_at_epoch_secs: Some(now + 600),
            last_notice: None,
        };
        let stopping_entries = build_tray_menu_entries(
            None,
            &AgyQuotaTraySnapshot::default(),
            &stopping_snap,
            &MainBuildUpdateSnapshot::up_to_date("2.0.0-alpha.2016"),
            true,
            now,
        );
        assert_unique_ids_and_no_sensitive_leaks(&stopping_entries);
        let stopping_tree = render_tray_menu_tree(&stopping_entries);
        assert!(stopping_tree.contains("✨ 自进化 · 急停收敛中（第 2/5 轮 · 剩余 10 分钟）"));
        assert!(stopping_tree.contains("[action] (auto-evolve-emergency-stop) 🛑 紧急停止自进化"));
        assert!(!stopping_tree.contains("auto-evolve-open"));

        // 4. 新包就绪态：显示当前版本 vs 目标版本，并露出「一键重启更新」
        let ready_update = MainBuildUpdateSnapshot {
            current_version: "2.0.0-alpha.2015".to_owned(),
            status: MainBuildUpdateStatus::Ready {
                target_version: "2.0.0-alpha.2016".to_owned(),
                behind: 1,
            },
        };
        let ready_entries = build_tray_menu_entries(
            None,
            &AgyQuotaTraySnapshot::default(),
            &AutoEvolveTraySnapshot::default(),
            &ready_update,
            true,
            now,
        );
        assert_unique_ids_and_no_sensitive_leaks(&ready_entries);
        let ready_tree = render_tray_menu_tree(&ready_entries);
        assert!(ready_tree.contains("版本 v2.0.0-alpha.2015 → v2.0.0-alpha.2016（新包已就绪）"));
        assert!(ready_tree.contains("[action] (tray-update-restart) 一键重启更新（v2.0.0-alpha.2016）"));
        assert!(ready_tree.contains("[status] (desktop-health-status) 状态 · v2.0.0-alpha.2015 落后 1 版待更新 · 中继在线"));

        // 5. 离线态：不显示急停项也不显示开启项，文案优雅降级
        let offline_entries = build_tray_menu_entries(
            None,
            &AgyQuotaTraySnapshot {
                offline: true,
                ..Default::default()
            },
            &AutoEvolveTraySnapshot {
                status: AutoEvolveTrayStatus::Offline,
                ..Default::default()
            },
            &MainBuildUpdateSnapshot::up_to_date("2.0.0-alpha.2016"),
            false,
            now,
        );
        assert_unique_ids_and_no_sensitive_leaks(&offline_entries);
        let offline_tree = render_tray_menu_tree(&offline_entries);
        assert!(offline_tree.contains("[status] (agy-quota-status) ⚡ AGY 额度 · 离线（暂不可用）"));
        assert!(offline_tree.contains("✨ 自进化 · 离线（等待联网）"));
        assert!(offline_tree.contains("[status] (desktop-health-status) 状态 · v2.0.0-alpha.2016 最新 · 中继离线"));
        assert!(!offline_tree.contains("auto-evolve-emergency-stop"));
        assert!(!offline_tree.contains("auto-evolve-open"));
    }

    #[test]
    fn parses_available_json_and_status_with_version_comparison() {
        let dir = tempfile::tempdir().unwrap();
        let sha = "ba0644d0eeff47cf548fd318140a4cd3bad60ec5";

        // 缺文件 -> UpToDate
        assert_eq!(
            read_main_build_snapshot_from_dir(dir.path(), "2.0.0-alpha.2015"),
            MainBuildUpdateSnapshot::up_to_date("2.0.0-alpha.2015")
        );

        // 后台准备中（无 packageId，status=正在后台准备）
        fs::write(
            dir.path().join("available.json"),
            json!({
                "commit": sha,
                "version": "2.0.0-alpha.2016",
                "changes": ["feat: wave4"]
            })
            .to_string(),
        )
        .unwrap();
        fs::write(dir.path().join("status"), "正在后台准备 · 2.0.0-alpha.2016\n").unwrap();
        assert_eq!(
            read_main_build_snapshot_from_dir(dir.path(), "2.0.0-alpha.2015"),
            MainBuildUpdateSnapshot {
                current_version: "2.0.0-alpha.2015".to_owned(),
                status: MainBuildUpdateStatus::Preparing {
                    target_version: "2.0.0-alpha.2016".to_owned(),
                    behind: 1,
                },
            }
        );

        // 相同或更旧版本 -> UpToDate
        assert_eq!(
            read_main_build_snapshot_from_dir(dir.path(), "2.0.0-alpha.2016"),
            MainBuildUpdateSnapshot::up_to_date("2.0.0-alpha.2016")
        );
        assert_eq!(
            read_main_build_snapshot_from_dir(dir.path(), "2.0.0-alpha.2020"),
            MainBuildUpdateSnapshot::up_to_date("2.0.0-alpha.2020")
        );

        // status 标记就绪且版本匹配 -> Ready
        fs::write(dir.path().join("status"), "本机更新已就绪 · 2.0.0-alpha.2016\n").unwrap();
        assert_eq!(
            read_main_build_snapshot_from_dir(dir.path(), "2.0.0-alpha.2014"),
            MainBuildUpdateSnapshot {
                current_version: "2.0.0-alpha.2014".to_owned(),
                status: MainBuildUpdateStatus::Ready {
                    target_version: "2.0.0-alpha.2016".to_owned(),
                    behind: 2,
                },
            }
        );

        // packageId 存在 -> Ready（即使 status 为空）
        let _ = fs::remove_file(dir.path().join("status"));
        fs::write(
            dir.path().join("available.json"),
            json!({
                "commit": sha,
                "version": "2.0.0-alpha.2016",
                "packageId": "pkg-sha256-ready"
            })
            .to_string(),
        )
        .unwrap();
        assert_eq!(
            read_main_build_snapshot_from_dir(dir.path(), "2.0.0-alpha.2015").status,
            MainBuildUpdateStatus::Ready {
                target_version: "2.0.0-alpha.2016".to_owned(),
                behind: 1,
            }
        );

        // failedAt 存在且无 packageId -> Failed
        fs::write(
            dir.path().join("available.json"),
            json!({
                "commit": sha,
                "version": "2.0.0-alpha.2016",
                "failedAt": 1798640000u64
            })
            .to_string(),
        )
        .unwrap();
        assert_eq!(
            read_main_build_snapshot_from_dir(dir.path(), "2.0.0-alpha.2015").status,
            MainBuildUpdateStatus::Failed {
                target_version: "2.0.0-alpha.2016".to_owned(),
                behind: 1,
            }
        );

        // 非法 commit sha / 畸形 JSON -> 安全降级 UpToDate
        fs::write(
            dir.path().join("available.json"),
            json!({ "commit": "not-a-sha", "version": "2.0.0-alpha.2016" }).to_string(),
        )
        .unwrap();
        assert_eq!(
            read_main_build_snapshot_from_dir(dir.path(), "2.0.0-alpha.2015").status,
            MainBuildUpdateStatus::UpToDate
        );
        fs::write(dir.path().join("available.json"), "{broken-json").unwrap();
        assert_eq!(
            read_main_build_snapshot_from_dir(dir.path(), "2.0.0-alpha.2015").status,
            MainBuildUpdateStatus::UpToDate
        );
    }

    #[test]
    fn offscreen_menu_tree_inspection_for_three_core_states() {
        let now = 1_798_640_000_i64;
        let quota_snap = AgyQuotaTraySnapshot {
            weekly_remaining_percent: Some(93),
            five_hour_remaining_percent: Some(96),
            next_reset_epoch_secs: Some(now + 3600),
            offline: false,
        };
        let idle = build_tray_menu_entries(
            None,
            &quota_snap,
            &AutoEvolveTraySnapshot::default(),
            &MainBuildUpdateSnapshot::up_to_date("2.0.0-alpha.2016"),
            true,
            now,
        );
        let running = build_tray_menu_entries(
            None,
            &quota_snap,
            &AutoEvolveTraySnapshot {
                run_id: Some("run-inspect-1".to_owned()),
                status: AutoEvolveTrayStatus::Running,
                current_round: 3,
                max_rounds: Some(6),
                stop_at_epoch_secs: Some(now + 2700),
                last_notice: None,
            },
            &MainBuildUpdateSnapshot::up_to_date("2.0.0-alpha.2016"),
            true,
            now,
        );
        let update_ready = build_tray_menu_entries(
            None,
            &AgyQuotaTraySnapshot {
                weekly_remaining_percent: Some(88),
                five_hour_remaining_percent: Some(74),
                next_reset_epoch_secs: None,
                offline: true,
            },
            &AutoEvolveTraySnapshot::default(),
            &MainBuildUpdateSnapshot {
                current_version: "2.0.0-alpha.2015".to_owned(),
                status: MainBuildUpdateStatus::Ready {
                    target_version: "2.0.0-alpha.2016".to_owned(),
                    behind: 1,
                },
            },
            false,
            now,
        );

        for (name, entries) in [
            ("IDLE", &idle),
            ("AUTO_EVOLVE_RUNNING", &running),
            ("UPDATE_READY", &update_ready),
        ] {
            assert_unique_ids_and_no_sensitive_leaks(entries);
            let tree = render_tray_menu_tree(entries);
            assert!(tree.contains("[action] (global-search) 全局搜索（⌘K）"));
            assert!(tree.contains("[action] (daily-review) 今日复盘"));
            assert!(tree.contains("[status] (desktop-health-status) "));
            assert!(tree.contains("[action] (soft-reload-webview) 温和重载界面（释放内存）"));
            let health_pos = entries
                .iter()
                .position(|e| matches!(e, TrayMenuEntry::Item { id, .. } if id == "desktop-health-status"))
                .expect("desktop-health-status must exist");
            let reload_pos = entries
                .iter()
                .position(|e| matches!(e, TrayMenuEntry::Item { id, .. } if id == "soft-reload-webview"))
                .expect("soft-reload-webview must exist");
            assert_eq!(
                reload_pos,
                health_pos + 1,
                "soft-reload-webview must be immediately adjacent to desktop-health-status"
            );
            println!("=== TRAY MENU [{name}] ===\n{tree}\n");
        }
    }

    #[test]
    fn tray_menu_exposes_global_search_and_daily_review_as_enabled_top_shortcuts() {
        let now = 1_798_640_000_i64;
        let entries = build_tray_menu_entries(
            None,
            &AgyQuotaTraySnapshot::default(),
            &AutoEvolveTraySnapshot::default(),
            &MainBuildUpdateSnapshot::up_to_date("2.0.0-alpha.2016"),
            true,
            now,
        );
        assert_unique_ids_and_no_sensitive_leaks(&entries);

        // AGY 额度状态必须位于菜单最顶部（索引 0）且为只读状态项
        assert!(matches!(
            entries.first(),
            Some(TrayMenuEntry::Item { id, enabled: false, .. }) if id == "agy-quota-status"
        ));

        let search_pos = entries
            .iter()
            .position(|e| {
                matches!(
                    e,
                    TrayMenuEntry::Item {
                        id,
                        label,
                        enabled: true
                    } if id == "global-search" && label == "全局搜索（⌘K）"
                )
            })
            .expect("global-search tray entry must exist and be enabled");
        let review_pos = entries
            .iter()
            .position(|e| {
                matches!(
                    e,
                    TrayMenuEntry::Item {
                        id,
                        label,
                        enabled: true
                    } if id == "daily-review" && label == "今日复盘"
                )
            })
            .expect("daily-review tray entry must exist and be enabled");
        let first_sep = entries
            .iter()
            .position(|e| matches!(e, TrayMenuEntry::Separator))
            .expect("first separator must exist");

        assert!(
            search_pos < first_sep && review_pos < first_sep,
            "global-search and daily-review must reside in the top quick-hub section"
        );
        assert!(
            search_pos < review_pos,
            "global-search should appear before daily-review"
        );
    }

    #[test]
    fn agy_quota_tray_label_covers_online_reset_times_full_partial_and_offline_degrade() {
        // 2026-12-31 09:00:00 +08:00 = 2026-12-31T01:00:00Z
        let now = DateTime::parse_from_rfc3339("2026-12-31T09:00:00+08:00")
            .unwrap()
            .timestamp();
        let same_day_reset = DateTime::parse_from_rfc3339("2026-12-31T14:35:00+08:00")
            .unwrap()
            .timestamp();
        let next_day_reset = DateTime::parse_from_rfc3339("2027-01-03T18:20:00+08:00")
            .unwrap()
            .timestamp();

        // 1. 当日刷新：显示 HH:MM 刷新
        assert_eq!(
            format_agy_quota_status_label(
                &AgyQuotaTraySnapshot {
                    weekly_remaining_percent: Some(93),
                    five_hour_remaining_percent: Some(96),
                    next_reset_epoch_secs: Some(same_day_reset),
                    offline: false,
                },
                now,
            ),
            "⚡ AGY 额度 · 周 93% · 5h 96% · 14:35 刷新"
        );

        // 2. 跨日刷新：显示 MM-DD HH:MM 刷新
        assert_eq!(
            format_agy_quota_status_label(
                &AgyQuotaTraySnapshot {
                    weekly_remaining_percent: Some(82),
                    five_hour_remaining_percent: Some(100),
                    next_reset_epoch_secs: Some(next_day_reset),
                    offline: false,
                },
                now,
            ),
            "⚡ AGY 额度 · 周 82% · 5h 100% · 01-03 18:20 刷新"
        );

        // 3. 已到期刷新时间：显示「即将刷新」
        assert_eq!(
            format_agy_quota_status_label(
                &AgyQuotaTraySnapshot {
                    weekly_remaining_percent: Some(60),
                    five_hour_remaining_percent: Some(12),
                    next_reset_epoch_secs: Some(now - 5),
                    offline: false,
                },
                now,
            ),
            "⚡ AGY 额度 · 周 60% · 5h 12% · 即将刷新"
        );

        // 4. 双满额无刷新时间：显示「满额待用」
        assert_eq!(
            format_agy_quota_status_label(
                &AgyQuotaTraySnapshot {
                    weekly_remaining_percent: Some(100),
                    five_hour_remaining_percent: Some(100),
                    next_reset_epoch_secs: None,
                    offline: false,
                },
                now,
            ),
            "⚡ AGY 额度 · 周 100% · 5h 100% · 满额待用"
        );

        // 5. 仅周额度或仅 5h 额度可用
        assert_eq!(
            format_agy_quota_status_label(
                &AgyQuotaTraySnapshot {
                    weekly_remaining_percent: Some(75),
                    five_hour_remaining_percent: None,
                    next_reset_epoch_secs: Some(next_day_reset),
                    offline: false,
                },
                now,
            ),
            "⚡ AGY 额度 · 周 75% · 01-03 18:20 刷新"
        );
        assert_eq!(
            format_agy_quota_status_label(
                &AgyQuotaTraySnapshot {
                    weekly_remaining_percent: None,
                    five_hour_remaining_percent: Some(48),
                    next_reset_epoch_secs: Some(same_day_reset),
                    offline: false,
                },
                now,
            ),
            "⚡ AGY 额度 · 5h 48% · 14:35 刷新"
        );

        // 6. 在线空数据 / 离线无缓存 / 离线有缓存优雅降级
        assert_eq!(
            format_agy_quota_status_label(&AgyQuotaTraySnapshot::default(), now),
            "⚡ AGY 额度 · 暂不可用"
        );
        assert_eq!(
            format_agy_quota_status_label(
                &AgyQuotaTraySnapshot {
                    offline: true,
                    ..Default::default()
                },
                now,
            ),
            "⚡ AGY 额度 · 离线（暂不可用）"
        );
        assert_eq!(
            format_agy_quota_status_label(
                &AgyQuotaTraySnapshot {
                    weekly_remaining_percent: Some(91),
                    five_hour_remaining_percent: Some(85),
                    next_reset_epoch_secs: Some(same_day_reset),
                    offline: true,
                },
                now,
            ),
            "⚡ AGY 额度 · 周 91% · 5h 85%（离线快照）"
        );
    }

    #[test]
    fn tray_quick_action_routing_maps_auto_evolve_and_regression_items() {
        assert_eq!(resolve_tray_quick_action("auto-evolve-open"), Some("auto-evolve"));
        assert_eq!(resolve_tray_quick_action("global-search"), Some("global-search"));
        assert_eq!(resolve_tray_quick_action("daily-review"), Some("daily-review"));
        assert_eq!(resolve_tray_quick_action("tray-update-restart"), Some("tray-update-restart"));
        assert_eq!(resolve_tray_quick_action("wao-settings"), Some("settings"));
        assert_eq!(resolve_tray_quick_action("agy-quota-status"), None);
        assert_eq!(resolve_tray_quick_action("auto-evolve-status"), None);
        assert_eq!(resolve_tray_quick_action("desktop-health-status"), None);
        assert_eq!(resolve_tray_quick_action("soft-reload-webview"), None);
        assert_eq!(resolve_tray_quick_action("unknown-id"), None);
    }

    #[test]
    fn soft_reload_guard_allows_first_rejects_within_cooldown_and_recovers_after_expiry() {
        let guard = SoftReloadGuard::default();
        let t0 = Instant::now();
        let cooldown = Duration::from_secs(3);

        // 首次允许
        assert_eq!(guard.try_acquire_at(t0, cooldown), Ok(()));

        // 3s 内重复拒绝并返回剩余冷却时长
        assert_eq!(
            guard.try_acquire_at(t0 + Duration::from_millis(500), cooldown),
            Err(Duration::from_millis(2500))
        );
        assert_eq!(
            guard.try_acquire_at(t0 + Duration::from_millis(2999), cooldown),
            Err(Duration::from_millis(1))
        );

        // 过期后恢复允许，并重新开始新的冷却窗口
        assert_eq!(guard.try_acquire_at(t0 + cooldown, cooldown), Ok(()));
        assert_eq!(
            guard.try_acquire_at(t0 + cooldown + Duration::from_secs(1), cooldown),
            Err(Duration::from_secs(2))
        );
    }

    #[test]
    fn desktop_health_status_covers_up_to_date_ready_missing_metadata_and_relay_states() {
        let dir = tempfile::tempdir().unwrap();
        let sha = "ba0644d0eeff47cf548fd318140a4cd3bad60ec5";
        let idle_ae = AutoEvolveTraySnapshot::default();
        let offline_ae = AutoEvolveTraySnapshot {
            status: AutoEvolveTrayStatus::Offline,
            ..Default::default()
        };

        // 1. 元数据缺失兜底 + 中继离线
        let missing = build_desktop_health_status_from_dir(
            dir.path(),
            "2.0.0-alpha.2016",
            None,
            false,
            &idle_ae,
        );
        assert_eq!(missing.update_state, "unknown");
        assert_eq!(missing.target_version, None);
        assert_eq!(missing.behind, 0);
        assert!(!missing.relay_online);
        assert_eq!(missing.summary, "v2.0.0-alpha.2016 · 主干状态未知 · 中继离线");

        // 2. 已是最新 + 中继在线
        fs::write(
            dir.path().join("available.json"),
            json!({
                "commit": sha,
                "version": "2.0.0-alpha.2016"
            })
            .to_string(),
        )
        .unwrap();
        let up_to_date = build_desktop_health_status_from_dir(
            dir.path(),
            "2.0.0-alpha.2016",
            Some(sha),
            true,
            &idle_ae,
        );
        assert_eq!(up_to_date.update_state, "up_to_date");
        assert!(up_to_date.relay_online);
        assert_eq!(up_to_date.summary, "v2.0.0-alpha.2016 · 已是最新 · 中继在线");

        // 3. 有新包待更新（通过 result.json 命中 commit 就绪）+ 中继在线
        fs::write(
            dir.path().join("result.json"),
            json!({
                "id": "req-1",
                "commit": sha
            })
            .to_string(),
        )
        .unwrap();
        let ready = build_desktop_health_status_from_dir(
            dir.path(),
            "2.0.0-alpha.2014",
            Some("1111111111111111111111111111111111111111"),
            true,
            &idle_ae,
        );
        assert_eq!(ready.update_state, "ready");
        assert_eq!(ready.target_version.as_deref(), Some("2.0.0-alpha.2016"));
        assert_eq!(ready.behind, 2);
        assert!(ready.relay_online);
        assert_eq!(
            ready.summary,
            "v2.0.0-alpha.2014 · 新包待更新（落后 2） · 中继在线"
        );

        // 4. 自动进化明确离线时，中继状态降级为离线
        let ready_offline = build_desktop_health_status_from_dir(
            dir.path(),
            "2.0.0-alpha.2014",
            None,
            true,
            &offline_ae,
        );
        assert!(!ready_offline.relay_online);
        assert_eq!(
            ready_offline.summary,
            "v2.0.0-alpha.2014 · 新包待更新（落后 2） · 中继离线"
        );
    }
}
