// The chat helper and main WebView use different origins. Keep a single
// account-local list and apply picks under the workspace lock.
use super::{communication_label, hash, read, set, Result, State};
use rusqlite::Connection;
use serde_json::{json, Value};
use tauri::Manager;

type Entries = Vec<(String, u32)>;

pub(super) fn history(app: &tauri::AppHandle, label: &str, args: &Value) -> Result<Value> {
    let state = app.state::<State>();
    let guard = state.lock_vault().map_err(|_| "工作区已锁定")?;
    let vault = guard.as_ref().ok_or("工作区已锁定")?;
    if label != "main" && label != communication_label(&vault.profile) {
        return Err("消息窗口已过期".into());
    }
    update(&vault.db, &vault.profile, args)
}

fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'_')
}

fn update(db: &Connection, profile: &str, args: &Value) -> Result<Value> {
    let [account, member]: [String; 2] =
        serde_json::from_str(args["scope"].as_str().ok_or("缺少账号")?)?;
    if hash(format!("{account}\0{member}").as_bytes()) != profile {
        return Err("账号已切换".into());
    }
    let (key, limit, ranked) = match args["kind"].as_str() {
        Some("composer") => ("chat:emoji:composer", 8, false),
        Some("reaction") => ("chat:emoji:reaction", 512, true),
        _ => return Err("未知表情类型".into()),
    };
    let seed: Entries = serde_json::from_value(args["seed"].clone())?;
    if seed.len() > limit || seed.iter().any(|(id, _)| !valid_id(id)) {
        return Err("无效的表情记录".into());
    }
    let saved = read(db, key)?;
    let mut entries: Entries = serde_json::from_str(saved.as_deref().unwrap_or("[]"))?;
    // Reopening either window must neither multiply counts nor replace
    // newer picks from the other window with a stale local list.
    for (id, count) in seed {
        let count = count.clamp(1, 1_000_000);
        if let Some(entry) = entries.iter_mut().find(|item| item.0 == id) {
            entry.1 = entry.1.max(count);
        } else {
            entries.push((id, count));
        }
    }
    if let Some(id) = args["pick"].as_str() {
        if !valid_id(id) {
            return Err("无效的表情".into());
        }
        let count = entries
            .iter()
            .position(|item| item.0 == id)
            .map(|i| entries.remove(i).1)
            .unwrap_or(0);
        entries.insert(0, (id.to_owned(), (count + 1).min(1_000_000)));
    }
    if ranked {
        entries.sort_by_key(|item| std::cmp::Reverse(item.1));
    }
    entries.truncate(limit);
    let encoded = serde_json::to_string(&entries)?;
    if saved.as_deref().unwrap_or("[]") != encoded {
        set(db, key, &encoded)?;
    }
    Ok(json!(entries))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_windows_without_replacing_recent_or_counting_migration_twice() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE settings(id TEXT PRIMARY KEY,v TEXT NOT NULL)")
            .unwrap();
        let profile = hash(b"account\0member");
        let mut args = json!({"scope":"[\"account\",\"member\"]", "kind":"composer",
            "seed":[["OK",1]], "pick":"BLUSH"});
        update(&db, &profile, &args).unwrap();
        args["seed"] = json!([["SMILE", 1]]);
        args["pick"] = json!("OK");
        update(&db, &profile, &args).unwrap();
        args["pick"] = Value::Null;
        assert_eq!(
            update(&db, &profile, &args).unwrap(),
            json!([["OK", 2], ["BLUSH", 1], ["SMILE", 1]])
        );
        args["kind"] = json!("reaction");
        args["seed"] = json!([["OK", 2], ["SMILE", 4]]);
        update(&db, &profile, &args).unwrap();
        args["pick"] = json!("OK");
        assert_eq!(
            update(&db, &profile, &args).unwrap(),
            json!([["SMILE", 4], ["OK", 3]])
        );
        assert_eq!(
            update(&db, &profile, &args).unwrap(),
            json!([["OK", 4], ["SMILE", 4]])
        );
        assert!(update(&db, "another", &args).is_err());
        args["pick"] = json!("../invalid");
        assert!(update(&db, &profile, &args).is_err());
        args["kind"] = json!("identity");
        assert!(update(&db, &profile, &args).is_err());
    }
}
