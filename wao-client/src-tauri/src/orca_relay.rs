use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    ffi::CStr,
    fs,
    io::{BufRead, BufReader},
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
    sync::{Arc, Condvar, Mutex},
    thread,
    time::{Duration, Instant},
};

use super::{
    orca_bridge::{self, DeliverRequest, StageAttachmentInput},
    orca_monitor, random, State, HOST,
};

const ACTIVE_POLL_SECS: u64 = 5;
const LOCKED_POLL_SECS: u64 = 12;
const PENDING_POLL_SECS: u64 = 2;
const ERROR_BACKOFF_SECS: u64 = 15;
const NO_SESSION_SLEEP_SECS: u64 = 5;
const BOT_CACHE_TTL_SECS: u64 = 300;
const HTTP_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_BOTS: usize = 50;
const MAX_ATTACHMENTS: usize = 20;
const MAX_ERROR_CHARS: usize = 240;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RelayBot {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) agent: String,
    pub(crate) paused: bool,
    pub(crate) specialty: String,
    pub(crate) has_home_chat: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct HeartbeatPollDecision {
    pub(crate) interval_secs: u64,
    pub(crate) should_poll_http: bool,
    pub(crate) allow_cli_refresh: bool,
}

fn default_dispatch_kind() -> String {
    "handoff".to_owned()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClaimedDispatchMeta {
    pub(crate) id: String,
    pub(crate) bot_id: String,
    pub(crate) bot_name: String,
    pub(crate) mode: String,
    pub(crate) room_id: String,
    pub(crate) include_quotes: bool,
    pub(crate) selected_attachments: Option<Vec<String>>,
    #[serde(default = "default_dispatch_kind")]
    pub(crate) dispatch_kind: String,
    #[serde(default)]
    pub(crate) target_chat_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
pub(crate) struct ClaimedTopicContext {
    pub(crate) topic_id: String,
    pub(crate) title: String,
    #[serde(default)]
    pub(crate) parent_room_id: Option<String>,
    #[serde(default)]
    pub(crate) parent_room_title: Option<String>,
    #[serde(default)]
    pub(crate) status: Option<String>,
    #[serde(default)]
    pub(crate) trigger_policy: Option<String>,
    #[serde(default)]
    pub(crate) orca_chat_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClaimedMessage {
    pub(crate) seq: u64,
    pub(crate) author: String,
    pub(crate) body: String,
    pub(crate) reply_seq: Option<u64>,
    pub(crate) quote: Option<String>,
    pub(crate) quote_author: Option<String>,
    pub(crate) quote_file_name: Option<String>,
    pub(crate) quote_media_type: Option<String>,
    pub(crate) quote_file_idx: Option<u32>,
    pub(crate) file_name: Option<String>,
    pub(crate) media_type: Option<String>,
    pub(crate) created_at: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClaimedAttachment {
    pub(crate) seq: u64,
    pub(crate) idx: u32,
    pub(crate) file_name: String,
    pub(crate) media_type: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClaimedDispatch {
    pub(crate) dispatch: ClaimedDispatchMeta,
    pub(crate) lease_token: String,
    pub(crate) instruction: Option<String>,
    pub(crate) room_title: String,
    pub(crate) direct: bool,
    pub(crate) messages: Vec<ClaimedMessage>,
    pub(crate) attachments: Vec<ClaimedAttachment>,
    #[serde(default)]
    pub(crate) quoted_messages: Vec<ClaimedMessage>,
    #[serde(default)]
    pub(crate) topic: Option<ClaimedTopicContext>,
}

#[derive(Debug, Default)]
struct LocalBotCache {
    installed: bool,
    running: bool,
    bots: Vec<RelayBot>,
    fetched_at: Option<Instant>,
}

/// 锁屏（idle_secs == -1）仍保持纯 HTTP 心跳不断线；仅无缓存或活跃期过期时才允许刷 CLI。
pub(crate) fn decide_heartbeat_poll(
    idle_secs: i32,
    has_pending: bool,
    has_cached_bots: bool,
    cache_age_secs: Option<u64>,
) -> HeartbeatPollDecision {
    let locked = idle_secs == -1;
    let interval_secs = if has_pending {
        PENDING_POLL_SECS
    } else if locked {
        LOCKED_POLL_SECS
    } else {
        ACTIVE_POLL_SECS
    };
    let allow_cli_refresh = if has_pending {
        false
    } else if !has_cached_bots {
        true
    } else if locked {
        false
    } else {
        cache_age_secs.is_none_or(|age| age >= BOT_CACHE_TTL_SECS)
    };
    HeartbeatPollDecision {
        interval_secs,
        should_poll_http: true,
        allow_cli_refresh,
    }
}

pub(crate) fn should_spawn_cli_for_tick(pending_dispatch_count: u64, allow_cli_refresh: bool) -> bool {
    pending_dispatch_count > 0 || allow_cli_refresh
}

fn strip_sensitive_tokens(raw: &str, max_chars: usize) -> String {
    let mut parts = Vec::new();
    for token in raw.split_whitespace() {
        let lower = token.to_ascii_lowercase();
        if lower.starts_with("http://")
            || lower.starts_with("https://")
            || lower.starts_with("orca://")
            || lower.starts_with("orcawh_")
            || lower.starts_with("wao_workspace_")
            || lower.starts_with("sk-")
            || lower.starts_with("bearer")
            || lower.contains("/users/")
            || lower.contains("/home/")
            || lower.contains("/var/")
            || lower.contains("/tmp/")
            || lower.contains("orca_session_id")
            || token.contains(":\\")
        {
            continue;
        }
        let clean: String = token
            .chars()
            .filter(|ch| !ch.is_control() && *ch != '/' && *ch != '\\')
            .collect();
        if !clean.is_empty() {
            parts.push(clean);
        }
    }
    parts
        .join(" ")
        .trim()
        .chars()
        .take(max_chars)
        .collect::<String>()
        .trim()
        .to_owned()
}

pub(crate) fn sanitize_bots_for_heartbeat(raw: &[RelayBot]) -> Vec<RelayBot> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for bot in raw {
        if out.len() >= MAX_BOTS {
            break;
        }
        let id = bot.id.trim();
        if !orca_bridge::is_valid_bot_id(id) || !seen.insert(id.to_owned()) {
            continue;
        }
        let name = strip_sensitive_tokens(&bot.name, 80);
        if name.is_empty() {
            continue;
        }
        out.push(RelayBot {
            id: id.to_owned(),
            name,
            agent: strip_sensitive_tokens(&bot.agent, 40),
            paused: bot.paused,
            specialty: strip_sensitive_tokens(&bot.specialty, 120),
            has_home_chat: bot.has_home_chat,
        });
    }
    out
}

fn is_audio_or_video(file_name: &str, media_type: &str) -> bool {
    let mime = media_type.to_ascii_lowercase();
    if mime.starts_with("audio/") || mime.starts_with("video/") {
        return true;
    }
    let lower = file_name.to_ascii_lowercase();
    [
        ".mp3", ".m4a", ".wav", ".ogg", ".oga", ".opus", ".aac", ".flac", ".mp4", ".mov", ".m4v",
        ".webm", ".ogv",
    ]
    .iter()
    .any(|ext| lower.ends_with(ext))
}

fn is_image(file_name: &str, media_type: &str) -> bool {
    if media_type.to_ascii_lowercase().starts_with("image/") {
        return true;
    }
    let lower = file_name.to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".bmp"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn chat_file_api_path(room_id: &str, seq: u64, idx: u32) -> String {
    if idx == 0 {
        format!("/api/conversations/{room_id}/files/{seq}")
    } else {
        format!("/api/conversations/{room_id}/files/{seq}/{idx}")
    }
}

fn format_time(raw: Option<&str>) -> String {
    raw.unwrap_or("")
        .replace('T', " ")
        .chars()
        .take(16)
        .collect()
}

pub(crate) fn build_relay_prompt_and_attachments(
    claimed: &ClaimedDispatch,
) -> (String, String, Vec<StageAttachmentInput>) {
    let mut messages = claimed.messages.clone();
    messages.sort_by_key(|m| m.seq);

    let selected_filter: Option<HashSet<String>> = claimed
        .dispatch
        .selected_attachments
        .as_ref()
        .map(|items| items.iter().map(|s| s.trim().to_owned()).collect());

    let mut all_atts: Vec<(u64, u32, String, String)> = Vec::new();
    let mut seen_keys = HashSet::new();
    for msg in messages.iter().chain(claimed.quoted_messages.iter()) {
        if let Some(file_name) = msg.file_name.as_deref().filter(|s| !s.trim().is_empty()) {
            let key = (msg.seq, 0);
            if seen_keys.insert(key) {
                all_atts.push((
                    msg.seq,
                    0,
                    file_name.trim().to_owned(),
                    msg.media_type.clone().unwrap_or_default(),
                ));
            }
        }
    }
    for att in &claimed.attachments {
        let key = (att.seq, att.idx);
        if seen_keys.insert(key) && !att.file_name.trim().is_empty() {
            all_atts.push((
                att.seq,
                att.idx,
                att.file_name.trim().to_owned(),
                att.media_type.clone().unwrap_or_default(),
            ));
        }
    }
    all_atts.sort_by_key(|(seq, idx, _, _)| (*seq, *idx));

    let active_seqs: HashSet<u64> = messages.iter().map(|m| m.seq).collect();
    let mut img_counter = 0usize;
    let mut file_counter = 0usize;
    let mut staged_inputs = Vec::new();
    let mut markers_by_seq: std::collections::HashMap<u64, Vec<String>> =
        std::collections::HashMap::new();

    for (seq, idx, file_name, media_type) in all_atts {
        let is_quote = !active_seqs.contains(&seq);
        if is_quote && !claimed.dispatch.include_quotes {
            continue;
        }
        let key = format!("{seq}:{idx}");
        if selected_filter
            .as_ref()
            .is_some_and(|filter| !filter.contains(&key))
        {
            continue;
        }
        if is_audio_or_video(&file_name, &media_type) || staged_inputs.len() >= MAX_ATTACHMENTS {
            continue;
        }
        let img = is_image(&file_name, &media_type);
        let marker = if is_quote {
            if img {
                "[引用图]".to_owned()
            } else {
                "[引用文件]".to_owned()
            }
        } else if img {
            img_counter += 1;
            format!("[图{img_counter}]")
        } else {
            file_counter += 1;
            format!("[文件{file_counter}]")
        };
        if !is_quote {
            let label = if img {
                marker.clone()
            } else {
                format!("{marker} {file_name}")
            };
            markers_by_seq.entry(seq).or_default().push(label);
        }
        staged_inputs.push(StageAttachmentInput {
            marker,
            file_name,
            path: chat_file_api_path(&claimed.dispatch.room_id, seq, idx),
        });
    }

    let subject = messages
        .iter()
        .find_map(|m| {
            m.body
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .map(|l| l.chars().take(48).collect::<String>())
        })
        .unwrap_or_else(|| {
            if staged_inputs.is_empty() {
                format!("WAO 聊天需求（{}）", claimed.room_title)
            } else {
                format!("WAO 聊天截图需求（{}）", claimed.room_title)
            }
        });

    let seq_text = messages
        .iter()
        .map(|m| m.seq.to_string())
        .collect::<Vec<_>>()
        .join(", ");
    let mut lines = vec![
        "【来自 WAO 聊天需求转交】".to_owned(),
        format!(
            "- 会话：{}（{}，roomId: {}，seq: {}）",
            claimed.room_title,
            if claimed.direct { "私聊" } else { "群聊" },
            claimed.dispatch.room_id,
            seq_text
        ),
    ];
    if messages.len() == 1 {
        let single = &messages[0];
        let time = format_time(single.created_at.as_deref());
        let suffix = if time.is_empty() {
            String::new()
        } else {
            format!(" · {time}")
        };
        lines.push(format!("- 发送人：{}{suffix}", single.author));
    }
    if let Some(inst) = claimed.instruction.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(format!("- 补充指令：{inst}"));
    }
    lines.push(String::new());
    lines.push("### 聊天原文".to_owned());
    for msg in &messages {
        if messages.len() > 1 {
            let time = format_time(msg.created_at.as_deref());
            let suffix = if time.is_empty() {
                String::new()
            } else {
                format!(" · {time}")
            };
            lines.push(format!("[{}] {}{suffix}", msg.seq, msg.author));
        }
        let mut content = msg.body.trim().to_owned();
        if let Some(markers) = markers_by_seq.get(&msg.seq) {
            if !markers.is_empty() {
                if !content.is_empty() {
                    content.push('\n');
                }
                content.push_str(&markers.join(" "));
            }
        }
        lines.push(if content.is_empty() {
            "（仅附件消息，请结合下方截图查看）".to_owned()
        } else {
            content
        });
        if messages.len() > 1 {
            lines.push(String::new());
        }
    }
    if claimed.dispatch.include_quotes {
        let quotes: Vec<&ClaimedMessage> = messages
            .iter()
            .filter(|m| m.reply_seq.is_some_and(|s| s > 0))
            .collect();
        if !quotes.is_empty() {
            lines.push(String::new());
            lines.push("### 引用上下文".to_owned());
            for msg in quotes {
                let author = msg.quote_author.as_deref().unwrap_or("原发送人");
                let text = msg
                    .quote
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .or_else(|| msg.quote_file_name.as_deref())
                    .unwrap_or("原消息");
                let img_tag = msg
                    .quote_file_name
                    .as_deref()
                    .is_some_and(|name| is_image(name, msg.quote_media_type.as_deref().unwrap_or("")))
                    .then_some(" [引用图]")
                    .unwrap_or("");
                lines.push(format!("> {author}：{text}{img_tag}"));
                let _ = msg.quote_file_idx;
            }
        }
    }
    (subject, lines.join("\n").trim_end().to_owned(), staged_inputs)
}

pub(crate) fn build_topic_turn_prompt_and_attachments(
    claimed: &ClaimedDispatch,
) -> (String, String, Vec<StageAttachmentInput>) {
    let mut messages = claimed.messages.clone();
    messages.sort_by_key(|m| m.seq);

    let mut all_atts: Vec<(u64, u32, String, String)> = Vec::new();
    let mut seen_keys = HashSet::new();
    for msg in messages.iter().chain(claimed.quoted_messages.iter()) {
        if let Some(file_name) = msg.file_name.as_deref().filter(|s| !s.trim().is_empty()) {
            let key = (msg.seq, 0);
            if seen_keys.insert(key) {
                all_atts.push((
                    msg.seq,
                    0,
                    file_name.trim().to_owned(),
                    msg.media_type.clone().unwrap_or_default(),
                ));
            }
        }
    }
    for att in &claimed.attachments {
        let key = (att.seq, att.idx);
        if seen_keys.insert(key) && !att.file_name.trim().is_empty() {
            all_atts.push((
                att.seq,
                att.idx,
                att.file_name.trim().to_owned(),
                att.media_type.clone().unwrap_or_default(),
            ));
        }
    }
    all_atts.sort_by_key(|(seq, idx, _, _)| (*seq, *idx));

    let active_seqs: HashSet<u64> = messages.iter().map(|m| m.seq).collect();
    let mut img_counter = 0usize;
    let mut file_counter = 0usize;
    let mut staged_inputs = Vec::new();
    let mut markers_by_seq: std::collections::HashMap<u64, Vec<String>> =
        std::collections::HashMap::new();

    for (seq, idx, file_name, media_type) in all_atts {
        let is_quote = !active_seqs.contains(&seq);
        if is_audio_or_video(&file_name, &media_type) || staged_inputs.len() >= MAX_ATTACHMENTS {
            continue;
        }
        let img = is_image(&file_name, &media_type);
        let marker = if is_quote {
            if img { "[引用图]".to_owned() } else { "[引用文件]".to_owned() }
        } else if img {
            img_counter += 1;
            format!("[图{img_counter}]")
        } else {
            file_counter += 1;
            format!("[文件{file_counter}]")
        };
        if !is_quote {
            let label = if img { marker.clone() } else { format!("{marker} {file_name}") };
            markers_by_seq.entry(seq).or_default().push(label);
        }
        staged_inputs.push(StageAttachmentInput {
            marker,
            file_name,
            path: chat_file_api_path(&claimed.dispatch.room_id, seq, idx),
        });
    }

    let topic_id = claimed
        .topic
        .as_ref()
        .map(|t| t.topic_id.as_str())
        .unwrap_or(claimed.dispatch.room_id.as_str());
    let topic_title = claimed
        .topic
        .as_ref()
        .map(|t| t.title.trim())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| claimed.room_title.trim());
    let subject: String = if topic_title.is_empty() {
        format!("WAO 话题（{topic_id}）")
    } else {
        topic_title.chars().take(60).collect()
    };
    let seq_text = messages
        .iter()
        .map(|m| m.seq.to_string())
        .collect::<Vec<_>>()
        .join(", ");

    let mut lines = vec![
        "【WAO 话题同步 · 双向模式】".to_owned(),
        format!("- topic_id: {topic_id}"),
        format!("- topic_title: {subject}"),
    ];
    if let Some(parent) = claimed
        .topic
        .as_ref()
        .and_then(|t| t.parent_room_title.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        lines.push(format!("- source: {parent}"));
    }
    lines.push(format!("- seq_range: {seq_text}"));
    if let Some(inst) = claimed
        .instruction
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        lines.push(format!("- 补充指令：{inst}"));
    }
    lines.push(format!(
        "> 回写约定：处理完毕、阶段性进展或需要主人拍板时，请调用 `wao_reply_topic(topic_id=\"{topic_id}\", body=..., status=\"open|needs_user|resolved\")` 直接回写到该 WAO 话题；无需调用 `orca orchestration reply`。"
    ));
    lines.push(String::new());
    lines.push("### 本轮新增消息".to_owned());
    for msg in &messages {
        let time = format_time(msg.created_at.as_deref());
        let suffix = if time.is_empty() { String::new() } else { format!(" · {time}") };
        lines.push(format!("[{}] {}{suffix}", msg.seq, msg.author));
        let mut content = msg.body.trim().to_owned();
        if let Some(markers) = markers_by_seq.get(&msg.seq) {
            if !markers.is_empty() {
                if !content.is_empty() {
                    content.push('\n');
                }
                content.push_str(&markers.join(" "));
            }
        }
        lines.push(if content.is_empty() {
            "（仅附件消息，请结合下方截图查看）".to_owned()
        } else {
            content
        });
        lines.push(String::new());
    }
    (subject, lines.join("\n").trim_end().to_owned(), staged_inputs)
}

fn load_or_create_device_id(home: &Path) -> String {
    let dir = home.join("Library/Application Support/WAO");
    let path = dir.join("orca-relay-device-id");
    if let Ok(raw) = fs::read_to_string(&path) {
        let trimmed = raw.trim();
        if (8..=64).contains(&trimmed.len())
            && trimmed
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return trimmed.to_owned();
        }
    }
    let token = random().unwrap_or_else(|_| format!("{:x}", std::process::id()));
    let id = format!("mac_{}", &token[..token.len().min(32)]);
    if fs::create_dir_all(&dir).is_ok() {
        let _ = fs::set_permissions(&dir, fs::Permissions::from_mode(0o700));
        if fs::write(&path, &id).is_ok() {
            let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
        }
    }
    id
}

fn device_label() -> String {
    let mut buf = [0u8; 256];
    let ok = unsafe { libc::gethostname(buf.as_mut_ptr() as *mut libc::c_char, buf.len() - 1) };
    if ok != 0 {
        return "Mac".to_owned();
    }
    let name = unsafe { CStr::from_ptr(buf.as_ptr() as *const libc::c_char) }
        .to_string_lossy()
        .trim()
        .trim_end_matches(".local")
        .chars()
        .take(80)
        .collect::<String>();
    if name.is_empty() {
        "Mac".to_owned()
    } else {
        name
    }
}

fn refresh_cache_from_monitor(app: &tauri::AppHandle, cache: &mut LocalBotCache) -> bool {
    let Some(snap) = orca_monitor::cached_relay_snapshot(app) else {
        return false;
    };
    cache.installed = snap.installed;
    cache.running = snap.running;
    cache.bots = sanitize_bots_for_heartbeat(
        &snap
            .bots
            .into_iter()
            .map(|b| RelayBot {
                id: b.id,
                name: b.name,
                agent: b.agent,
                paused: b.paused,
                specialty: b.specialty,
                has_home_chat: b.has_home_chat,
            })
            .collect::<Vec<_>>(),
    );
    cache.fetched_at = Some(Instant::now());
    true
}

fn refresh_cache_from_cli(home: &Path, cache: &mut LocalBotCache) {
    let status = orca_bridge::orca_status_and_bots(home);
    cache.installed = status["installed"].as_bool() == Some(true);
    cache.running = status["running"].as_bool() == Some(true);
    let parsed: Vec<RelayBot> = status["bots"]
        .as_array()
        .map(|items| {
            items
                .iter()
                .filter_map(|b| {
                    Some(RelayBot {
                        id: b["id"].as_str()?.to_owned(),
                        name: b["name"].as_str()?.to_owned(),
                        agent: b["agent"].as_str().unwrap_or("").to_owned(),
                        paused: b["paused"].as_bool() == Some(true),
                        specialty: b["specialty"].as_str().unwrap_or("").to_owned(),
                        has_home_chat: b["hasHomeChat"].as_bool() == Some(true),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    cache.bots = sanitize_bots_for_heartbeat(&parsed);
    cache.fetched_at = Some(Instant::now());
}

fn send_heartbeat(
    client: &Client,
    device_id: &str,
    label: &str,
    cache: &LocalBotCache,
) -> Option<u64> {
    let payload = json!({
        "deviceId": device_id,
        "deviceLabel": label,
        "platform": "macos",
        "appVersion": env!("CARGO_PKG_VERSION"),
        "orcaInstalled": cache.installed,
        "orcaRunning": cache.running,
        "bots": cache.bots,
    });
    let resp = client
        .put(format!("{HOST}/orca/nodes/heartbeat"))
        .json(&payload)
        .timeout(HTTP_TIMEOUT)
        .send()
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().ok()?;
    if body["code"].as_i64() != Some(0) {
        return None;
    }
    body["data"]["pendingDispatchCount"].as_u64()
}

fn claim_dispatch(client: &Client, device_id: &str, bots: &[RelayBot]) -> Option<ClaimedDispatch> {
    let available: Vec<&str> = bots
        .iter()
        .filter(|b| !b.paused)
        .map(|b| b.id.as_str())
        .collect();
    let resp = client
        .post(format!("{HOST}/orca/dispatches/claim"))
        .json(&json!({
            "deviceId": device_id,
            "orcaRunning": true,
            "availableBotIds": available,
        }))
        .timeout(HTTP_TIMEOUT)
        .send()
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body: Value = resp.json().ok()?;
    if body["code"].as_i64() != Some(0) || body["data"].is_null() {
        return None;
    }
    serde_json::from_value(body["data"].clone()).ok()
}

fn report_complete(
    client: &Client,
    device_id: &str,
    dispatch_id: &str,
    lease_token: &str,
    succeeded: bool,
    error_code: Option<&str>,
    error_message: Option<&str>,
    result_chat_id: Option<&str>,
) {
    let safe_msg = error_message.map(|m| m.chars().take(MAX_ERROR_CHARS).collect::<String>());
    let _ = client
        .post(format!("{HOST}/orca/dispatches/{dispatch_id}/complete"))
        .json(&json!({
            "deviceId": device_id,
            "leaseToken": lease_token,
            "succeeded": succeeded,
            "errorCode": error_code,
            "errorMessage": safe_msg,
            "resultChatId": result_chat_id,
        }))
        .timeout(HTTP_TIMEOUT)
        .send();
}

fn execute_claimed(
    app: &tauri::AppHandle,
    home: &Path,
    client: &Client,
    device_id: &str,
    claimed: ClaimedDispatch,
) {
    let dispatch_id = claimed.dispatch.id.clone();
    let lease_token = claimed.lease_token.clone();
    let is_topic_turn = claimed.dispatch.dispatch_kind == "topic_turn";
    let target_chat_id = claimed
        .topic
        .as_ref()
        .and_then(|t| t.orca_chat_id.clone())
        .or_else(|| claimed.dispatch.target_chat_id.clone());

    let Some(exe) = orca_bridge::resolve_orca_executable(home) else {
        report_complete(
            client,
            device_id,
            &dispatch_id,
            &lease_token,
            false,
            Some("ORCA_OFFLINE"),
            Some("未检测到本机 Orca CLI"),
            None,
        );
        return;
    };
    let (subject, body, attachments) = if is_topic_turn {
        build_topic_turn_prompt_and_attachments(&claimed)
    } else {
        build_relay_prompt_and_attachments(&claimed)
    };
    let handoff_id = orca_bridge::generate_handoff_id()
        .unwrap_or_else(|_| format!("wao_{}", &dispatch_id[..dispatch_id.len().min(24)]));
    let staged = match orca_bridge::stage_chat_files_for_orca(app, "main", home, &handoff_id, &attachments) {
        Ok(items) => items,
        Err(err) => {
            report_complete(
                client,
                device_id,
                &dispatch_id,
                &lease_token,
                false,
                Some("ATTACHMENT_FAILED"),
                Some(&err.to_string()),
                None,
            );
            return;
        }
    };
    let include_one_way = !is_topic_turn && claimed.dispatch.mode == "new_chat";
    let prompt = orca_bridge::build_final_prompt(&body, &staged, include_one_way);
    let mut req = DeliverRequest {
        bot_id: claimed.dispatch.bot_id,
        bot_name: claimed.dispatch.bot_name,
        mode: claimed.dispatch.mode,
        dispatch_kind: claimed.dispatch.dispatch_kind,
        target_chat_id,
        subject,
        prompt,
        retry_request_id: None,
    };
    let mut result = orca_bridge::deliver_to_orca(&exe, home, &req);
    if let Ok(ref resp) = result {
        if resp["ok"].as_bool() != Some(true) && resp["retryable"].as_bool() == Some(true) {
            if let Some(rid) = resp["retryRequestId"]
                .as_str()
                .filter(|id| orca_bridge::is_valid_uuid(id))
            {
                req.retry_request_id = Some(rid.to_owned());
                result = orca_bridge::deliver_to_orca(&exe, home, &req);
            }
        }
    }
    match result {
        Ok(resp) if resp["ok"].as_bool() == Some(true) => {
            let result_chat_id = resp["chatId"].as_str();
            report_complete(
                client,
                device_id,
                &dispatch_id,
                &lease_token,
                true,
                None,
                None,
                result_chat_id,
            );
        }
        Ok(resp) => {
            let msg = resp["error"].as_str().unwrap_or("发送到本机 Orca 失败");
            let code = if msg.contains("超时") {
                "CLI_TIMEOUT"
            } else if msg.contains("暂停") || msg.contains("paused") {
                "BOT_PAUSED"
            } else {
                "DELIVERY_FAILED"
            };
            report_complete(
                client,
                device_id,
                &dispatch_id,
                &lease_token,
                false,
                Some(code),
                Some(msg),
                None,
            );
        }
        Err(err) => {
            report_complete(
                client,
                device_id,
                &dispatch_id,
                &lease_token,
                false,
                Some("ORCA_OFFLINE"),
                Some(&err.to_string()),
                None,
            );
        }
    }
}

#[derive(Default)]
pub(crate) struct RelayWakeup {
    notified: Mutex<bool>,
    cv: Condvar,
}

impl RelayWakeup {
    pub(crate) fn notify(&self) {
        if let Ok(mut guard) = self.notified.lock() {
            *guard = true;
            self.cv.notify_all();
        }
    }

    pub(crate) fn wait_for(&self, timeout: Duration) -> bool {
        let Ok(mut guard) = self.notified.lock() else {
            thread::sleep(timeout);
            return false;
        };
        if *guard {
            *guard = false;
            return true;
        }
        let Ok((mut next, _)) = self.cv.wait_timeout(guard, timeout) else {
            return false;
        };
        let woken = *next;
        *next = false;
        woken
    }
}

fn spawn_sse_wakeup_listener(state: State, wakeup: Arc<RelayWakeup>) {
    let _ = thread::Builder::new()
        .name("wao-orca-relay-sse".into())
        .spawn(move || loop {
            let Some(client) = state.http_session().and_then(|s| s.client) else {
                thread::sleep(Duration::from_secs(NO_SESSION_SLEEP_SECS));
                continue;
            };
            let resp = client
                .get(format!("{HOST}/conversations/events"))
                .header("Accept", "text/event-stream")
                .timeout(Duration::from_secs(75))
                .send();
            let Ok(resp) = resp else {
                thread::sleep(Duration::from_secs(10));
                continue;
            };
            if !resp.status().is_success() {
                thread::sleep(Duration::from_secs(15));
                continue;
            }
            let mut reader = BufReader::new(resp);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        let trimmed = line.trim();
                        if trimmed == "event:orca_dispatch_queued"
                            || trimmed == "event: orca_dispatch_queued"
                        {
                            wakeup.notify();
                        }
                    }
                }
            }
            thread::sleep(Duration::from_secs(2));
        });
}

pub(super) fn start(app: tauri::AppHandle, home: PathBuf, state: State) {
    let device_id = load_or_create_device_id(&home);
    let label = device_label();
    let wakeup = Arc::new(RelayWakeup::default());
    spawn_sse_wakeup_listener(state.clone(), Arc::clone(&wakeup));
    let _ = thread::Builder::new()
        .name("wao-orca-relay".into())
        .spawn(move || {
            let mut cache = LocalBotCache::default();
            let mut has_pending = false;
            loop {
                let Some(client) = state.http_session().and_then(|s| s.client) else {
                    has_pending = false;
                    let _ = wakeup.wait_for(Duration::from_secs(NO_SESSION_SLEEP_SECS));
                    continue;
                };
                let idle = orca_monitor::desktop_idle_seconds();
                let cache_age = cache.fetched_at.map(|t| t.elapsed().as_secs());
                if !has_pending {
                    let _ = refresh_cache_from_monitor(&app, &mut cache);
                }
                let decision = decide_heartbeat_poll(
                    idle,
                    has_pending,
                    cache.fetched_at.is_some(),
                    cache_age,
                );
                if decision.allow_cli_refresh {
                    refresh_cache_from_cli(&home, &mut cache);
                }
                let Some(pending) = send_heartbeat(&client, &device_id, &label, &cache) else {
                    let _ = wakeup.wait_for(Duration::from_secs(ERROR_BACKOFF_SECS));
                    continue;
                };
                if should_spawn_cli_for_tick(pending, false) && cache.running {
                    if let Some(claimed) = claim_dispatch(&client, &device_id, &cache.bots) {
                        execute_claimed(&app, &home, &client, &device_id, claimed);
                        has_pending = pending > 1;
                        continue;
                    }
                }
                has_pending = pending > 0;
                let _ = wakeup.wait_for(Duration::from_secs(decision.interval_secs));
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locked_screen_keeps_http_heartbeat_and_spawns_zero_cli_without_tasks() {
        let locked_cached = decide_heartbeat_poll(-1, false, true, Some(999));
        assert!(locked_cached.should_poll_http);
        assert!((10..=15).contains(&locked_cached.interval_secs));
        assert!(!locked_cached.allow_cli_refresh);
        assert!(!should_spawn_cli_for_tick(0, locked_cached.allow_cli_refresh));

        let active_fresh = decide_heartbeat_poll(10, false, true, Some(30));
        assert!(active_fresh.should_poll_http);
        assert_eq!(active_fresh.interval_secs, ACTIVE_POLL_SECS);
        assert!(!active_fresh.allow_cli_refresh);
        assert!(!should_spawn_cli_for_tick(0, active_fresh.allow_cli_refresh));

        let pending = decide_heartbeat_poll(-1, true, true, Some(999));
        assert!(pending.should_poll_http);
        assert_eq!(pending.interval_secs, PENDING_POLL_SECS);
        assert!(!pending.allow_cli_refresh);
        assert!(should_spawn_cli_for_tick(1, pending.allow_cli_refresh));

        let cold_start = decide_heartbeat_poll(-1, false, false, None);
        assert!(cold_start.allow_cli_refresh);
    }

    #[test]
    fn sanitizes_bots_json_fields_and_drops_invalid_ids() {
        let raw = vec![
            RelayBot {
                id: "access-request".to_owned(),
                name: "Bad".to_owned(),
                agent: "agy".to_owned(),
                paused: false,
                specialty: String::new(),
                has_home_chat: false,
            },
            RelayBot {
                id: "../evil".to_owned(),
                name: "Bad".to_owned(),
                agent: "agy".to_owned(),
                paused: false,
                specialty: String::new(),
                has_home_chat: false,
            },
            RelayBot {
                id: "bot_dev_1".to_owned(),
                name: "研发负责人 https://secret.test /Users/alice/code".to_owned(),
                agent: "antigravity".to_owned(),
                paused: false,
                specialty: "orcawh_secret sk-12345 负责核心功能".to_owned(),
                has_home_chat: true,
            },
        ];
        let clean = sanitize_bots_for_heartbeat(&raw);
        assert_eq!(clean.len(), 1);
        assert_eq!(clean[0].id, "bot_dev_1");
        assert_eq!(clean[0].name, "研发负责人");
        assert_eq!(clean[0].specialty, "负责核心功能");
        assert!(clean[0].has_home_chat);
    }

    #[test]
    fn builds_relay_prompt_and_filters_attachments_correctly() {
        let claimed = ClaimedDispatch {
            dispatch: ClaimedDispatchMeta {
                id: "0123456789abcdef0123456789abcdef".to_owned(),
                bot_id: "bot_dev_1".to_owned(),
                bot_name: "研发负责人".to_owned(),
                mode: "home".to_owned(),
                room_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
                include_quotes: true,
                selected_attachments: Some(vec!["2:0".to_owned(), "3:1".to_owned(), "1:0".to_owned()]),
                dispatch_kind: "handoff".to_owned(),
                target_chat_id: None,
            },
            lease_token: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".to_owned(),
            instruction: Some("先出方案".to_owned()),
            room_title: "小雨".to_owned(),
            direct: true,
            messages: vec![
                ClaimedMessage {
                    seq: 3,
                    author: "小雨".to_owned(),
                    body: "补图".to_owned(),
                    reply_seq: None,
                    quote: None,
                    quote_author: None,
                    quote_file_name: None,
                    quote_media_type: None,
                    quote_file_idx: None,
                    file_name: None,
                    media_type: None,
                    created_at: Some("2026-12-19T22:10:00".to_owned()),
                },
                ClaimedMessage {
                    seq: 2,
                    author: "阿林".to_owned(),
                    body: "做多选".to_owned(),
                    reply_seq: Some(1),
                    quote: Some("原需求".to_owned()),
                    quote_author: Some("小雨".to_owned()),
                    quote_file_name: Some("ref.png".to_owned()),
                    quote_media_type: Some("image/png".to_owned()),
                    quote_file_idx: Some(0),
                    file_name: Some("shot1.png".to_owned()),
                    media_type: Some("image/png".to_owned()),
                    created_at: Some("2026-12-19T22:09:00".to_owned()),
                },
            ],
            attachments: vec![
                ClaimedAttachment {
                    seq: 3,
                    idx: 1,
                    file_name: "clip.mp4".to_owned(),
                    media_type: Some("video/mp4".to_owned()),
                },
                ClaimedAttachment {
                    seq: 3,
                    idx: 2,
                    file_name: "excluded.png".to_owned(),
                    media_type: Some("image/png".to_owned()),
                },
            ],
            quoted_messages: vec![ClaimedMessage {
                seq: 1,
                author: "小雨".to_owned(),
                body: "原需求".to_owned(),
                reply_seq: None,
                quote: None,
                quote_author: None,
                quote_file_name: None,
                quote_media_type: None,
                quote_file_idx: None,
                file_name: Some("ref.png".to_owned()),
                media_type: Some("image/png".to_owned()),
                created_at: Some("2026-12-19T22:00:00".to_owned()),
            }],
            topic: None,
        };

        let (subject, body, atts) = build_relay_prompt_and_attachments(&claimed);
        assert_eq!(subject, "做多选");
        assert!(body.contains("seq: 2, 3"));
        assert!(body.contains("补充指令：先出方案"));
        assert!(body.contains("### 引用上下文"));
        assert_eq!(atts.len(), 2);
        assert_eq!(atts[0].marker, "[引用图]");
        assert_eq!(
            atts[0].path,
            "/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/1"
        );
        assert_eq!(atts[1].marker, "[图1]");
        assert_eq!(
            atts[1].path,
            "/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/2"
        );
    }

    #[test]
    fn builds_bidirectional_topic_turn_prompt_without_one_way_note() {
        let claimed = ClaimedDispatch {
            dispatch: ClaimedDispatchMeta {
                id: "11111111111111111111111111111111".to_owned(),
                bot_id: "bot_wao_1".to_owned(),
                bot_name: "WAO负责人".to_owned(),
                mode: "new_chat".to_owned(),
                room_id: "cccccccccccccccccccccccccccccccc".to_owned(),
                include_quotes: true,
                selected_attachments: None,
                dispatch_kind: "topic_turn".to_owned(),
                target_chat_id: Some("640f5d34-70da-42ad-9ddb-f0c4e1d61911".to_owned()),
            },
            lease_token: "dddddddddddddddddddddddddddddddd".to_owned(),
            instruction: Some("结合刚才讨论继续".to_owned()),
            room_title: "排查待办同步".to_owned(),
            direct: false,
            messages: vec![ClaimedMessage {
                seq: 4,
                author: "娃弟".to_owned(),
                body: "把截图也一起看下".to_owned(),
                reply_seq: None,
                quote: None,
                quote_author: None,
                quote_file_name: None,
                quote_media_type: None,
                quote_file_idx: None,
                file_name: Some("ui.png".to_owned()),
                media_type: Some("image/png".to_owned()),
                created_at: Some("2026-12-20T21:45:00".to_owned()),
            }],
            attachments: vec![],
            quoted_messages: vec![],
            topic: Some(ClaimedTopicContext {
                topic_id: "cccccccccccccccccccccccccccccccc".to_owned(),
                title: "排查待办同步".to_owned(),
                parent_room_id: Some("eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee".to_owned()),
                parent_room_title: Some("娃哥".to_owned()),
                status: Some("open".to_owned()),
                trigger_policy: Some("owner_only".to_owned()),
                orca_chat_id: Some("640f5d34-70da-42ad-9ddb-f0c4e1d61911".to_owned()),
            }),
        };

        let (subject, body, atts) = build_topic_turn_prompt_and_attachments(&claimed);
        assert_eq!(subject, "排查待办同步");
        assert!(body.contains("【WAO 话题同步 · 双向模式】"));
        assert!(body.contains("topic_id: cccccccccccccccccccccccccccccccc"));
        assert!(body.contains("source: 娃哥"));
        assert!(body.contains("wao_reply_topic"));
        assert!(!body.contains("单向转交"));
        assert_eq!(atts.len(), 1);
        assert_eq!(atts[0].marker, "[图1]");
    }

    #[test]
    fn relay_wakeup_interrupts_wait_immediately() {
        let wakeup = Arc::new(RelayWakeup::default());
        let bg = Arc::clone(&wakeup);
        let handle = thread::spawn(move || {
            thread::sleep(Duration::from_millis(25));
            bg.notify();
        });
        let started = Instant::now();
        assert!(wakeup.wait_for(Duration::from_secs(5)));
        assert!(started.elapsed() < Duration::from_secs(1));
        handle.join().unwrap();
    }
}
