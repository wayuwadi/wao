// Only the native picker and Finder mint root handles. The WebView never supplies a path.
use super::{connect, hash, random, read, set, text, Result};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Read, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
    sync::Mutex,
};

const LIMIT: usize = 2 * 1024 * 1024;
pub static INBOX: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

#[derive(Default)]
pub struct Files {
    paths: HashMap<String, PathBuf>,
    drafts: Option<Connection>,
}

pub fn picker(action: &str) -> Option<PathBuf> {
    match action {
        "pick" => rfd::FileDialog::new().pick_file(),
        "folder" => rfd::FileDialog::new().pick_folder(),
        _ => None,
    }
}

fn snapshot(path: &Path) -> Result<Value> {
    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err("请选择普通文本文件".into());
    }
    let mut bytes = Vec::new();
    file.take((LIMIT + 1) as u64).read_to_end(&mut bytes)?;
    let partial = bytes.len() > LIMIT;
    bytes.truncate(LIMIT);
    let version = hash(&bytes);
    let bom = bytes.starts_with(&[239, 187, 191]);
    let data = &bytes[if bom { 3 } else { 0 }..];
    let content = match std::str::from_utf8(data) {
        Ok(s) if !s.contains('\0') => s,
        Err(e) if partial && e.error_len().is_none() && !data.contains(&0) => {
            std::str::from_utf8(&data[..e.valid_up_to()])?
        }
        _ => return Err("无法读取二进制或非 UTF-8 文件".into()),
    };
    let lf = content.replace("\r\n", "\n");
    let mixed = lf.contains('\r')
        || (content.contains("\r\n")
            && content.matches('\n').count() != content.matches("\r\n").count());
    let reason = if partial {
        "大文件仅显示前 2 MB"
    } else if mixed {
        "混合或旧式换行符"
    } else if meta.nlink() > 1 {
        "文件存在硬链接"
    } else if meta.permissions().readonly() {
        "文件没有写权限"
    } else {
        ""
    };
    Ok(
        json!({"text":lf,"version":version,"bom":bom,"crlf":content.contains("\r\n"),"reason":reason}),
    )
}

fn save(path: &Path, args: &Value) -> Result<Value> {
    let disk = snapshot(path)?;
    let version = text(args, "version")?;
    if disk["version"] != version {
        return Ok(json!({"conflict":disk}));
    }
    if disk["reason"] != "" {
        return Err("该文件仅供阅读".into());
    }
    let mut content = text(args, "text")?.to_owned();
    if content.contains(['\0', '\r']) {
        return Err("内容含不支持的字符".into());
    }
    if disk["crlf"] == true {
        content = content.replace('\n', "\r\n");
    }
    if disk["bom"] == true {
        content.insert(0, '\u{feff}');
    }
    if content.len() > LIMIT {
        return Err("保存内容超过 2 MB，请缩短后重试".into());
    }
    let original = File::options()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW_ANY | libc::O_NONBLOCK)
        .open(path)?;
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().ok_or("目录不可用")?)?;
    tmp.write_all(content.as_bytes())?;
    // Keep the ACL, mode and Finder attributes across the atomic rename.
    if unsafe {
        libc::fcopyfile(
            original.as_raw_fd(),
            tmp.as_file().as_raw_fd(),
            std::ptr::null_mut(),
            libc::COPYFILE_METADATA,
        )
    } != 0
    {
        return Err(std::io::Error::last_os_error().into());
    }
    tmp.as_file().sync_all()?;
    let last = snapshot(path)?;
    if last != disk || original.metadata()?.ino() != fs::symlink_metadata(path)?.ino() {
        return Ok(json!({"conflict":last}));
    }
    tmp.persist(path).map_err(|e| e.error)?;
    Ok(json!({"version":hash(content.as_bytes())}))
}

impl Files {
    fn grant(&mut self, path: PathBuf) -> Result<Value> {
        let meta = fs::symlink_metadata(&path)?;
        if (!meta.is_file() && !meta.is_dir()) || path.canonicalize()? != path {
            return Err("不支持链接或特殊文件".into());
        }
        let id = random()?;
        let item = json!({"id":id,"name":path.file_name().unwrap_or_default().to_string_lossy(),"dir":meta.is_dir()});
        self.paths.insert(id, path);
        Ok(item)
    }

    // Search names only. Bound traversal even if the user picked their home directory.
    fn search(&mut self, root: &Path, query: &str) -> Result<Value> {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return Err("请输入文件名".into());
        }
        let mut todo = vec![root.to_owned()];
        let mut hits = Vec::new();
        let mut scanned = 0;
        let mut partial = false;
        let start = std::time::Instant::now();
        'outer: while let Some(dir) = todo.pop() {
            if dir.canonicalize().ok().as_ref() != Some(&dir) {
                continue;
            }
            let Ok(list) = fs::read_dir(dir) else {
                partial = true;
                continue;
            };
            for entry in list.flatten() {
                scanned += 1;
                if scanned > 30000 || hits.len() >= 200 || start.elapsed().as_secs() >= 2 {
                    partial = true;
                    break 'outer;
                }
                let Ok(kind) = entry.file_type() else {
                    continue;
                };
                let name = entry.file_name();
                if kind.is_dir()
                    && !matches!(
                        name.to_str(),
                        Some(".git" | "node_modules" | "target" | ".cache")
                    )
                {
                    todo.push(entry.path());
                } else if kind.is_file() && name.to_string_lossy().to_lowercase().contains(&q) {
                    if let Ok(mut item) = self.grant(entry.path()) {
                        item["relative"] =
                            json!(entry.path().strip_prefix(root)?.to_string_lossy());
                        hits.push(item);
                    }
                }
            }
        }
        Ok(json!({"items":hits, "partial":partial}))
    }

    pub fn run(
        &mut self,
        db_path: &Path,
        key: &str,
        op: &str,
        args: &Value,
        picked: Option<PathBuf>,
    ) -> Result<Value> {
        match op {
            "pick" | "folder" => {
                return match picked {
                    Some(path) => self.grant(path.canonicalize()?),
                    None => Ok(Value::Null),
                }
            }
            "inbox" => {
                let paths = std::mem::take(&mut *INBOX.lock().map_err(|_| "文件列表不可用")?);
                let mut result = vec![];
                for p in paths {
                    result.push(self.grant(p.canonicalize()?)?);
                }
                return Ok(json!(result));
            }
            "release" => {
                self.paths.clear();
                return Ok(Value::Null);
            }
            _ => {}
        }
        let id = text(args, "id")?;
        if !super::valid(id) {
            return Err("文件标识无效".into());
        }
        if self.drafts.is_none() {
            self.drafts = Some(connect(db_path, key, false)?);
        }
        let db = self.drafts.as_ref().ok_or("草稿库不可用")?;
        if op == "locate" {
            let path = read(db, &format!("ref:{id}"))?.ok_or("请在保存引用的 Mac 和账号上打开")?;
            return self.grant(path.into());
        }
        let path = self.paths.get(id).ok_or("请重新选择文件")?.clone();
        if op != "draft" && path.canonicalize()? != path {
            return Err("路径已改变，请重新选择".into());
        }
        let key = format!("draft:{}", hash(path.as_os_str().as_encoded_bytes()));
        match op {
            "search" => self.search(&path, text(args, "query")?),
            "list" => {
                let mut items = Vec::new();
                for e in fs::read_dir(path)? {
                    let e = e?;
                    let t = e.file_type()?;
                    if t.is_symlink()
                        || (!t.is_dir() && !t.is_file())
                        || matches!(e.file_name().to_str(), Some(".git" | ".DS_Store"))
                    {
                        continue;
                    }
                    if items.len() == 10000 {
                        return Err("此目录超过一万项，请直接选择子目录".into());
                    }
                    items.push(self.grant(e.path())?);
                }
                Ok(json!(items))
            }
            "read" => {
                let mut data = snapshot(&path)?;
                if let Some(raw) = read(db, &key)? {
                    data["draft"] = serde_json::from_str(&raw)?;
                }
                Ok(data)
            }
            "bookmark" => {
                let token = random()?;
                set(
                    db,
                    &format!("ref:{token}"),
                    path.to_str().ok_or("文件名无法编码")?,
                )?;
                Ok(json!(token))
            }
            "draft" => {
                if args["draft"].is_null() {
                    db.execute("DELETE FROM settings WHERE id=?", [key])?;
                } else {
                    let draft = &args["draft"];
                    if text(draft, "text")?.len() > LIMIT * 2
                        || !super::valid(text(draft, "version")?)
                    {
                        return Err("草稿过大或版本无效".into());
                    }
                    set(db, &key, &draft.to_string())?;
                }
                Ok(Value::Null)
            }
            "save" => {
                let result = save(&path, args)?;
                if result["version"].is_string() {
                    db.execute("DELETE FROM settings WHERE id=?", [key])?;
                }
                Ok(result)
            }
            _ => Err("不支持的文件操作".into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    #[test]
    fn save_keeps_encoding_mode_and_detects_external_change() -> Result<()> {
        let root = tempfile::tempdir()?;
        let file = root.path().canonicalize()?.join("配置.json");
        fs::write(&file, "\u{feff}{}\r\n")?;
        fs::set_permissions(&file, fs::Permissions::from_mode(0o640))?;
        let disk = snapshot(&file)?;
        assert_eq!(disk["text"], "{}\n");
        let args = json!({"version":disk["version"],"text":"[]\n"});
        let written = save(&file, &args)?;
        assert_eq!(fs::read_to_string(&file)?, "\u{feff}[]\r\n");
        assert_eq!(fs::metadata(&file)?.mode() & 0o777, 0o640);
        assert_eq!(written["version"], snapshot(&file)?["version"]);
        fs::write(&file, "different")?;
        assert_eq!(save(&file, &args)?["conflict"]["text"], "different");
        assert_eq!(fs::read_to_string(&file)?, "different");
        Ok(())
    }

    #[test]
    fn draft_and_reference_survive_restart_without_accepting_paths() -> Result<()> {
        let root = tempfile::tempdir()?;
        let dir = root.path().canonicalize()?;
        let file = dir.join("SKILL.md");
        fs::write(&file, "hello")?;
        symlink(&file, dir.join("outside"))?;
        let db = dir.join("test.db");
        let key = random()?;
        let mut f = Files::default();
        let folder = f.run(&db, &key, "folder", &Value::Null, Some(dir.clone()))?;
        fs::create_dir(dir.join("nested"))?;
        fs::write(dir.join("nested/index.ts"), "let x")?;
        let hits = f.run(
            &db,
            &key,
            "search",
            &json!({"id":folder["id"],"query":"INDEX"}),
            None,
        )?;
        assert_eq!(hits["items"][0]["relative"], "nested/index.ts");
        let list = f.run(&db, &key, "list", &folder, None)?;
        assert!(list
            .as_array()
            .unwrap()
            .iter()
            .all(|n| n["name"] != "outside"));
        let item = list
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["name"] == "SKILL.md")
            .unwrap();
        assert!(f.run(&db, &key, "read", &json!({"id":file}), None).is_err());
        let token = f.run(&db, &key, "bookmark", item, None)?;
        let args = json!({"id":item["id"],"draft":{"version":hash(b"hello"),"text":"private reader draft"}});
        f.run(&db, &key, "draft", &args, None)?;
        drop(f);
        assert!(!String::from_utf8_lossy(&fs::read(&db)?).contains("private reader draft"));
        let mut f = Files::default();
        assert!(f.run(&db, &key, "read", item, None).is_err());
        let recovered = f.run(&db, &key, "locate", &json!({"id":token}), None)?;
        let disk = f.run(&db, &key, "read", &recovered, None)?;
        assert_eq!(disk["draft"], args["draft"]);
        f.run(
            &db,
            &key,
            "save",
            &json!({"id":recovered["id"],"version":disk["version"],"text":"new"}),
            None,
        )?;
        assert!(f.run(&db, &key, "read", &recovered, None)?["draft"].is_null());
        fs::remove_file(&file)?;
        symlink(&db, &file)?;
        assert!(f.run(&db, &key, "read", &recovered, None).is_err());
        Ok(())
    }

    #[test]
    fn refuses_binary_truncated_and_mixed_newlines() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().canonicalize()?.join("file");
        for bytes in [b"a\0b".to_vec(), vec![255]] {
            fs::write(&path, bytes)?;
            assert!(snapshot(&path).is_err());
        }
        for data in ["ab\r\nc\n".to_string(), "好".repeat(LIMIT / 3 + 1)] {
            fs::write(&path, &data)?;
            let disk = snapshot(&path)?;
            assert_ne!(disk["reason"], "");
            assert!(save(&path, &json!({"text":"","version":disk["version"]})).is_err());
            assert_eq!(fs::read_to_string(&path)?, data);
        }
        Ok(())
    }
}
