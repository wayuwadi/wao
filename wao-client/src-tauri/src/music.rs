// Official ncm-cli only. Do not expose raw command lines, output or login material to WebView.
use super::{hash, Result};
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

static BUSY: Mutex<()> = Mutex::new(());
const PAGE: usize = 100;
const MAX_BYTES: u64 = 16 * 1024 * 1024;

fn arguments(op: &str, args: &Value) -> Result<Vec<String>> {
    let parts = match op {
        "check" => vec!["login", "--check"],
        "daily" => vec!["recommend", "daily", "--userInput", "查看每日推荐"],
        "likes" => vec!["user", "favorite", "--userInput", "查看我喜欢的音乐"],
        "created" => vec!["playlist", "created", "--userInput", "查看我创建的歌单"],
        "collected" => vec!["playlist", "collected", "--userInput", "查看我收藏的歌单"],
        "search" => {
            let term = args["term"].as_str().unwrap_or("").trim();
            if term.is_empty() || term.chars().count() > 80 || term.chars().any(char::is_control) {
                return Err("请输入 1 到 80 个字符".into());
            }
            return Ok(vec![
                "search".into(),
                "song".into(),
                format!("--keyword={term}"),
                "--userInput".into(),
                format!("搜索歌曲 {term}"),
            ]);
        }
        "pause" | "resume" | "prev" | "next" => vec![op],
        "play" | "tracks" => {
            let id = args["id"].as_str().unwrap_or("");
            let original = args["originalId"].as_str().unwrap_or("");
            let playlist = args["kind"] == "playlist";
            if !valid_id(id, playlist)
                || (op == "play" && !decimal(original))
                || (!playlist && args["kind"] != "song")
            {
                return Err("歌曲或歌单编号无效".into());
            }
            if op == "tracks" && playlist {
                vec![
                    "playlist",
                    "tracks",
                    "--playlistId",
                    id,
                    "--userInput",
                    "查看歌单歌曲",
                ]
            } else if op == "play" {
                vec![
                    "play",
                    if playlist { "--playlist" } else { "--song" },
                    "--encrypted-id",
                    id,
                    "--original-id",
                    original,
                ]
            } else {
                return Err("请选择歌单".into());
            }
        }
        _ => return Err("不支持此音乐操作".into()),
    };
    Ok(parts.into_iter().map(str::to_owned).collect())
}

fn decimal(s: &str) -> bool {
    !s.is_empty() && s.len() <= 20 && s.bytes().all(|b| b.is_ascii_digit())
}
fn valid_id(s: &str, playlist: bool) -> bool {
    (s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())) || (playlist && decimal(s))
}

fn bins(home: &Path) -> Vec<PathBuf> {
    let mut paths = vec![
        home.join(".local/bin"),
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
    ];
    // npm may install next to the actual Node binary behind ~/.local/bin/node.
    if let Ok(node) = paths[0].join("node").canonicalize() {
        if let Some(bin) = node.parent() {
            paths.push(bin.to_owned());
        }
    }
    paths.extend([PathBuf::from("/usr/bin"), PathBuf::from("/bin")]);
    paths
}

fn read_output(stream: impl Read + Send + 'static) -> thread::JoinHandle<std::io::Result<Vec<u8>>> {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        stream.take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
        Ok(bytes)
    })
}

pub fn run(home: &Path, profile: &str, args: &Value, active: impl Fn() -> bool) -> Result<Value> {
    let _busy = BUSY
        .try_lock()
        .map_err(|_| "音乐操作正在进行，请稍后重试")?;
    let op = args["op"].as_str().unwrap_or("");
    let mut argv = arguments(op, args)?;
    let offset = args["offset"].as_u64().unwrap_or(0);
    if offset > 1_000_000 {
        return Err("歌单分页无效".into());
    }
    let paginate = |argv: &mut Vec<String>| {
        argv.extend([
            "--limit".to_string(),
            PAGE.to_string(),
            "--offset".to_string(),
            offset.to_string(),
        ]);
    };
    if matches!(op, "tracks" | "created" | "collected") {
        paginate(&mut argv);
    }
    let key = hash(format!("wao-music/{profile}").as_bytes());
    let paths = bins(home);
    let Some(cli) = paths
        .iter()
        .map(|p| p.join("ncm-cli"))
        .find(|p| p.is_file())
    else {
        return Ok(json!({"status":"install"}));
    };
    let dir = home.join(".local/share/wao-music").join(&key);
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&dir)?;
    let path = std::env::join_paths(paths)?;
    let invoke = |op: &str, argv: Vec<String>| {
        let mut command = Command::new(&cli);
        command
            .args(argv)
            .args(["--output", "json"])
            .current_dir(&dir)
            .env_clear()
            .env("HOME", &dir)
            .env("PATH", &path)
            .env("LANG", "zh_CN.UTF-8")
            .env("NO_COLOR", "1");
        execute(op, command, &active)
    };
    let mut result = invoke(op, argv)?;
    // Some CLI versions return the red-heart playlist descriptor instead of songs.
    if let Some(id) = result["favoriteId"].as_str() {
        let mut tracks = arguments("tracks", &json!({"kind":"playlist","id":id}))?;
        paginate(&mut tracks);
        result = invoke("tracks", tracks)?;
    }
    if op == "check" || matches!(result["status"].as_str(), Some("configure" | "login")) {
        result["key"] = json!(key);
    }
    if result["more"] == true {
        result["nextOffset"] = json!(offset + PAGE as u64);
    }
    Ok(result)
}

fn execute(op: &str, mut command: Command, active: &impl Fn() -> bool) -> Result<Value> {
    if !active() {
        return Err("工作区已切换".into());
    }
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|_| "无法启动 ncm-cli，请检查本机安装")?;
    let stdout = read_output(child.stdout.take().ok_or("无法读取音乐结果")?);
    let stderr = read_output(child.stderr.take().ok_or("无法读取音乐状态")?);
    let start = Instant::now();
    let success = loop {
        if let Some(exit) = child.try_wait()? {
            break exit.success();
        }
        if !active() || start.elapsed() > Duration::from_secs(20) {
            let _ = child.kill();
            let _ = child.wait();
            return Err("音乐操作超时或工作区已切换".into());
        }
        thread::sleep(Duration::from_millis(60));
    };
    let out = stdout.join().map_err(|_| "读取音乐结果中断")??;
    let err = stderr.join().map_err(|_| "读取音乐状态中断")??;
    if !active() {
        return Err("工作区已切换".into());
    }
    if out.len() as u64 > MAX_BYTES || err.len() as u64 > MAX_BYTES {
        return Err("音乐结果过大，请缩小范围".into());
    }
    decode(
        op,
        success,
        &String::from_utf8_lossy(&out),
        &String::from_utf8_lossy(&err),
    )
}

fn decode(op: &str, success: bool, out: &str, err: &str) -> Result<Value> {
    let response = serde_json::from_str::<Value>(out.trim()).ok();
    let data = response.as_ref().unwrap_or(&Value::Null);
    let message = data["message"]
        .as_str()
        .or_else(|| data["error"].as_str())
        .unwrap_or("");
    let has =
        |s: &str| message.contains(s) || err.contains(s) || (response.is_none() && out.contains(s));
    if has("API key 未设置") {
        return Ok(json!({"status":"configure"}));
    }
    if has("请求总量超限") {
        return Err("请求总量超限".into());
    }
    if data["loggedIn"] == false
        || data["code"] == 401
        || ["未登录", "请先登录", "未授权", "登录已过期", "登录失效"]
            .iter()
            .any(|s| has(s))
    {
        return Ok(json!({"status":"login"}));
    }
    if has("不支持") || has("unknown command") || out.starts_with("Usage:") {
        return Err("当前播放器或 CLI 不支持此操作".into());
    }
    if has("版权") || has("不可播") {
        return Err("此曲目暂不可播放，请检查版权或会员权限".into());
    }
    if !success
        || data["success"] == false
        || data["code"].as_i64().is_some_and(|n| !matches!(n, 0 | 200))
    {
        return Err("网易云音乐请求失败，请检查网络和本机授权".into());
    }
    if matches!(op, "check" | "play" | "pause" | "resume" | "prev" | "next") {
        if data["success"] != true && data["code"] != 200 && data["loggedIn"] != true {
            return Err("未收到网易云音乐确认，请检查客户端".into());
        }
        return Ok(json!({"status":"ready"}));
    }
    let playlist = matches!(op, "created" | "collected");
    let Some(rows) = rows(data, playlist, 0) else {
        if op == "likes" {
            let id = number(&data["data"]["id"]);
            if valid_id(&id, true) {
                return Ok(json!({"favoriteId":id}));
            }
        }
        return Err("未识别网易云音乐结果，请检查 CLI 版本".into());
    };
    let items: Vec<_> = rows.iter().filter_map(|v| item(v, playlist)).collect();
    if !rows.is_empty() && items.is_empty() {
        return Err("未识别歌曲或歌单，请检查 CLI 版本".into());
    }
    let more = (playlist || op == "tracks") && rows.len() == PAGE;
    Ok(json!({"status":"ready","items":items,"more":more}))
}

fn rows(data: &Value, playlist: bool, depth: u8) -> Option<&Vec<Value>> {
    if depth > 5 {
        return None;
    }
    if let Some(list) = data.as_array() {
        return Some(list);
    }
    let keys: &[_] = if playlist {
        &["playlists", "playlistList", "playlist"]
    } else {
        &[
            "songs",
            "tracks",
            "dailySongs",
            "songList",
            "resources",
            "playlist",
        ]
    };
    keys.iter()
        .chain(["data", "result", "list", "items", "records"].iter())
        .find_map(|k| data.get(k).and_then(|v| rows(v, playlist, depth + 1)))
}

fn number(v: &Value) -> String {
    v.as_str()
        .map(str::to_owned)
        .or_else(|| v.as_u64().map(|n| n.to_string()))
        .unwrap_or_default()
}
fn item(entry: &Value, playlist: bool) -> Option<Value> {
    let v = entry
        .get(if playlist { "playlist" } else { "song" })
        .filter(|v| v.is_object())
        .unwrap_or(entry);
    let id = number(
        v.get("encryptedId")
            .or_else(|| v.get("id"))
            .unwrap_or(&Value::Null),
    );
    let original = number(
        v.get("originalId")
            .or_else(|| v.get("id"))
            .unwrap_or(&Value::Null),
    );
    if !decimal(&original) {
        return None;
    }
    let name = v["name"].as_str()?.chars().take(160).collect::<String>();
    let artist = v["artists"]
        .as_array()
        .map(|a| {
            a.iter()
                .take(8)
                .filter_map(|a| a["name"].as_str().or_else(|| a.as_str()))
                .collect::<Vec<_>>()
                .join(" / ")
        })
        .unwrap_or_default();
    let available = valid_id(&id, playlist)
        && entry["visible"] != false
        && v["visible"] != false
        && v["plLevel"] != "none"
        && v["privilege"]["plLevel"] != "none";
    Some(json!({
        "kind": if playlist { "playlist" } else { "song" },
        "name": name,
        "artist": artist.chars().take(160).collect::<String>(),
        "id": if available { &id } else { "" },
        "originalId": original
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn commands_are_fixed_and_ids_are_validated() {
        for op in [
            "logout", "config", "diag", "upgrade", "play", "tracks", "search",
        ] {
            assert!(arguments(op, &json!({})).is_err());
        }
        let search = arguments("search", &json!({"term":"--help & song"})).unwrap();
        assert_eq!(search[2], "--keyword=--help & song");
        let mut args = json!({"id":"a".repeat(32),"originalId":"42","kind":"song"});
        assert_eq!(arguments("play", &args).unwrap()[1], "--song");
        assert!(arguments("tracks", &args).is_err());
        args["kind"] = json!("playlist");
        assert_eq!(
            arguments("tracks", &args).unwrap()[..3],
            ["playlist", "tracks", "--playlistId"]
        );
        args["originalId"] = json!("42; echo");
        assert!(arguments("play", &args).is_err());
    }

    #[test]
    fn rejects_unconfirmed_operations_and_private_diagnostics() {
        assert_eq!(
            decode("check", false, "", "[错误] API key 未设置").unwrap()["status"],
            "configure"
        );
        assert_eq!(
            decode(
                "check",
                true,
                r#"{"success":false,"message":"未登录，请执行 ncm-cli login 完成登录"}"#,
                ""
            )
            .unwrap()["status"],
            "login"
        );
        assert_eq!(
            decode(
                "play",
                true,
                r#"{"success":true,"data":{"secret":"private"}}"#,
                ""
            )
            .unwrap(),
            json!({"status":"ready"})
        );
        for s in [
            "",
            "Usage: ncm-cli",
            r#"{"success":false,"message":"private"}"#,
        ] {
            assert!(!decode("pause", true, s, "")
                .unwrap_err()
                .to_string()
                .contains("private"));
        }
        assert!(decode("daily", true, "{}", "").is_err());
        assert_eq!(
            decode("likes", true, r#"{"data":[]}"#, "").unwrap()["items"],
            json!([])
        );
    }

    #[test]
    fn favorites_resolve_to_tracks_and_collections_have_records() {
        let id = "a".repeat(32);
        let fav = json!({"code":200,"data":{"name":"红心","id":id}});
        assert_eq!(
            decode("likes", true, &fav.to_string(), "").unwrap()["favoriteId"],
            id
        );
        let collection =
            json!({"code":200,"data":{"records":[{"name":"旅行","id":id,"originalId":123}]}});
        let result = decode("collected", true, &collection.to_string(), "").unwrap();
        assert_eq!(result["items"][0]["kind"], "playlist");
        assert_eq!(result["items"][0]["name"], "旅行");
        assert_eq!(result["more"], false);
    }

    #[test]
    fn song_metadata_only_and_rights_preserved() {
        let response = json!({"data":{"result":{"songs":[
            {"id":"f".repeat(32),"originalId":9007199254740993u64,"name":"清晨","artists":[{"name":"甲"},{"name":"乙"}],"extra":"private"},
            {"song":{"id":"c".repeat(32),"originalId":"45","name":"夜晚","visible":false}},
            {"name":"缺少明文标识","id":"c".repeat(32)}
        ]}}});
        let data = decode("search", true, &response.to_string(), "").unwrap();
        assert_eq!(data["items"][0]["originalId"], "9007199254740993");
        assert_eq!(data["items"][0]["artist"], "甲 / 乙");
        assert_eq!(data["items"][1]["id"], "");
        assert_eq!(data["items"].as_array().unwrap().len(), 2);
        assert!(!data.to_string().contains("private"));
    }

    #[test]
    fn isolated_process_checks_session_and_keeps_homes_separate() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join(".local/bin");
        fs::create_dir_all(&bin).unwrap();
        let path = bin.join("ncm-cli");
        fs::write(
            &path,
            r#"#!/bin/sh
test "$1" = login && test "$2" = --check && test . -ef "$HOME" || exit 1
echo 'API key 未设置' >&2
exit 1
"#,
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        let check =
            |who: &str, active: bool| run(home.path(), who, &json!({"op":"check"}), || active);
        let first = check("alpha", true).unwrap();
        assert_eq!(first["status"], "configure");
        assert_ne!(first["key"], check("beta", true).unwrap()["key"]);
        assert!(check("alpha", false).is_err());
    }
}
