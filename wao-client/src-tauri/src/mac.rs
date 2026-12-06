use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::blocking::Client;
use rusqlite::{params, Connection, OptionalExtension};
use security_framework::passwords::{get_generic_password, set_generic_password};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager};
use tauri_plugin_autostart::ManagerExt;
use tauri_plugin_notification::NotificationExt;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const SERVICE: &str = "cn.wayuwa.wao.mac.v1";
const HOST: &str = "https://wao.wayuwa.cn/api";
extern "C" {
    fn wao_unlock() -> i32;
}

fn random() -> Result<String> {
    let mut b = [0; 32];
    getrandom::fill(&mut b).map_err(|_| "无法生成安全密钥")?;
    Ok(hex::encode(b))
}
fn hash(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
fn valid(key: &str) -> bool {
    key.len() == 64 && key.bytes().all(|b| b.is_ascii_hexdigit())
}
fn secret(id: &str, new: bool) -> Result<String> {
    match get_generic_password(SERVICE, id) {
        Ok(b) => Ok(String::from_utf8(b)?),
        Err(e) if e.code() == -25300 && new => {
            let k = random()?;
            set_generic_password(SERVICE, id, k.as_bytes())?;
            Ok(k)
        }
        Err(_) => Err("无法获取钥匙串密钥，原始资料已保留".into()),
    }
}
fn connect(path: &Path, key: &str, readonly: bool) -> Result<Connection> {
    if !valid(key) {
        return Err("密钥格式错误".into());
    }
    let db = if readonly {
        Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?
    } else {
        Connection::open(path)?
    };
    db.pragma_update(None, "key", key)?;
    let cipher: String = db.query_row("PRAGMA cipher_version", [], |r| r.get(0))?;
    if cipher.is_empty() {
        return Err("本机加密组件不可用".into());
    }
    db.execute_batch(
        "PRAGMA temp_store=MEMORY; PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;",
    )?;
    let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > 1 || (readonly && version != 1) {
        return Err("不支持的资料版本".into());
    }
    if !readonly && version == 0 {
        db.execute_batch(
            "BEGIN IMMEDIATE;
        CREATE TABLE records(id TEXT PRIMARY KEY,payload TEXT NOT NULL,deadline INTEGER NOT NULL);
        CREATE TABLE settings(id TEXT PRIMARY KEY,v TEXT NOT NULL);
        CREATE TABLE assets(hash TEXT PRIMARY KEY,data BLOB NOT NULL);
        CREATE VIRTUAL TABLE search USING fts5(id UNINDEXED,content,tokenize='trigram');
        PRAGMA user_version=1; COMMIT;",
        )?;
    }
    Ok(db)
}

fn text<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str().ok_or_else(|| format!("缺少 {k}").into())
}
fn read(db: &Connection, key: &str) -> Result<Option<String>> {
    Ok(db
        .query_row("SELECT v FROM settings WHERE id=?", [key], |r| r.get(0))
        .optional()?)
}
fn set(db: &Connection, key: &str, val: &str) -> Result<()> {
    db.execute("INSERT OR REPLACE INTO settings VALUES (?,?)", (key, val))?;
    Ok(())
}
fn commit(db: &mut Connection, rows: &Value) -> Result<()> {
    let tx = db.transaction()?;
    for row in rows.as_array().ok_or("资料格式错误")? {
        let id = text(row, "key")?;
        tx.execute("DELETE FROM search WHERE id=?", [id])?;
        tx.execute("DELETE FROM records WHERE id=?", [id])?;
        if row["purge"] == true {
            continue;
        }
        let v = &row["value"];
        let deadline = row["deadline"].as_i64().unwrap_or(0);
        if v["shared"] == true && deadline == 0 {
            return Err("缺少共享授权".into());
        }
        tx.execute(
            "INSERT INTO records VALUES (?,?,?)",
            params![id, row.to_string(), deadline],
        )?;
        if row["deleted"] != true && deadline >= 0 {
            let content = format!(
                "{}\n{}",
                text(v, "title")?,
                if v["kind"] == "drawing" {
                    ""
                } else {
                    v["body"].as_str().unwrap_or("")
                }
            );
            tx.execute("INSERT INTO search VALUES (?,?)", (id, content))?;
        }
    }
    tx.commit()?;
    Ok(())
}
fn list(db: &Connection, q: &str) -> Result<Vec<Value>> {
    let trigram = q.chars().count() >= 3;
    let mut stmt = db.prepare(if trigram {
        "SELECT payload FROM records WHERE (deadline=0 OR deadline>?) AND
      (?='' OR id IN (SELECT id FROM search WHERE content MATCH ?)) ORDER BY rowid DESC"
    } else {
        "SELECT payload FROM records WHERE (deadline=0 OR deadline>?) AND
      (?='' OR id IN (SELECT id FROM search WHERE content LIKE ? ESCAPE '\\')) ORDER BY rowid DESC"
    })?;
    let pattern = format!(
        "%{}%",
        q.replace('\\', "\\\\")
            .replace('%', "\\%")
            .replace('_', "\\_")
    );
    let pattern = if trigram {
        format!("\"{}\"", q.replace('"', "\"\""))
    } else {
        pattern
    };
    let mut rows = stmt.query(params![now(), q, pattern])?;
    let mut result = vec![];
    while let Some(r) = rows.next()? {
        result.push(serde_json::from_str(&r.get::<_, String>(0)?)?)
    }
    Ok(result)
}

// Return an expired draft only after the authenticated server has returned the matching item.
fn renewed(db: &Connection, items: &[Value]) -> Result<Vec<Value>> {
    let mut stmt = db.prepare("SELECT payload FROM records WHERE deadline<>0 AND deadline<=?")?;
    let mut rows = stmt.query([now()])?;
    let mut result = vec![];
    while let Some(r) = rows.next()? {
        let mut row: Value = serde_json::from_str(&r.get::<_, String>(0)?)?;
        if items
            .iter()
            .any(|item| item["kind"] == row["value"]["kind"] && item["id"] == row["value"]["id"])
        {
            if row["blocked"] == "权限待复核" {
                row["blocked"] = Value::Null
            }
            result.push(row);
        }
    }
    Ok(result)
}

// Retain the newest representative of each period for this installation only.
fn retained(stamps: &mut [i64]) -> std::collections::HashSet<i64> {
    use chrono::{DateTime, Datelike};
    use std::collections::HashSet;
    stamps.sort_unstable_by(|a, b| b.cmp(a));
    let (mut days, mut weeks, mut months) = (HashSet::new(), HashSet::new(), HashSet::new());
    let mut keep = HashSet::new();
    for &stamp in stamps.iter() {
        let Some(date) = DateTime::from_timestamp(stamp, 0) else {
            continue;
        };
        let d = days.len() < 30 && days.insert(date.date_naive());
        let w = weeks.len() < 12 && weeks.insert(date.iso_week());
        let m = months.len() < 12 && months.insert((date.year(), date.month()));
        if d || w || m {
            keep.insert(stamp);
        }
    }
    keep
}
fn rotate(dir: &Path, device: &str) -> Result<()> {
    let prefix = format!("WAO-{device}-");
    let mut files = vec![];
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let name = entry.file_name();
        let Some((ts, digest)) = name
            .to_str()
            .and_then(|n| n.strip_prefix(&prefix))
            .and_then(|n| n.strip_suffix(".waobak"))
            .and_then(|n| n.split_once('-'))
        else {
            continue;
        };
        if let Ok(t) = ts.parse::<i64>() {
            if valid(digest) {
                files.push((t, digest.to_owned(), entry.path()));
            }
        }
    }
    let keep = retained(&mut files.iter().map(|f| f.0).collect::<Vec<_>>());
    for (ts, digest, path) in files {
        if !keep.contains(&ts) && hash(&fs::read(&path)?) == digest {
            fs::remove_file(path)?
        }
    }
    Ok(())
}

fn snapshot(db: &Connection, dest: &Path, password: &str) -> Result<()> {
    if !valid(password) || dest.exists() {
        return Err("恢复密钥无效或备份已存在".into());
    }
    db.execute(
        "ATTACH DATABASE ? AS snapshot KEY ?",
        (dest.to_str().ok_or("路径无效")?, password),
    )?;
    let res =
        db.execute_batch("SELECT sqlcipher_export('snapshot'); PRAGMA snapshot.user_version=1;");
    db.execute_batch("DETACH DATABASE snapshot;")?;
    res?;
    let copy = connect(dest, password, true)?;
    let check: String = copy.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    if check != "ok" {
        return Err("备份校验失败".into());
    }
    Ok(())
}

struct Vault {
    profile: String,
    db: Connection,
    client: Option<Client>,
    root: PathBuf,
    preview: Option<Connection>,
}
type State = Arc<Mutex<Option<Vault>>>;
fn request(client: &Client, endpoint: &str, data: &Value) -> Result<Value> {
    let response = client
        .post(format!("{HOST}/{endpoint}"))
        .json(data)
        .send()?;
    if response.status().as_u16() == 401 {
        return Err("会话过期，请重新登录".into());
    }
    if !response.status().is_success() {
        return Err(format!("服务请求失败 {}", response.status()).into());
    }
    let v: Value = response.json()?;
    if v["code"] != 0 {
        return Err("服务拒绝请求，请核对登录和版本".into());
    }
    Ok(v["data"].clone())
}
fn open(root: PathBuf, args: &Value) -> Result<Vault> {
    let (profile, client, identity) = if args["email"].is_string() {
        let c = Client::builder()
            .cookie_store(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(45))
            .build()?;
        let auth = request(&c, "auth/email/login", args)?;
        let account = text(&auth, "accountId")?;
        let member = text(&auth["member"], "id")?;
        (
            hash(format!("{account}\0{member}").as_bytes()),
            Some(c),
            Some(json!({"account":account,"member":member,"name":auth["member"]["name"]})),
        )
    } else {
        let id = text(args, "profile")?;
        if id != "local" && !valid(id) {
            return Err("无效工作区".into());
        }
        if unsafe { wao_unlock() } != 1 {
            return Err("本机解锁已取消".into());
        }
        (id.to_string(), None, None)
    };
    fs::create_dir_all(&root)?;
    let file = root.join(format!("{profile}.db"));
    if profile != "local" && client.is_none() && !file.exists() {
        return Err("请先联网登录".into());
    }
    let db = connect(&file, &secret(&profile, !file.exists())?, false)?;
    if let Some(identity) = identity {
        set(&db, "identity", &identity.to_string())?
    }
    if read(&db, "device")?.is_none() {
        set(&db, "device", &random()?[..32])?
    }
    set(&db, "profile", &profile)?;
    Ok(Vault {
        profile,
        db,
        client,
        root,
        preview: None,
    })
}
fn info(v: &Vault) -> Result<Value> {
    let mut identity: Value =
        serde_json::from_str(&read(&v.db, "identity")?.unwrap_or_else(|| "{}".into()))?;
    identity["profile"] = json!(v.profile);
    identity["device"] = json!(read(&v.db, "device")?);
    identity["online"] = json!(v.client.is_some());
    identity["folder"] = json!(read(&v.db, "folder")?);
    identity["lastBackup"] = json!(read(&v.db, "lastBackup")?);
    Ok(identity)
}

fn handle(v: &mut Vault, action: &str, a: &Value) -> Result<Value> {
    let db = &mut v.db;
    match action {
        "list" => return Ok(json!(list(db, a["query"].as_str().unwrap_or(""))?)),
        "commit" => commit(db, &a["rows"])?,
        "export" => {
            let name = text(a, "name")?.replace(['/', ':', '\\'], "-");
            let bytes = STANDARD.decode(text(a, "data")?)?;
            if let Some(path) = rfd::FileDialog::new().set_file_name(name).save_file() {
                if path.starts_with(&v.root) {
                    return Err("不能覆盖工作区".into());
                }
                fs::write(path, bytes)?;
            }
        }
        "attach" => {
            let bytes = STANDARD.decode(text(a, "data")?)?;
            let id = hash(&bytes);
            db.execute("INSERT OR IGNORE INTO assets VALUES (?,?)", (&id, bytes))?;
            return Ok(json!(id));
        }
        "asset" => {
            let id = text(a, "hash")?;
            let owner = text(a, "key")?;
            let row: String = db.query_row(
                "SELECT payload FROM records WHERE id=? AND (deadline=0 OR deadline>?)",
                (owner, now()),
                |r| r.get(0),
            )?;
            let row: Value = serde_json::from_str(&row)?;
            if !row["files"]
                .as_array()
                .is_some_and(|f| f.iter().any(|x| x["hash"] == id))
            {
                return Err("无权访问附件".into());
            }
            let bytes: Vec<u8> =
                db.query_row("SELECT data FROM assets WHERE hash=?", [id], |r| r.get(0))?;
            if hash(&bytes) != id {
                return Err("附件校验失败".into());
            }
            return Ok(json!(STANDARD.encode(bytes)));
        }
        "recovery" => return Ok(json!(secret(&format!("recovery-{}", v.profile), true)?)),
        "folder" => {
            let dir = rfd::FileDialog::new()
                .pick_folder()
                .ok_or("已取消")?
                .canonicalize()?;
            if dir.starts_with(&v.root) {
                return Err("请选择独立的云盘目录".into());
            }
            set(db, "folder", dir.to_str().ok_or("路径无效")?)?;
            return info(v);
        }
        "backup" => {
            let key = secret(&format!("recovery-{}", v.profile), false)?;
            let dir = PathBuf::from(read(db, "folder")?.ok_or("请先选择云盘目录")?);
            let temp = v.root.join(format!("{}.partial", random()?));
            snapshot(db, &temp, &key)?;
            let bytes = fs::read(&temp)?;
            let digest = hash(&bytes);
            let device = read(db, "device")?.ok_or("设备标识缺失")?;
            let target = dir.join(format!("WAO-{device}-{}-{}.waobak", now(), digest));
            let cloud = (|| -> Result<()> {
                let partial = target.with_extension("partial");
                fs::copy(&temp, &partial)?;
                if hash(&fs::read(&partial)?) != digest {
                    return Err("备份副本校验失败".into());
                }
                fs::rename(partial, target)?;
                Ok(())
            })();
            fs::remove_file(temp)?;
            if cloud.is_ok() {
                set(db, "lastBackup", &now().to_string())?;
                rotate(&dir, &device)?
            }
            return Ok(
                json!({"cloud":cloud.is_ok(),"digest":digest,"data":if v.client.is_some() && bytes.len()<=32*1024*1024 {Some(STANDARD.encode(bytes))}else{None}}),
            );
        }
        "recover" => {
            let source = v.preview.as_ref().ok_or("请重新预览")?;
            let key = text(a, "key")?;
            let row: String = source.query_row(
                "SELECT payload FROM records WHERE id=? AND deadline=0",
                [key],
                |r| r.get(0),
            )?;
            let row: Value = serde_json::from_str(&row)?;
            if row["value"]["shared"] == true {
                return Err("共享资料需联网复核".into());
            }
            let tx = db.transaction()?;
            for f in row["files"].as_array().ok_or("附件清单无效")? {
                let id = text(f, "hash")?;
                let bytes: Vec<u8> =
                    source.query_row("SELECT data FROM assets WHERE hash=?", [id], |r| r.get(0))?;
                if hash(&bytes) != id {
                    return Err("备份附件校验失败".into());
                }
                tx.execute("INSERT OR IGNORE INTO assets VALUES (?,?)", (id, bytes))?;
            }
            tx.commit()?;
            return Ok(row["files"].clone());
        }
        "preview" => {
            v.preview = None;
            let file = if let Some(data) = a["data"].as_str() {
                let bytes = STANDARD.decode(data)?;
                if hash(&bytes) != text(a, "digest")? {
                    return Err("服务端备份摘要不匹配".into());
                }
                let path = v.root.join(format!("{}.restore", random()?));
                fs::write(&path, bytes)?;
                path
            } else {
                let path = rfd::FileDialog::new()
                    .add_filter("WAO", &["waobak"])
                    .pick_file()
                    .ok_or("已取消")?;
                if !path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .is_some_and(|s| s.ends_with(&hash(&fs::read(&path).unwrap_or_default())))
                {
                    return Err("文件摘要不匹配".into());
                }
                path
            };
            let source = connect(&file, text(a, "password")?, true)?;
            if a["data"].is_string() {
                fs::remove_file(&file)?
            }
            if v.profile != "local" && read(&source, "profile")?.as_deref() != Some(&v.profile) {
                return Err("备份不属于当前工作区".into());
            }
            let mut result = vec![];
            for row in list(&source, "")? {
                if row["deadline"].as_i64().unwrap_or(0) != 0 || row["value"]["shared"] == true {
                    continue;
                }
                result.push(row)
            }
            v.preview = Some(source);
            return Ok(json!(result));
        }
        _ => return Err("未知操作".into()),
    }
    Ok(Value::Null)
}
#[tauri::command]
async fn workspace(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    state: tauri::State<'_, State>,
    action: String,
    profile: String,
    args: Value,
) -> std::result::Result<Value, String> {
    let label = window.label().to_owned();
    if label != "main" && !(label.starts_with("reader-") && action == "read") {
        return Err("此窗口仅供阅读".into());
    }
    let state = state.inner().clone();
    let root = app.path().app_local_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || -> Result<Value> {
        if action == "read" {
            let key = label.strip_prefix("reader-").ok_or("阅读窗口无效")?;
            let guard = state.lock().map_err(|_| "本机已锁定")?;
            let v = guard.as_ref().ok_or("本机已锁定")?;
            let row: String = v.db.query_row(
                "SELECT payload FROM records WHERE id=? AND (deadline=0 OR deadline>?)",
                (key, now()),
                |r| r.get(0),
            )?;
            let row: Value = serde_json::from_str(&row)?;
            if row["deleted"] == true {
                return Err("已移入回收站".into());
            }
            return Ok(json!({"title":row["value"]["title"],"body":row["value"]["body"]}));
        }
        if action == "open" {
            let v = open(root, &args)?;
            let response = info(&v)?;
            *state.lock().map_err(|_| "工作区已锁定")? = Some(v);
            return Ok(response);
        }
        if action == "startup" {
            let manager = app.autolaunch();
            if let Some(on) = args["enabled"].as_bool() {
                if on {
                    manager.enable()?
                } else {
                    manager.disable()?
                }
            }
            return Ok(json!(manager.is_enabled()?));
        }
        if action == "tray" {
            if let Some(tray) = app.tray_by_id("mac") {
                tray.set_title(args["title"].as_str())?;
            }
            if args["alert"] == true {
                app.notification()
                    .builder()
                    .title("WAO")
                    .body("存在需要处理的同步冲突，请打开本地工作区。")
                    .show()?;
            }
            return Ok(Value::Null);
        }
        let mut guard = state.lock().map_err(|_| "工作区已锁定")?;
        let v = guard
            .as_mut()
            .filter(|v| v.profile == profile)
            .ok_or("请先解锁当前工作区")?;
        if action == "web" {
            drop(guard);
            if let Some(w) = app.get_webview_window("online") {
                w.show()?;
                w.set_focus()?;
            } else {
                let origin: tauri::Url = "https://wao.wayuwa.cn/".parse()?;
                tauri::WebviewWindowBuilder::new(
                    &app,
                    "online",
                    tauri::WebviewUrl::External(origin.clone()),
                )
                .on_navigation(move |url| url.origin() == origin.origin())
                .incognito(true)
                .title("WAO · 在线服务")
                .inner_size(1180., 800.)
                .build()?;
            }
            return Ok(Value::Null);
        }
        if action == "reader" {
            let id = text(&args, "key")?;
            if id.len() != 32 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
                return Err("无效资料".into());
            }
            let label = format!("reader-{id}");
            drop(guard);
            if let Some(w) = app.get_webview_window(&label) {
                w.set_focus()?;
            } else {
                tauri::WebviewWindowBuilder::new(
                    &app,
                    label,
                    tauri::WebviewUrl::App("index.html?reader=1".into()),
                )
                .title("WAO · 阅读")
                .inner_size(740., 760.)
                .build()?;
            }
            return Ok(Value::Null);
        }
        if action == "lock" {
            *guard = None;
            drop(guard);
            for (label, w) in app.webview_windows() {
                if label.starts_with("reader-") || label == "online" {
                    let _ = w.destroy();
                }
            }
            return Ok(Value::Null);
        }
        if action == "fetch_asset" || action == "send_asset" {
            let client = v.client.clone().ok_or("请重新登录")?;
            let key = text(&args, "key")?;
            let payload: String = v.db.query_row(
                "SELECT payload FROM records WHERE id=? AND (deadline=0 OR deadline>?)",
                (key, now()),
                |r| r.get(0),
            )?;
            let record: Value = serde_json::from_str(&payload)?;
            if action == "fetch_asset" {
                let path = text(&args, "path")?;
                let parts: Vec<_> = path.split('/').collect();
                if parts.len() != 5
                    || !parts[0].is_empty()
                    || parts[1] != "api"
                    || !matches!(
                        (parts[2], parts[4]),
                        ("images", "raw") | ("files", "download")
                    )
                    || parts[3].is_empty()
                    || !parts[3]
                        .bytes()
                        .all(|x| x.is_ascii_alphanumeric() || x == b'-' || x == b'_')
                    || !record["value"].to_string().contains(path)
                {
                    return Err("附件地址无效".into());
                }
                drop(guard);
                let response = client
                    .get(format!("https://wao.wayuwa.cn{path}"))
                    .send()?
                    .error_for_status()?;
                if response
                    .headers()
                    .get("content-type")
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|t| t.starts_with("application/json"))
                {
                    return Err("附件不可用".into());
                }
                let bytes = response.bytes()?;
                let id = hash(&bytes);
                let mut guard = state.lock().map_err(|_| "工作区已锁定")?;
                let vault = guard
                    .as_mut()
                    .filter(|v| v.profile == profile)
                    .ok_or("账号已切换")?;
                vault.db.execute(
                    "INSERT OR IGNORE INTO assets VALUES (?,?)",
                    (&id, bytes.as_ref()),
                )?;
                return Ok(json!(id));
            }
            if !matches!(record["value"]["kind"].as_str(), Some("doc" | "note")) {
                return Err("仅支持小记与文档".into());
            }
            let id = text(&args, "hash")?;
            let attachment = record["files"]
                .as_array()
                .and_then(|f| f.iter().find(|x| x["hash"] == id))
                .ok_or("附件无效")?;
            let name = text(attachment, "name")?.to_string();
            let bytes: Vec<u8> =
                v.db.query_row("SELECT data FROM assets WHERE hash=?", [id], |r| r.get(0))?;
            if hash(&bytes) != id {
                return Err("附件校验失败".into());
            }
            drop(guard);
            use reqwest::blocking::multipart::{Form, Part};
            let form = Form::new()
                .text("privateNote", "true")
                .part("file", Part::bytes(bytes).file_name(name));
            let reply: Value = client
                .post(format!("{HOST}/files"))
                .multipart(form)
                .send()?
                .error_for_status()?
                .json()?;
            if reply["code"] != 0 {
                return Err("附件上传未确认".into());
            }
            return Ok(json!(format!(
                "/api/files/{}/download",
                text(&reply["data"], "id")?
            )));
        }
        if matches!(
            action.as_str(),
            "sync/bootstrap" | "sync/push" | "sync/pull" | "sync/status" | "backups"
        ) {
            let c = v.client.clone().ok_or("请联网登录")?;
            let identity = info(v)?;
            let mut payload = args;
            for k in ["account", "member", "device"] {
                payload[k] = identity[k].clone()
            }
            drop(guard);
            let mut response = request(&c, &action, &payload)?;
            if matches!(action.as_str(), "sync/bootstrap" | "sync/pull") {
                let guard = state.lock().map_err(|_| "工作区已锁定")?;
                let vault = guard
                    .as_ref()
                    .filter(|v| v.profile == profile)
                    .ok_or("账号已切换")?;
                let items = response["items"].as_array().ok_or("无效的增量目录")?;
                if !items.is_empty() {
                    response["renewed"] = json!(renewed(&vault.db, items)?)
                }
            }
            return Ok(response);
        }
        handle(v, &action, &args)
    })
    .await
    .map_err(|_| "本地操作中断".to_string())?
    .map_err(|e| e.to_string())
}

pub fn run() {
    tauri::Builder::default()
        .manage(State::default())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::Builder::new().build())
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .invoke_handler(tauri::generate_handler![workspace])
        .setup(|app| {
            use tauri::{menu::MenuBuilder, tray::TrayIconBuilder};
            let menu = MenuBuilder::new(app)
                .text("open", "打开 WAO")
                .text("note", "快速小记")
                .text("task", "添加任务")
                .separator()
                .quit()
                .build()?;
            TrayIconBuilder::with_id("mac")
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .on_menu_event(|app, event| {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.show();
                        let _ = w.set_focus();
                        let _ = w.emit("quick", event.id().as_ref());
                    }
                })
                .build(app)?;
            Ok(())
        })
        .on_window_event(|w, e| {
            if w.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = e {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("WAO 启动失败")
        .run(|app, event| {
            if let tauri::RunEvent::Reopen { .. } = event {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retention_covers_days_weeks_and_months() {
        let mut times: Vec<_> = (0..420).map(|day| 1_800_000_000 - day * 86400).collect();
        let keep = retained(&mut times);
        assert!(times[..30].iter().all(|s| keep.contains(s)));
        assert!(keep.len() <= 54 && keep.len() > 30);
        assert!(times[300..360].iter().any(|s| keep.contains(s)));
        assert!(!keep.contains(&times[419]));
    }
    #[test]
    fn encrypted_restart_search_expiry_and_recovery() -> Result<()> {
        let dir = std::env::temp_dir().join(random()?);
        fs::create_dir(&dir)?;
        let file = dir.join("workspace.db");
        let key = random()?;
        let recovery = random()?;
        let mut db = connect(&file, &key, false)?;
        let row = json!({"key":"a","value":{"kind":"note","title":"旅行计划","body":"春天去杭州西湖"},"operation":"pending"});
        commit(
            &mut db,
            &json!([row,{"key":"b","value":{"title":"过期","shared":true},"deadline":now()-1}]),
        )?;
        assert!(commit(&mut db, &json!([{"key":"a","purge":true},{}])).is_err());
        assert!(renewed(&db, &[json!({"id":"unrelated","kind":"note"})])?.is_empty());
        drop(db);
        assert!(!fs::read(&file)?
            .windows(12)
            .any(|w| w == "旅行计划".as_bytes()));
        assert!(connect(&file, &recovery, true).is_err());
        let db = connect(&file, &key, false)?;
        for q in ["", "杭州", "杭州西湖", "旅行"] {
            assert_eq!(list(&db, q)?, vec![row.clone()]);
        }
        let copy = dir.join("backup");
        snapshot(&db, &copy, &recovery)?;
        assert!(connect(&copy, &key, true).is_err());
        assert_eq!(list(&connect(&copy, &recovery, true)?, "西湖")?, vec![row]);
        drop(db);
        fs::remove_dir_all(dir)?;
        Ok(())
    }
}
