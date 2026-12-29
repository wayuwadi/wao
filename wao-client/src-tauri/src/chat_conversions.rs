// The chat helper (waochat:) and main WebView (wao:) use different origins.
// Store optimistic conversion records in the encrypted workspace vault and
// forward lightweight invalidation notices across processes without deadlocks.
use super::{chat_bridge, communication_label, hash, read, set, Result, State};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use tauri::{Emitter, Manager};

const SETTINGS_KEY: &str = "chat:optimistic_conversions:v1";
const MAX_RECORDS: usize = 200;
const MAX_NOTIFY_SEQS: usize = 60;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OptimisticRecord {
    room_id: String,
    joined_seq: u64,
    seq: u64,
    kind: String,
    target_id: String,
    creator_id: String,
    creator_name: String,
    status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target_title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    target_route: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    meta: Option<BTreeMap<String, String>>,
    created_at: String,
    pending_sync: bool,
}

type RecordIdentity = (String, u64, u64, String, String);
type Notification = (String, Vec<u64>);

fn identity(rec: &OptimisticRecord) -> RecordIdentity {
    (
        rec.room_id.clone(),
        rec.joined_seq,
        rec.seq,
        rec.kind.clone(),
        rec.target_id.clone(),
    )
}

pub(super) fn valid_id(raw: &str) -> bool {
    !raw.is_empty()
        && raw.len() <= 64
        && raw
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn valid_kind(raw: &str) -> bool {
    matches!(raw, "todo" | "note" | "orca")
}

fn sanitize_text(raw: &str, max_chars: usize) -> String {
    raw.chars()
        .map(|ch| if ch.is_control() { ' ' } else { ch })
        .collect::<String>()
        .trim()
        .chars()
        .take(max_chars)
        .collect()
}

fn sanitize_route(raw: Option<String>) -> Option<String> {
    let route = raw?;
    let trimmed = route.trim();
    if trimmed.is_empty()
        || trimmed.len() > 256
        || !trimmed.starts_with('/')
        || trimmed.starts_with("//")
        || trimmed.chars().any(char::is_control)
    {
        return None;
    }
    Some(trimmed.to_owned())
}

fn sanitize_error_code(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 32
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'.' || b == b'-')
    {
        return None;
    }
    Some(trimmed.to_owned())
}

fn sanitize_meta(raw: Option<BTreeMap<String, String>>) -> Option<BTreeMap<String, String>> {
    let map = raw?;
    let mut clean = BTreeMap::new();
    if let Some(label) = map.get("label") {
        let sanitized = sanitize_text(label, 24);
        let lower = sanitized.to_ascii_lowercase();
        if !sanitized.is_empty() && !lower.contains("://") {
            clean.insert("label".to_owned(), sanitized);
        }
    }
    if let Some(code) = map.get("errorCode") {
        if let Some(sanitized) = sanitize_error_code(code) {
            clean.insert("errorCode".to_owned(), sanitized);
        }
    }
    (!clean.is_empty()).then_some(clean)
}

fn sanitize_record(raw: OptimisticRecord) -> Option<OptimisticRecord> {
    if !valid_id(&raw.room_id)
        || raw.seq == 0
        || !valid_kind(&raw.kind)
        || !valid_id(&raw.target_id)
    {
        return None;
    }
    let created_at = sanitize_text(&raw.created_at, 64);
    if created_at.is_empty() {
        return None;
    }
    let creator_id = sanitize_text(&raw.creator_id, 64);
    let creator_name = sanitize_text(&raw.creator_name, 64);
    let status = sanitize_text(&raw.status, 32);
    if status.is_empty() {
        return None;
    }
    let target_title = raw
        .target_title
        .map(|s| sanitize_text(&s, 120))
        .filter(|s| !s.is_empty());
    let target_status = raw
        .target_status
        .map(|s| sanitize_text(&s, 32))
        .filter(|s| !s.is_empty());
    let target_route = sanitize_route(raw.target_route);
    let meta = sanitize_meta(raw.meta);
    Some(OptimisticRecord {
        room_id: raw.room_id,
        joined_seq: raw.joined_seq,
        seq: raw.seq,
        kind: raw.kind,
        target_id: raw.target_id,
        creator_id,
        creator_name,
        status,
        target_title,
        target_status,
        target_route,
        meta,
        created_at,
        pending_sync: raw.pending_sync,
    })
}

fn trim_records(records: &mut Vec<OptimisticRecord>) {
    if records.len() <= MAX_RECORDS {
        return;
    }
    records.sort_by(|a, b| a.created_at.cmp(&b.created_at));
    let drop_count = records.len() - MAX_RECORDS;
    records.drain(0..drop_count);
}

fn load_records(db: &Connection) -> Result<Vec<OptimisticRecord>> {
    let saved = read(db, SETTINGS_KEY)?;
    let Some(raw) = saved.as_deref() else {
        return Ok(Vec::new());
    };
    let parsed: Vec<OptimisticRecord> = serde_json::from_str(raw).unwrap_or_default();
    let mut records: Vec<OptimisticRecord> = parsed.into_iter().filter_map(sanitize_record).collect();
    trim_records(&mut records);
    Ok(records)
}

fn save_records(db: &Connection, records: &[OptimisticRecord]) -> Result<()> {
    let encoded = serde_json::to_string(records)?;
    set(db, SETTINGS_KEY, &encoded)
}

fn parse_record_array(value: Option<&Value>) -> Vec<OptimisticRecord> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .filter_map(|item| serde_json::from_value::<OptimisticRecord>(item.clone()).ok())
        .filter_map(sanitize_record)
        .collect()
}

fn parse_seqs(value: Option<&Value>) -> Vec<u64> {
    let Some(items) = value.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut set = BTreeSet::new();
    for item in items {
        if let Some(seq) = item.as_u64().filter(|n| *n > 0) {
            set.insert(seq);
        }
    }
    set.into_iter().take(MAX_NOTIFY_SEQS).collect()
}

fn collect_notifications(map: BTreeMap<String, BTreeSet<u64>>) -> Vec<Notification> {
    map.into_iter()
        .map(|(room_id, seqs)| {
            let list: Vec<u64> = if seqs.len() <= MAX_NOTIFY_SEQS {
                seqs.into_iter().collect()
            } else {
                Vec::new()
            };
            (room_id, list)
        })
        .collect()
}

fn update(db: &Connection, profile: &str, args: &Value) -> Result<(Value, Vec<Notification>)> {
    let [account, member]: [String; 2] =
        serde_json::from_str(args["scope"].as_str().ok_or("缺少账号")?)?;
    if hash(format!("{account}\0{member}").as_bytes()) != profile {
        return Err("账号已切换".into());
    }
    let op = args["op"].as_str().ok_or("缺少操作类型")?;
    let should_notify = args["notify"].as_bool().unwrap_or(false);

    match op {
        "sync" => {
            let mut records = load_records(db)?;
            let mut changed = false;
            let mut touched: BTreeMap<String, BTreeSet<u64>> = BTreeMap::new();
            let seed = parse_record_array(args.get("seed"));
            if !seed.is_empty() {
                let mut existing: BTreeSet<RecordIdentity> = records.iter().map(identity).collect();
                for rec in seed {
                    let key = identity(&rec);
                    if existing.insert(key) {
                        touched
                            .entry(rec.room_id.clone())
                            .or_default()
                            .insert(rec.seq);
                        records.push(rec);
                        changed = true;
                    }
                }
            }
            if changed {
                trim_records(&mut records);
                save_records(db, &records)?;
            }
            let notices = if should_notify && changed {
                collect_notifications(touched)
            } else {
                Vec::new()
            };
            Ok((json!(records), notices))
        }
        "upsert" => {
            let incoming = parse_record_array(args.get("records"));
            let mut records = load_records(db)?;
            let mut changed = false;
            let mut touched: BTreeMap<String, BTreeSet<u64>> = BTreeMap::new();
            for rec in incoming {
                let key = identity(&rec);
                touched
                    .entry(rec.room_id.clone())
                    .or_default()
                    .insert(rec.seq);
                if let Some(pos) = records.iter().position(|item| identity(item) == key) {
                    if records[pos] != rec {
                        records[pos] = rec;
                        changed = true;
                    }
                } else {
                    records.push(rec);
                    changed = true;
                }
            }
            if changed {
                trim_records(&mut records);
                save_records(db, &records)?;
            }
            let notices = if should_notify && changed {
                collect_notifications(touched)
            } else {
                Vec::new()
            };
            Ok((json!(records), notices))
        }
        "remove" => {
            let room_filter = args.get("roomId").and_then(Value::as_str);
            if let Some(room_id) = room_filter {
                if !valid_id(room_id) {
                    return Err("会话编号无效".into());
                }
            }
            let joined_filter = args.get("joinedSeq").and_then(Value::as_u64);
            let seq_filter = args.get("seqs").and_then(Value::as_array).map(|items| {
                items
                    .iter()
                    .filter_map(Value::as_u64)
                    .filter(|n| *n > 0)
                    .collect::<BTreeSet<_>>()
            });
            let kind_filter = args.get("kind").and_then(Value::as_str);
            if let Some(kind) = kind_filter {
                if !valid_kind(kind) {
                    return Err("转存类型无效".into());
                }
            }
            let target_filter = args.get("targetId").and_then(Value::as_str);
            if let Some(target_id) = target_filter {
                if !valid_id(target_id) {
                    return Err("目标编号无效".into());
                }
            }

            let records = load_records(db)?;
            let mut kept = Vec::with_capacity(records.len());
            let mut touched: BTreeMap<String, BTreeSet<u64>> = BTreeMap::new();
            let mut removed = false;
            for rec in records {
                let matches_room = room_filter.is_none_or(|r| rec.room_id == r);
                let matches_joined = joined_filter.is_none_or(|j| rec.joined_seq == j);
                let matches_seq = seq_filter.as_ref().is_none_or(|s| s.contains(&rec.seq));
                let matches_kind = kind_filter.is_none_or(|k| rec.kind == k);
                let matches_target = target_filter.is_none_or(|t| rec.target_id == t);
                if matches_room && matches_joined && matches_seq && matches_kind && matches_target {
                    removed = true;
                    touched
                        .entry(rec.room_id.clone())
                        .or_default()
                        .insert(rec.seq);
                } else {
                    kept.push(rec);
                }
            }
            if removed {
                save_records(db, &kept)?;
            }
            let notices = if should_notify && removed {
                collect_notifications(touched)
            } else {
                Vec::new()
            };
            Ok((json!(kept), notices))
        }
        "clear" => {
            let existing = load_records(db)?;
            let changed = !existing.is_empty();
            save_records(db, &[])?;
            let notices = if should_notify && changed {
                vec![(String::new(), Vec::new())]
            } else {
                Vec::new()
            };
            Ok((json!([]), notices))
        }
        "notify" => {
            let room_id = args["roomId"].as_str().ok_or("缺少会话编号")?;
            if !valid_id(room_id) {
                return Err("会话编号无效".into());
            }
            let seqs = parse_seqs(args.get("seqs"));
            Ok((json!(true), vec![(room_id.to_owned(), seqs)]))
        }
        _ => Err("未知转存同步操作".into()),
    }
}

fn notify_peers(
    app: &tauri::AppHandle,
    sender_label: &str,
    chat_label: &str,
    notifications: Vec<Notification>,
) {
    if notifications.is_empty() {
        return;
    }
    if sender_label != "main" {
        if let Some(main) = app.get_webview_window("main") {
            for (room_id, seqs) in notifications {
                let _ = main.emit(
                    "chat-conversions-changed",
                    json!({ "roomId": room_id, "seqs": seqs }),
                );
            }
        }
    } else {
        for (room_id, seqs) in notifications {
            chat_bridge::notify_conversions(chat_label, &room_id, &seqs);
            if let Some(win) = app.get_webview_window(chat_label) {
                let detail = json!({ "roomId": room_id, "seqs": seqs }).to_string();
                let _ = win.eval(&format!(
                    "window.dispatchEvent(new CustomEvent('wao-chat-conversions-changed', {{ detail: {detail} }}));"
                ));
            }
        }
    }
}

pub(super) fn handle(app: &tauri::AppHandle, label: &str, args: &Value) -> Result<Value> {
    let state = app.state::<State>();
    let (chat_label, result, notifications) = {
        let guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
        let vault = guard.as_ref().ok_or("工作区已锁定")?;
        let chat_label = communication_label(&vault.profile);
        if label != "main" && label != chat_label {
            return Err("消息窗口已过期".into());
        }
        let (result, notifications) = update(&vault.db, &vault.profile, args)?;
        (chat_label, result, notifications)
    };
    // Release the vault lock before emitting cross-window/process notifications.
    notify_peers(app, label, &chat_label, notifications);
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_db() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE settings(id TEXT PRIMARY KEY,v TEXT NOT NULL)")
            .unwrap();
        db
    }

    fn sample_record(seq: u64, kind: &str, target_id: &str, created_at: &str) -> Value {
        json!({
            "roomId": "room_1",
            "joinedSeq": 0,
            "seq": seq,
            "kind": kind,
            "targetId": target_id,
            "creatorId": "wg",
            "creatorName": "娃哥",
            "status": "succeeded",
            "targetRoute": if kind == "orca" { Value::Null } else { json!("/todo?task=t1") },
            "meta": if kind == "orca" { json!({ "label": "Demo Bot", "token": "secret" }) } else { Value::Null },
            "createdAt": created_at,
            "pendingSync": true
        })
    }

    #[test]
    fn supports_upsert_sync_seed_without_overwrite_remove_clear_and_notify() {
        let db = test_db();
        let profile = hash(b"acc\0wg");
        let scope = r#"["acc","wg"]"#;

        // Wrong profile is rejected.
        assert!(update(&db, "other-profile", &json!({ "scope": scope, "op": "sync" })).is_err());

        // Seed migrates once into empty vault and strips disallowed meta keys.
        let (synced, notices) = update(
            &db,
            &profile,
            &json!({
                "scope": scope,
                "op": "sync",
                "notify": true,
                "seed": [
                    sample_record(10, "orca", "wao_1", "2026-12-20T13:00:00Z"),
                    { "roomId": "../bad", "joinedSeq": 0, "seq": 10, "kind": "orca", "targetId": "wao_2", "creatorId": "wg", "creatorName": "娃哥", "status": "succeeded", "createdAt": "2026-12-20T13:00:00Z", "pendingSync": true }
                ]
            }),
        )
        .unwrap();
        let arr = synced.as_array().unwrap();
        assert_eq!(arr.len(), 1);
        assert_eq!(arr[0]["meta"], json!({ "label": "Demo Bot" }));
        assert_eq!(notices, vec![("room_1".to_owned(), vec![10])]);

        // Upsert updates existing record and inserts another.
        let (upserted, notices) = update(
            &db,
            &profile,
            &json!({
                "scope": scope,
                "op": "upsert",
                "notify": true,
                "records": [
                    {
                        "roomId": "room_1",
                        "joinedSeq": 0,
                        "seq": 10,
                        "kind": "orca",
                        "targetId": "wao_1",
                        "creatorId": "wg",
                        "creatorName": "娃哥",
                        "status": "failed",
                        "meta": { "label": "Demo Bot", "errorCode": "TIMEOUT" },
                        "createdAt": "2026-12-20T13:00:00Z",
                        "pendingSync": false
                    },
                    sample_record(11, "todo", "t_1", "2026-12-20T13:01:00Z")
                ]
            }),
        )
        .unwrap();
        assert_eq!(upserted.as_array().unwrap().len(), 2);
        assert_eq!(notices, vec![("room_1".to_owned(), vec![10, 11])]);

        // Sync seed never overwrites an existing vault record.
        let (re_synced, notices) = update(
            &db,
            &profile,
            &json!({
                "scope": scope,
                "op": "sync",
                "notify": true,
                "seed": [sample_record(10, "orca", "wao_1", "2026-12-20T13:00:00Z")]
            }),
        )
        .unwrap();
        let existing_orca = re_synced
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["seq"] == 10)
            .unwrap();
        assert_eq!(existing_orca["status"], "failed");
        assert!(notices.is_empty());

        // Remove by matcher returns remaining records and emits removed seq only.
        let (after_remove, notices) = update(
            &db,
            &profile,
            &json!({
                "scope": scope,
                "op": "remove",
                "roomId": "room_1",
                "joinedSeq": 0,
                "seqs": [11],
                "kind": "todo",
                "targetId": "t_1",
                "notify": true
            }),
        )
        .unwrap();
        assert_eq!(after_remove.as_array().unwrap().len(), 1);
        assert_eq!(notices, vec![("room_1".to_owned(), vec![11])]);

        // Notify does not mutate DB.
        let (_, notices) = update(
            &db,
            &profile,
            &json!({
                "scope": scope,
                "op": "notify",
                "roomId": "room_1",
                "seqs": [15, 12, 12, 0]
            }),
        )
        .unwrap();
        assert_eq!(notices, vec![("room_1".to_owned(), vec![12, 15])]);

        // Clear wipes storage and emits empty-room notice.
        let (cleared, notices) = update(
            &db,
            &profile,
            &json!({ "scope": scope, "op": "clear", "notify": true }),
        )
        .unwrap();
        assert_eq!(cleared, json!([]));
        assert_eq!(notices, vec![(String::new(), Vec::new())]);
    }

    #[test]
    fn sanitizes_routes_and_caps_at_200_records() {
        let db = test_db();
        let profile = hash(b"acc\0wg");
        let scope = r#"["acc","wg"]"#;

        let bad_route = json!({
            "roomId": "room_1",
            "joinedSeq": 0,
            "seq": 1,
            "kind": "note",
            "targetId": "n_1",
            "creatorId": "wg",
            "creatorName": "娃哥",
            "status": "active",
            "targetRoute": "//evil.example/steal",
            "meta": { "label": "https://evil.example" },
            "createdAt": "2026-12-20T00:00:00Z",
            "pendingSync": true
        });
        let (res, _) = update(
            &db,
            &profile,
            &json!({ "scope": scope, "op": "upsert", "records": [bad_route] }),
        )
        .unwrap();
        assert!(res[0].get("targetRoute").is_none());
        assert!(res[0].get("meta").is_none());

        let batch: Vec<Value> = (1..=210)
            .map(|i| {
                sample_record(
                    i,
                    "todo",
                    &format!("t_{i}"),
                    &format!("2026-12-20T01:{:02}:{:02}Z", i / 60, i % 60),
                )
            })
            .collect();
        let (capped, _) = update(
            &db,
            &profile,
            &json!({ "scope": scope, "op": "upsert", "records": batch }),
        )
        .unwrap();
        let list = capped.as_array().unwrap();
        assert_eq!(list.len(), MAX_RECORDS);
        assert!(list.iter().all(|item| item["seq"].as_u64().unwrap() > 10));
    }

    #[test]
    fn preserves_orca_receipt_statuses_delivered_needs_you_done_and_failed() {
        let db = test_db();
        let profile = hash(b"acc\0wg");
        let scope = r#"["acc","wg"]"#;
        let statuses = ["delivered", "needs_you", "done", "failed"];

        let records: Vec<Value> = statuses
            .iter()
            .enumerate()
            .map(|(idx, status)| {
                json!({
                    "roomId": "room_1",
                    "joinedSeq": 0,
                    "seq": 100 + idx as u64,
                    "kind": "orca",
                    "targetId": format!("disp_{idx}"),
                    "creatorId": "wg",
                    "creatorName": "娃哥",
                    "status": status,
                    "targetStatus": status,
                    "createdAt": format!("2026-12-29T10:0{idx}:00Z"),
                    "pendingSync": false
                })
            })
            .collect();

        let (upserted, _) = update(
            &db,
            &profile,
            &json!({ "scope": scope, "op": "upsert", "records": records }),
        )
        .unwrap();
        let arr = upserted.as_array().unwrap();
        assert_eq!(arr.len(), statuses.len());
        for (idx, status) in statuses.iter().enumerate() {
            assert_eq!(arr[idx]["status"], *status);
            assert_eq!(arr[idx]["targetStatus"], *status);
        }

        let (synced, _) = update(
            &db,
            &profile,
            &json!({ "scope": scope, "op": "sync" }),
        )
        .unwrap();
        let synced_arr = synced.as_array().unwrap();
        assert_eq!(synced_arr.len(), statuses.len());
        for (idx, status) in statuses.iter().enumerate() {
            assert_eq!(synced_arr[idx]["status"], *status);
            assert_eq!(synced_arr[idx]["targetStatus"], *status);
        }
    }
}
