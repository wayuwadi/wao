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
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClaimedMessage {
    pub(crate) seq: u64,
    pub(crate) author: String,
    pub(crate) body: String,
    #[serde(default)]
    pub(crate) rich_body: Option<String>,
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

#[derive(Debug, Clone)]
struct StagedMsgAttachment {
    idx: u32,
    marker: String,
    list_label: String,
}

fn decode_html_entities(input: &str) -> String {
    if !input.contains('&') {
        return input.to_owned();
    }
    let bytes = input.as_bytes();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(rel_semi) = bytes[i + 1..].iter().position(|&b| b == b';') {
                let entity = &input[i + 1..i + 1 + rel_semi];
                let decoded = match entity {
                    "amp" => Some("&".to_owned()),
                    "lt" => Some("<".to_owned()),
                    "gt" => Some(">".to_owned()),
                    "quot" => Some("\"".to_owned()),
                    "apos" => Some("'".to_owned()),
                    "nbsp" => Some(" ".to_owned()),
                    _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                        u32::from_str_radix(&entity[2..], 16)
                            .ok()
                            .filter(|&cp| cp > 0)
                            .and_then(char::from_u32)
                            .map(|ch| ch.to_string())
                    }
                    _ if entity.starts_with('#') => entity[1..]
                        .parse::<u32>()
                        .ok()
                        .filter(|&cp| cp > 0)
                        .and_then(char::from_u32)
                        .map(|ch| ch.to_string()),
                    _ => None,
                };
                if let Some(repl) = decoded {
                    out.push_str(&repl);
                    i += rel_semi + 2;
                    continue;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// 匹配 `[图片 #N]` 占位（与前端 `chatMessageSegments.ts` 中 `IMAGE_PLACEHOLDER_STRIP_RE` 对齐）。
/// 返回 `(匹配字节起止区间, 解析出的 1-based 编号字符串)`。
fn match_image_placeholder_at(input: &str, start: usize) -> Option<(usize, &str)> {
    const PREFIX: &str = "[图片";
    let rest = input.get(start..)?;
    if !rest.starts_with(PREFIX) {
        return None;
    }
    let mut pos = start + PREFIX.len();
    let bytes = input.as_bytes();
    while pos < bytes.len() && (bytes[pos] == b' ' || bytes[pos] == b'\t') {
        pos += 1;
    }
    if pos >= bytes.len() || bytes[pos] != b'#' {
        return None;
    }
    pos += 1;
    let digits_start = pos;
    while pos < bytes.len() && bytes[pos].is_ascii_digit() {
        pos += 1;
    }
    if pos == digits_start || pos >= bytes.len() || bytes[pos] != b']' {
        return None;
    }
    Some((pos + 1, &input[digits_start..pos]))
}

fn strip_image_placeholders(text: &str) -> String {
    if !text.contains("[图片") {
        return text.trim().to_owned();
    }
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < bytes.len() {
        let mut probe = i;
        while probe < bytes.len() && (bytes[probe] == b' ' || bytes[probe] == b'\t') {
            probe += 1;
        }
        if let Some((mut end, _)) = match_image_placeholder_at(text, probe) {
            while end < bytes.len() && (bytes[end] == b' ' || bytes[end] == b'\t') {
                end += 1;
            }
            out.push(' ');
            i = end;
            continue;
        }
        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    let mut lines = Vec::new();
    for line in out.split('\n') {
        let mut collapsed = String::with_capacity(line.len());
        let mut in_space = false;
        for ch in line.chars() {
            if ch == ' ' || ch == '\t' {
                if !in_space {
                    collapsed.push(' ');
                    in_space = true;
                }
            } else {
                collapsed.push(ch);
                in_space = false;
            }
        }
        lines.push(collapsed.trim().to_owned());
    }
    lines.join("\n").trim().to_owned()
}

/// 在 HTML 字符串中从 `<` 之后查找闭合 `>`，跟踪单/双引号状态以兼容属性内 `>`。
fn find_tag_end(bytes: &[u8], start_after_lt: usize) -> Option<usize> {
    let mut i = start_after_lt;
    let mut quote: Option<u8> = None;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = quote {
            if b == q {
                quote = None;
            }
        } else if b == b'"' || b == b'\'' {
            quote = Some(b);
        } else if b == b'>' {
            return Some(i);
        }
        i += 1;
    }
    None
}

fn parse_html_tag(raw_inside: &str) -> (bool, bool, String, Vec<(String, Option<String>)>) {
    let trimmed = raw_inside.trim();
    if trimmed.is_empty() {
        return (false, false, String::new(), Vec::new());
    }
    let (is_closing, mut s) = if let Some(rest) = trimmed.strip_prefix('/') {
        (true, rest.trim_start())
    } else {
        (false, trimmed)
    };
    let is_self_closing = !is_closing && s.ends_with('/');
    if is_self_closing {
        s = s[..s.len() - 1].trim_end();
    }
    let name_end = s
        .find(|c: char| c.is_ascii_whitespace() || c == '/')
        .unwrap_or(s.len());
    let tag_name = s[..name_end].to_ascii_lowercase();
    let mut attrs = Vec::new();
    if !is_closing && name_end < s.len() {
        let rest = &s[name_end..];
        let bytes = rest.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let attr_start = i;
            while i < bytes.len()
                && !bytes[i].is_ascii_whitespace()
                && bytes[i] != b'='
                && bytes[i] != b'/'
            {
                i += 1;
            }
            if i == attr_start {
                i += 1;
                continue;
            }
            let attr_name = rest[attr_start..i].to_ascii_lowercase();
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            let val = if i < bytes.len() && bytes[i] == b'=' {
                i += 1;
                while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                    let q = bytes[i];
                    i += 1;
                    let v_start = i;
                    while i < bytes.len() && bytes[i] != q {
                        i += 1;
                    }
                    let decoded = decode_html_entities(&rest[v_start..i]);
                    if i < bytes.len() {
                        i += 1;
                    }
                    Some(decoded)
                } else {
                    let v_start = i;
                    while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                        i += 1;
                    }
                    Some(decode_html_entities(&rest[v_start..i]))
                }
            } else {
                None
            };
            attrs.push((attr_name, val));
        }
    }
    (is_closing, is_self_closing, tag_name, attrs)
}

fn find_attr<'a>(attrs: &'a [(String, Option<String>)], name: &str) -> Option<Option<&'a str>> {
    attrs
        .iter()
        .find(|(k, _)| k == name)
        .map(|(_, v)| v.as_deref())
}

fn is_block_tag(tag: &str) -> bool {
    matches!(
        tag,
        "p" | "div" | "li" | "blockquote" | "pre" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "tr"
    )
}

fn has_rich_inline_attachment(rich_body: Option<&str>) -> bool {
    let Some(html) = rich_body else {
        return false;
    };
    if !html.to_ascii_lowercase().contains("data-chat-attachment") {
        return false;
    }
    let bytes = html.as_bytes();
    let mut i = 0;
    let mut skip_raw: Option<&'static str> = None;
    while i < bytes.len() {
        if bytes[i] != b'<' {
            i += 1;
            continue;
        }
        if html[i..].starts_with("<!--") {
            if let Some(rel) = html[i + 4..].find("-->") {
                i += 4 + rel + 3;
                continue;
            }
            break;
        }
        let Some(end) = find_tag_end(bytes, i + 1) else {
            break;
        };
        let (is_closing, is_self_closing, tag, attrs) = parse_html_tag(&html[i + 1..end]);
        i = end + 1;
        if let Some(raw_tag) = skip_raw {
            if is_closing && tag == raw_tag {
                skip_raw = None;
            }
            continue;
        }
        if !is_closing && !is_self_closing && (tag == "script" || tag == "style") {
            skip_raw = Some(if tag == "script" { "script" } else { "style" });
            continue;
        }
        if !is_closing && find_attr(&attrs, "data-chat-attachment").is_some() {
            return true;
        }
    }
    false
}

fn push_inline_marker(out: &mut String, marker: &str) {
    if let Some(last) = out.chars().last() {
        if !last.is_whitespace() {
            out.push(' ');
        }
    }
    out.push_str(marker);
}

fn push_block_newline(out: &mut String) {
    while out.ends_with(' ') || out.ends_with('\t') {
        out.pop();
    }
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
}

fn push_decoded_text(
    out: &mut String,
    raw: &str,
    last_was_marker: &mut bool,
    skip_leading_space: &mut bool,
) {
    let decoded = decode_html_entities(raw);
    for ch in decoded.chars() {
        if *skip_leading_space {
            if ch == ' ' || ch == '\t' {
                if out.is_empty() || out.ends_with(' ') || out.ends_with('\t') || out.ends_with('\n')
                {
                    *skip_leading_space = false;
                    continue;
                }
            }
            *skip_leading_space = false;
        }
        if *last_was_marker {
            if !ch.is_whitespace() {
                out.push(' ');
            }
            *last_was_marker = false;
        }
        out.push(ch);
    }
}

fn normalize_relay_text(raw: &str) -> String {
    let mut lines = Vec::new();
    let mut empty_run = 0usize;
    for line in raw.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        let trimmed_end = line.trim_end_matches(|c| c == ' ' || c == '\t');
        if trimmed_end.trim().is_empty() {
            if lines.is_empty() {
                continue;
            }
            empty_run += 1;
            if empty_run <= 1 {
                lines.push(String::new());
            }
        } else {
            empty_run = 0;
            lines.push(trimmed_end.to_owned());
        }
    }
    while lines.last().is_some_and(|l| l.is_empty()) {
        lines.pop();
    }
    lines.join("\n").trim().to_owned()
}

fn render_rich_body_for_relay(
    rich_body: &str,
    staged_by_idx: &std::collections::HashMap<u32, &StagedMsgAttachment>,
    used_indices: &mut HashSet<u32>,
) -> String {
    let bytes = rich_body.as_bytes();
    let mut out = String::with_capacity(rich_body.len());
    let mut i = 0;
    let mut skip_raw: Option<&'static str> = None;
    let mut skip_attachment_span_depth = 0usize;
    let mut span_emoji_stack: Vec<Option<(usize, String)>> = Vec::new();
    let mut last_was_marker = false;
    let mut skip_leading_space = false;

    while i < bytes.len() {
        if bytes[i] == b'<' {
            if rich_body[i..].starts_with("<!--") {
                if let Some(rel) = rich_body[i + 4..].find("-->") {
                    i += 4 + rel + 3;
                    continue;
                }
                break;
            }
            if let Some(end) = find_tag_end(bytes, i + 1) {
                let (is_closing, is_self_closing, tag, attrs) =
                    parse_html_tag(&rich_body[i + 1..end]);
                i = end + 1;

                if let Some(raw_tag) = skip_raw {
                    if is_closing && tag == raw_tag {
                        skip_raw = None;
                    }
                    continue;
                }

                if skip_attachment_span_depth > 0 {
                    if tag == "span" {
                        if is_closing {
                            skip_attachment_span_depth -= 1;
                        } else if !is_self_closing {
                            skip_attachment_span_depth += 1;
                        }
                    }
                    continue;
                }

                if !is_closing && !is_self_closing && (tag == "script" || tag == "style") {
                    skip_raw = Some(if tag == "script" { "script" } else { "style" });
                    continue;
                }

                if !is_closing {
                    if let Some(raw_idx_opt) = find_attr(&attrs, "data-chat-attachment") {
                        let parsed_idx = raw_idx_opt
                            .map(str::trim)
                            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
                            .and_then(|s| s.parse::<u32>().ok());
                        if let Some(idx) = parsed_idx {
                            if let Some(att) = staged_by_idx.get(&idx) {
                                if used_indices.insert(idx) {
                                    if skip_leading_space {
                                        skip_leading_space = false;
                                    }
                                    push_inline_marker(&mut out, &att.list_label);
                                    last_was_marker = true;
                                } else {
                                    skip_leading_space = true;
                                }
                            } else {
                                skip_leading_space = true;
                            }
                        } else {
                            skip_leading_space = true;
                        }
                        if tag == "span" && !is_self_closing {
                            skip_attachment_span_depth = 1;
                        }
                        continue;
                    }
                }

                if tag == "br" {
                    last_was_marker = false;
                    skip_leading_space = false;
                    while out.ends_with(' ') || out.ends_with('\t') {
                        out.pop();
                    }
                    out.push('\n');
                    continue;
                }

                if tag == "span" {
                    if !is_closing && !is_self_closing {
                        if find_attr(&attrs, "data-chat-emoji").is_some() {
                            let label = find_attr(&attrs, "aria-label")
                                .flatten()
                                .map(str::trim)
                                .unwrap_or("")
                                .to_owned();
                            span_emoji_stack.push(Some((out.len(), label)));
                        } else {
                            span_emoji_stack.push(None);
                        }
                    } else if is_closing {
                        if let Some(Some((start_len, label))) = span_emoji_stack.pop() {
                            if out[start_len..].trim().is_empty() && !label.is_empty() {
                                if last_was_marker {
                                    out.push(' ');
                                    last_was_marker = false;
                                }
                                out.push('[');
                                out.push_str(&label);
                                out.push(']');
                            }
                        }
                    }
                    continue;
                }

                if is_block_tag(&tag) {
                    last_was_marker = false;
                    skip_leading_space = false;
                    push_block_newline(&mut out);
                }
                continue;
            }
        }

        if skip_raw.is_some() || skip_attachment_span_depth > 0 {
            let ch = rich_body[i..].chars().next().unwrap();
            i += ch.len_utf8();
            continue;
        }

        let next_lt = rich_body[i..].find('<').map(|rel| i + rel).unwrap_or(bytes.len());
        let chunk_end = if next_lt == i {
            i + rich_body[i..].chars().next().unwrap().len_utf8()
        } else {
            next_lt
        };
        push_decoded_text(
            &mut out,
            &rich_body[i..chunk_end],
            &mut last_was_marker,
            &mut skip_leading_space,
        );
        i = chunk_end;
    }

    normalize_relay_text(&out)
}

fn replace_body_image_placeholders(
    body: &str,
    msg_image_indices: &[u32],
    staged_by_idx: &std::collections::HashMap<u32, &StagedMsgAttachment>,
    used_indices: &mut HashSet<u32>,
) -> String {
    let trimmed = body.trim();
    if trimmed.is_empty() || msg_image_indices.is_empty() || !trimmed.contains("[图片") {
        return trimmed.to_owned();
    }
    let bytes = trimmed.as_bytes();
    let mut out = String::with_capacity(trimmed.len());
    let mut i = 0;
    let mut skip_leading_space = false;
    let mut last_was_marker = false;

    while i < bytes.len() {
        if let Some((end, digits)) = match_image_placeholder_at(trimmed, i) {
            let num = digits.parse::<usize>().ok().unwrap_or(0);
            if num >= 1 && num <= msg_image_indices.len() {
                let idx = msg_image_indices[num - 1];
                if let Some(att) = staged_by_idx.get(&idx) {
                    used_indices.insert(idx);
                    skip_leading_space = false;
                    push_inline_marker(&mut out, &att.marker);
                    last_was_marker = true;
                } else {
                    if out.ends_with(' ') || out.ends_with('\t') {
                        out.pop();
                    }
                    skip_leading_space = true;
                }
                i = end;
                continue;
            }
            if skip_leading_space {
                skip_leading_space = false;
            }
            if last_was_marker {
                out.push(' ');
                last_was_marker = false;
            }
            out.push_str(&trimmed[i..end]);
            i = end;
            continue;
        }
        let ch = trimmed[i..].chars().next().unwrap();
        if skip_leading_space {
            if ch == ' ' || ch == '\t' {
                if out.is_empty() || out.ends_with(' ') || out.ends_with('\t') || out.ends_with('\n')
                {
                    skip_leading_space = false;
                    i += ch.len_utf8();
                    continue;
                }
            }
            skip_leading_space = false;
        }
        if last_was_marker {
            if !ch.is_whitespace() {
                out.push(' ');
            }
            last_was_marker = false;
        }
        out.push(ch);
        i += ch.len_utf8();
    }
    normalize_relay_text(&out)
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
    // 过滤前先记录每条活跃消息真实的全部图片 idx（升序），保证 [图片 #N] 与真实图片序号严格对应。
    let mut msg_image_indices_by_seq: std::collections::HashMap<u64, Vec<u32>> =
        std::collections::HashMap::new();
    for (seq, idx, file_name, media_type) in &all_atts {
        if active_seqs.contains(seq) && is_image(file_name, media_type) {
            msg_image_indices_by_seq.entry(*seq).or_default().push(*idx);
        }
    }

    let mut img_counter = 0usize;
    let mut file_counter = 0usize;
    let mut staged_inputs = Vec::new();
    let mut staged_by_seq: std::collections::HashMap<u64, Vec<StagedMsgAttachment>> =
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
            let list_label = if img {
                marker.clone()
            } else {
                format!("{marker} {file_name}")
            };
            staged_by_seq.entry(seq).or_default().push(StagedMsgAttachment {
                idx,
                marker: marker.clone(),
                list_label,
            });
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
            let has_msg_images = msg_image_indices_by_seq
                .get(&m.seq)
                .is_some_and(|v| !v.is_empty());
            let clean_body = if has_msg_images || has_rich_inline_attachment(m.rich_body.as_deref()) {
                strip_image_placeholders(&m.body)
            } else {
                m.body.clone()
            };
            clean_body
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .map(|l| l.chars().take(48).collect::<String>())
        })
        .unwrap_or_else(|| {
            if staged_inputs.iter().any(|s| s.marker.starts_with("[图")) {
                format!("WAO 聊天截图需求（{}）", claimed.room_title)
            } else {
                format!("WAO 聊天需求（{}）", claimed.room_title)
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
        let empty_staged = Vec::new();
        let staged_for_msg = staged_by_seq.get(&msg.seq).unwrap_or(&empty_staged);
        let staged_by_idx: std::collections::HashMap<u32, &StagedMsgAttachment> =
            staged_for_msg.iter().map(|att| (att.idx, att)).collect();
        let msg_image_indices = msg_image_indices_by_seq
            .get(&msg.seq)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let mut used_indices = HashSet::new();

        let mut content = if has_rich_inline_attachment(msg.rich_body.as_deref()) {
            let rendered = render_rich_body_for_relay(
                msg.rich_body.as_deref().unwrap_or(""),
                &staged_by_idx,
                &mut used_indices,
            );
            if rendered.is_empty() && !msg.body.trim().is_empty() {
                replace_body_image_placeholders(
                    &msg.body,
                    msg_image_indices,
                    &staged_by_idx,
                    &mut used_indices,
                )
            } else {
                rendered
            }
        } else {
            replace_body_image_placeholders(
                &msg.body,
                msg_image_indices,
                &staged_by_idx,
                &mut used_indices,
            )
        };

        let remaining_markers: Vec<&str> = staged_for_msg
            .iter()
            .filter(|att| !used_indices.contains(&att.idx))
            .map(|att| att.list_label.as_str())
            .collect();
        if !remaining_markers.is_empty() {
            if !content.is_empty() {
                content.push('\n');
            }
            content.push_str(&remaining_markers.join(" "));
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
    let (subject, body, attachments) = build_relay_prompt_and_attachments(&claimed);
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
    let include_one_way = claimed.dispatch.mode == "new_chat";
    let prompt = orca_bridge::build_final_prompt(&body, &staged, include_one_way);
    let mut req = DeliverRequest {
        bot_id: claimed.dispatch.bot_id,
        bot_name: claimed.dispatch.bot_name,
        mode: claimed.dispatch.mode,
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
                    rich_body: None,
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
                    rich_body: None,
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
                rich_body: None,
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

    fn make_msg(seq: u64, author: &str, body: &str, rich_body: Option<&str>) -> ClaimedMessage {
        ClaimedMessage {
            seq,
            author: author.to_owned(),
            body: body.to_owned(),
            rich_body: rich_body.map(str::to_owned),
            reply_seq: None,
            quote: None,
            quote_author: None,
            quote_file_name: None,
            quote_media_type: None,
            quote_file_idx: None,
            file_name: None,
            media_type: None,
            created_at: Some("2026-12-23T12:00:00".to_owned()),
        }
    }

    fn make_dispatch(
        messages: Vec<ClaimedMessage>,
        attachments: Vec<ClaimedAttachment>,
        selected_attachments: Option<Vec<String>>,
    ) -> ClaimedDispatch {
        ClaimedDispatch {
            dispatch: ClaimedDispatchMeta {
                id: "0123456789abcdef0123456789abcdef".to_owned(),
                bot_id: "bot_dev_1".to_owned(),
                bot_name: "研发负责人".to_owned(),
                mode: "home".to_owned(),
                room_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa".to_owned(),
                include_quotes: false,
                selected_attachments,
            },
            lease_token: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".to_owned(),
            instruction: None,
            room_title: "研发评审群".to_owned(),
            direct: false,
            messages,
            attachments,
            quoted_messages: Vec::new(),
        }
    }

    #[test]
    fn rich_body_replaces_inline_images_in_place_without_trailing_duplicates() {
        let mut msg = make_msg(
            21,
            "林晓",
            "1. 顶部栏留白调整 [图片 #1] 参考这里\n2. 底部按钮 [图片 #2]",
            Some(
                "<p>1. 顶部栏留白调整 <span data-chat-attachment=\"0\" aria-label=\"a.png\"></span> 参考这里</p><p>2. 底部按钮 <span data-chat-attachment=\"1\" aria-label=\"b.png\"></span></p>",
            ),
        );
        msg.file_name = Some("a.png".to_owned());
        msg.media_type = Some("image/png".to_owned());
        let claimed = make_dispatch(
            vec![msg],
            vec![ClaimedAttachment {
                seq: 21,
                idx: 1,
                file_name: "b.png".to_owned(),
                media_type: Some("image/png".to_owned()),
            }],
            None,
        );
        let (subject, body, atts) = build_relay_prompt_and_attachments(&claimed);
        assert_eq!(subject, "1. 顶部栏留白调整 参考这里");
        assert!(!subject.contains("[图片 #1]"));
        assert!(body.contains("1. 顶部栏留白调整 [图1] 参考这里\n2. 底部按钮 [图2]"));
        assert!(!body.contains("[图片 #1]"));
        assert!(!body.contains("[图片 #2]"));
        assert_eq!(body.matches("[图1]").count(), 1);
        assert_eq!(body.matches("[图2]").count(), 1);
        assert_eq!(atts.len(), 2);
        assert_eq!(atts[0].marker, "[图1]");
        assert_eq!(atts[0].file_name, "a.png");
        assert_eq!(atts[1].marker, "[图2]");
        assert_eq!(atts[1].file_name, "b.png");
    }

    #[test]
    fn rich_body_aligns_reordered_attachments_and_mixed_non_image_files() {
        let mut msg = make_msg(
            30,
            "林晓",
            "先看重排图 [图片 #2] 再看 [图片 #1]",
            Some(
                "<p>先看重排图 <span data-chat-attachment=\"2\" aria-label=\"second.png\"></span> 再看 <span data-chat-attachment=\"0\" aria-label=\"first.png\"></span></p>",
            ),
        );
        msg.file_name = Some("first.png".to_owned());
        msg.media_type = Some("image/png".to_owned());
        let claimed = make_dispatch(
            vec![msg],
            vec![
                ClaimedAttachment {
                    seq: 30,
                    idx: 1,
                    file_name: "spec.pdf".to_owned(),
                    media_type: Some("application/pdf".to_owned()),
                },
                ClaimedAttachment {
                    seq: 30,
                    idx: 2,
                    file_name: "second.png".to_owned(),
                    media_type: Some("image/png".to_owned()),
                },
            ],
            None,
        );
        let (_, body, atts) = build_relay_prompt_and_attachments(&claimed);
        assert!(body.contains("先看重排图 [图2] 再看 [图1]\n[文件1] spec.pdf"));
        assert_eq!(body.matches("[图1]").count(), 1);
        assert_eq!(body.matches("[图2]").count(), 1);
        assert_eq!(atts.len(), 3);
        assert_eq!(atts[0].marker, "[图1]");
        assert_eq!(atts[0].path, "/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/30");
        assert_eq!(atts[1].marker, "[文件1]");
        assert_eq!(atts[1].path, "/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/30/1");
        assert_eq!(atts[2].marker, "[图2]");
        assert_eq!(atts[2].path, "/api/conversations/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/files/30/2");
    }

    #[test]
    fn body_placeholders_fallback_when_rich_body_absent() {
        let mut msg = make_msg(
            40,
            "阿林",
            "第一处 [图片 #1] 与第二处 [图片#2]",
            None,
        );
        msg.file_name = Some("one.png".to_owned());
        msg.media_type = Some("image/png".to_owned());
        let claimed = make_dispatch(
            vec![msg],
            vec![
                ClaimedAttachment {
                    seq: 40,
                    idx: 1,
                    file_name: "notes.txt".to_owned(),
                    media_type: Some("text/plain".to_owned()),
                },
                ClaimedAttachment {
                    seq: 40,
                    idx: 2,
                    file_name: "two.jpg".to_owned(),
                    media_type: Some("image/jpeg".to_owned()),
                },
            ],
            None,
        );
        let (subject, body, atts) = build_relay_prompt_and_attachments(&claimed);
        assert_eq!(subject, "第一处 与第二处");
        assert!(body.contains("第一处 [图1] 与第二处 [图2]\n[文件1] notes.txt"));
        assert!(!body.contains("[图片 #1]"));
        assert!(!body.contains("[图片#2]"));
        assert_eq!(atts.len(), 3);
        assert_eq!(atts[0].marker, "[图1]");
        assert_eq!(atts[2].marker, "[图2]");

        // 紧凑无空格占位也能规范补空格
        let mut tight = make_msg(41, "阿林", "前段[图片 #1][图片 #2]后段", None);
        tight.file_name = Some("a.png".to_owned());
        tight.media_type = Some("image/png".to_owned());
        let (_, body_tight, _) = build_relay_prompt_and_attachments(&make_dispatch(
            vec![tight],
            vec![ClaimedAttachment {
                seq: 41,
                idx: 1,
                file_name: "b.png".to_owned(),
                media_type: Some("image/png".to_owned()),
            }],
            None,
        ));
        assert!(body_tight.contains("前段 [图1] [图2] 后段"));
    }

    #[test]
    fn multi_message_merge_aligns_global_image_counters_across_rich_and_plain_messages() {
        let mut m1 = make_msg(10, "小雨", "旧版图文", None);
        m1.file_name = Some("legacy.png".to_owned());
        m1.media_type = Some("image/png".to_owned());

        let mut m2 = make_msg(
            11,
            "林晓",
            "混排 [图片 #1] 和 [图片 #2]",
            Some(
                "<p>混排 <span data-chat-attachment=\"0\"></span> 和 <span data-chat-attachment=\"1\"></span></p>",
            ),
        );
        m2.file_name = Some("mix1.png".to_owned());
        m2.media_type = Some("image/png".to_owned());

        let mut m3 = make_msg(12, "陈晨", "纯文本降级 [图片 #1] 结束", None);
        m3.file_name = Some("tail.webp".to_owned());
        m3.media_type = Some("image/webp".to_owned());

        let claimed = make_dispatch(
            vec![m3, m1, m2],
            vec![ClaimedAttachment {
                seq: 11,
                idx: 1,
                file_name: "mix2.png".to_owned(),
                media_type: Some("image/png".to_owned()),
            }],
            None,
        );
        let (_, body, atts) = build_relay_prompt_and_attachments(&claimed);
        assert!(body.contains("旧版图文\n[图1]"));
        assert!(body.contains("混排 [图2] 和 [图3]"));
        assert!(body.contains("纯文本降级 [图4] 结束"));
        assert_eq!(body.matches("[图1]").count(), 1);
        assert_eq!(body.matches("[图2]").count(), 1);
        assert_eq!(body.matches("[图3]").count(), 1);
        assert_eq!(body.matches("[图4]").count(), 1);
        assert_eq!(atts.len(), 4);
        assert_eq!(atts[0].marker, "[图1]");
        assert_eq!(atts[1].marker, "[图2]");
        assert_eq!(atts[2].marker, "[图3]");
        assert_eq!(atts[3].marker, "[图4]");
    }

    #[test]
    fn preserves_pure_image_and_legacy_mixed_messages() {
        let mut pure_no_rich = make_msg(1, "林晓", "", None);
        pure_no_rich.file_name = Some("only.png".to_owned());
        pure_no_rich.media_type = Some("image/png".to_owned());
        let (subject, body, atts) = build_relay_prompt_and_attachments(&make_dispatch(
            vec![pure_no_rich],
            Vec::new(),
            None,
        ));
        assert_eq!(subject, "WAO 聊天截图需求（研发评审群）");
        assert!(body.ends_with("### 聊天原文\n[图1]"));
        assert_eq!(atts.len(), 1);

        let mut pure_with_rich = make_msg(
            2,
            "林晓",
            "",
            Some("<p><span data-chat-attachment=\"0\"></span><span data-chat-attachment=\"1\"></span></p>"),
        );
        pure_with_rich.file_name = Some("p1.png".to_owned());
        pure_with_rich.media_type = Some("image/png".to_owned());
        let (subject2, body2, _) = build_relay_prompt_and_attachments(&make_dispatch(
            vec![pure_with_rich],
            vec![ClaimedAttachment {
                seq: 2,
                idx: 1,
                file_name: "p2.png".to_owned(),
                media_type: Some("image/png".to_owned()),
            }],
            None,
        ));
        assert_eq!(subject2, "WAO 聊天截图需求（研发评审群）");
        assert!(body2.ends_with("### 聊天原文\n[图1] [图2]"));

        let mut pure_file = make_msg(3, "林晓", "", None);
        pure_file.file_name = Some("report.pdf".to_owned());
        pure_file.media_type = Some("application/pdf".to_owned());
        let (subject3, body3, _) = build_relay_prompt_and_attachments(&make_dispatch(
            vec![pure_file],
            Vec::new(),
            None,
        ));
        assert_eq!(subject3, "WAO 聊天需求（研发评审群）");
        assert!(body3.ends_with("### 聊天原文\n[文件1] report.pdf"));

        let mut legacy = make_msg(4, "林晓", "请看附件", None);
        legacy.file_name = Some("legacy.png".to_owned());
        legacy.media_type = Some("image/png".to_owned());
        let (_, body4, _) = build_relay_prompt_and_attachments(&make_dispatch(
            vec![legacy],
            Vec::new(),
            None,
        ));
        assert!(body4.ends_with("### 聊天原文\n请看附件\n[图1]"));
    }

    #[test]
    fn handles_deselected_out_of_bounds_partial_and_duplicate_placeholders() {
        // 1. 取消勾选第 1 张图，[图片 #2] 仍严格映射到第 2 张图（全局编号为 [图1]）
        let mut deselected = make_msg(5, "林晓", "第一张 [图片 #1] 第二张 [图片 #2]", None);
        deselected.file_name = Some("skip.png".to_owned());
        deselected.media_type = Some("image/png".to_owned());
        let (_, body, atts) = build_relay_prompt_and_attachments(&make_dispatch(
            vec![deselected],
            vec![ClaimedAttachment {
                seq: 5,
                idx: 1,
                file_name: "keep.png".to_owned(),
                media_type: Some("image/png".to_owned()),
            }],
            Some(vec!["5:1".to_owned()]),
        ));
        assert!(body.contains("第一张 第二张 [图1]"));
        assert!(!body.contains("[图片 #1]"));
        assert!(!body.contains("  "));
        assert_eq!(atts.len(), 1);
        assert_eq!(atts[0].file_name, "keep.png");

        // 2. 越界占位 [图片 #0] / [图片 #99] 与纯文字中字面量 [图片 #1] 原样保留
        let mut oob = make_msg(6, "林晓", "测试 [图片 #0] 和 [图片 #99] 及 [图片 #1]", None);
        oob.file_name = Some("only.png".to_owned());
        oob.media_type = Some("image/png".to_owned());
        let (_, body_oob, _) = build_relay_prompt_and_attachments(&make_dispatch(
            vec![oob],
            Vec::new(),
            None,
        ));
        assert!(body_oob.contains("测试 [图片 #0] 和 [图片 #99] 及 [图1]"));

        let literal_text = make_msg(7, "林晓", "文档里提到 [图片 #1] 语法", None);
        let (subj_lit, body_lit, _) = build_relay_prompt_and_attachments(&make_dispatch(
            vec![literal_text],
            Vec::new(),
            None,
        ));
        assert_eq!(subj_lit, "文档里提到 [图片 #1] 语法");
        assert!(body_lit.contains("文档里提到 [图片 #1] 语法"));

        // 3. 部分引用 + 重复 data-chat-attachment="0"：不重复输出，未引用图追加到末尾
        let mut partial = make_msg(
            8,
            "林晓",
            "看图 [图片 #1]",
            Some(
                "<p>看图 <span data-chat-attachment=\"0\"></span> 再提 <span data-chat-attachment=\"0\"></span></p>",
            ),
        );
        partial.file_name = Some("first.png".to_owned());
        partial.media_type = Some("image/png".to_owned());
        let (_, body_partial, atts_partial) = build_relay_prompt_and_attachments(&make_dispatch(
            vec![partial],
            vec![ClaimedAttachment {
                seq: 8,
                idx: 1,
                file_name: "extra.png".to_owned(),
                media_type: Some("image/png".to_owned()),
            }],
            None,
        ));
        assert!(body_partial.contains("看图 [图1] 再提\n[图2]"));
        assert_eq!(body_partial.matches("[图1]").count(), 1);
        assert_eq!(body_partial.matches("[图2]").count(), 1);
        assert_eq!(atts_partial.len(), 2);
    }

    #[test]
    fn decodes_html_entities_quoted_attrs_emoji_blocks_and_deserializes_json() {
        let json_payload = r#"{
            "dispatch": {
                "id": "0123456789abcdef0123456789abcdef",
                "botId": "bot_dev_1",
                "botName": "研发负责人",
                "mode": "home",
                "roomId": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "includeQuotes": false,
                "selectedAttachments": null
            },
            "leaseToken": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            "instruction": null,
            "roomTitle": "联调群",
            "direct": false,
            "messages": [
                {
                    "seq": 50,
                    "author": "小雨",
                    "body": "转义 & 标签 [图片 #1]",
                    "richBody": "<p>A&nbsp;&amp;lt;B&gt; &#39;C&#39; &#x2F;D <span data-chat-attachment=\"0\" aria-label=\"a > b &amp; &quot;c&quot;.png\">忽略回退</span><br/>下一行 <span data-chat-emoji=\"smile\" aria-label=\"微笑\">😊</span> <span data-chat-emoji=\"ok\" aria-label=\"赞\"></span></p><ul><li>条目一</li></ul><script>alert(1)</script>",
                    "replySeq": null,
                    "quote": null,
                    "quoteAuthor": null,
                    "quoteFileName": null,
                    "quoteMediaType": null,
                    "quoteFileIdx": null,
                    "fileName": "a.png",
                    "mediaType": "image/png",
                    "createdAt": "2026-12-23T12:00:00"
                },
                {
                    "seq": 51,
                    "author": "阿林",
                    "body": "旧服务端无 richBody 字段",
                    "replySeq": null,
                    "quote": null,
                    "quoteAuthor": null,
                    "quoteFileName": null,
                    "quoteMediaType": null,
                    "quoteFileIdx": null,
                    "fileName": null,
                    "mediaType": null,
                    "createdAt": "2026-12-23T12:01:00"
                }
            ],
            "attachments": [],
            "quotedMessages": []
        }"#;
        let claimed: ClaimedDispatch =
            serde_json::from_str(json_payload).expect("ClaimedDispatch JSON should deserialize");
        let (_, body, atts) = build_relay_prompt_and_attachments(&claimed);
        assert!(body.contains("A &lt;B> 'C' /D [图1]"));
        assert!(!body.contains("忽略回退"));
        assert!(!body.contains("alert(1)"));
        assert!(body.contains("下一行 😊 [赞]"));
        assert!(body.contains("条目一"));
        assert!(body.contains("旧服务端无 richBody 字段"));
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
