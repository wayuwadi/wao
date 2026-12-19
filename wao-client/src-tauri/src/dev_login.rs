// Only compiled into the Mac debug app. Never import previous keychain items
// or persist an account password. The server remains authoritative on resume.
use super::{connect as connect_db, hash, json, open, open_local_db, random, text, valid, Client, OpenedVault, Result, Value, HOST};
use reqwest::cookie::{CookieStore, Jar};
use std::{
    fs,
    io::{ErrorKind, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::Path,
    sync::Arc,
    time::Duration,
};

const SESSION: &str = "session.db";

// The same access policy as the release build, with no interactive requests.
pub(super) enum Keychain {
    Once,
    Silent,
}
impl Keychain {
    pub(super) fn local_secret(&mut self, root: &Path, id: &str, create: bool) -> Result<String> {
        secret(root, id, create)
    }
}

fn secret(root: &Path, id: &str, create: bool) -> Result<String> {
    if !valid(id.strip_prefix("recovery-").unwrap_or(id))
        && !matches!(id, "local" | "recovery-local" | "session")
    {
        return Err("无效开发版密钥名称".into());
    }
    let dir = root.join("keys");
    let path = dir.join(id);
    if create {
        fs::DirBuilder::new()
            .mode(0o700)
            .recursive(true)
            .create(&dir)?;
    }
    let meta = dir.symlink_metadata()?;
    if !meta.is_dir() || meta.mode() & 0o077 != 0 {
        return Err("请检查开发版密钥目录权限".into());
    }
    if create && !path.try_exists()? {
        let mut tmp = tempfile::NamedTempFile::new_in(&dir)?;
        tmp.write_all(random()?.as_bytes())?;
        tmp.as_file().sync_all()?;
        if let Err(e) = tmp.persist_noclobber(&path) {
            if e.error.kind() != ErrorKind::AlreadyExists {
                return Err(e.error.into());
            }
        }
    }
    let meta = path
        .symlink_metadata()
        .map_err(|_| "开发版密钥缺失，原缓存已保留")?;
    if !meta.is_file() || meta.mode() & 0o077 != 0 {
        return Err("开发版密钥权限异常".into());
    }
    let key = fs::read_to_string(path)?;
    if !valid(&key) {
        return Err("开发版密钥无效，原缓存已保留".into());
    }
    Ok(key)
}

pub fn pause(root: &Path) -> Result<()> {
    match fs::remove_file(root.join(SESSION)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
}

pub fn forget(root: &Path, _: &str) -> Result<()> {
    pause(root)
}

fn load(root: &Path) -> Result<Option<Value>> {
    let path = root.join(SESSION);
    if !path.try_exists()? {
        return Ok(None);
    }
    let db = connect_db(&path, &secret(root, "session", false)?, true)?;
    let value = super::read(&db, "resume")?.ok_or("请重新输入 WAO 账号密码")?;
    Ok(Some(serde_json::from_str(&value)?))
}

pub fn hint(root: &Path, _: &str) -> Result<Value> {
    Ok(match load(root)? {
        Some(record) => json!({"email":text(&record, "email")?, "auto":true}),
        None => Value::Null,
    })
}

fn store(root: &Path, email: &str, profile: &str, jar: &Jar) -> Result<()> {
    let cookies = jar
        .cookies(&format!("{HOST}/auth/session").parse()?)
        .ok_or("未获取登录会话")?;
    let cookie = cookies
        .to_str()?
        .split(';')
        .map(str::trim)
        .find(|pair| pair.starts_with("WAO_SESSION=") || pair.starts_with("SESSION="))
        .ok_or("无法保留开发版会话，请取消自动登录后重试")?;
    let tmp = tempfile::NamedTempFile::new_in(root)?;
    let db = connect_db(tmp.path(), &secret(root, "session", true)?, false)?;
    super::set(
        &db,
        "resume",
        &json!({"email":email, "profile":profile, "cookie":cookie}).to_string(),
    )?;
    drop(db);
    tmp.persist(root.join(SESSION))?;
    Ok(())
}

pub(super) fn resume(client: &Client, jar: &Jar, record: &Value) -> Result<Value> {
    let url = format!("{HOST}/auth/session");
    jar.add_cookie_str(
        &format!("{}; Secure; HttpOnly; Path=/", text(record, "cookie")?),
        &url.parse()?,
    );
    let response = client
        .get(url)
        .timeout(std::time::Duration::from_secs(12))
        .send()?;
    if response.status().as_u16() == 401 {
        return Err("会话过期，请重新登录".into());
    }
    let body: Value = response.error_for_status()?.json()?;
    if body["code"] != 0 || !body["data"]["accountId"].is_string() {
        return Err("会话过期，请重新登录".into());
    }
    Ok(body["data"].clone())
}

#[allow(dead_code)]
pub(super) fn can_connect(root: &Path, profile: &str) -> bool {
    profile != "local"
        && valid(profile)
        && load(root)
            .ok()
            .flatten()
            .is_some_and(|record| record["profile"] == profile)
}

#[allow(dead_code)]
pub(super) fn connect(
    root: &Path,
    _: &str,
    profile: &str,
) -> Result<(Client, Arc<Jar>, Value)> {
    if profile == "local" || !valid(profile) {
        return Err("独立本地空间无需联网".into());
    }
    let record = load(root)?.ok_or("请先登录一次以启用本机快速连接")?;
    if record["profile"] != profile {
        return Err("登录账号已变化，请重新输入 WAO 账号密码".into());
    }
    let cookies = Arc::new(Jar::default());
    let client = Client::builder()
        .cookie_provider(cookies.clone())
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(45))
        .build()?;
    let auth = resume(&client, &cookies, &record)?;
    let account = text(&auth, "accountId")?;
    let member = text(&auth["member"], "id")?;
    let actual_profile = hash(format!("{account}\0{member}").as_bytes());
    if actual_profile != profile {
        return Err("账号身份已变化，请重新输入 WAO 账号密码".into());
    }
    let identity = json!({
        "account": account,
        "member": member,
        "name": auth["member"]["name"],
        "auth": auth
    });
    Ok((client, cookies, identity))
}

pub fn login(
    root: &Path,
    _: &str,
    args: &Value,
    active: &str,
    _: impl FnOnce() -> Result<()>,
) -> Result<OpenedVault> {
    if !args["email"].is_string() {
        let (opened, _) = open(root.to_owned(), args, &mut Keychain::Once, None)?;
        pause(root)?;
        return Ok(opened);
    }
    let email = text(args, "email")?.trim();
    let saved = args["saved"] == true;
    let automatic = args["automatic"] == true;
    // Only the native store can supply a session. Never accept a cookie from IPC.
    let credentials = if saved {
        let record = load(root)?.ok_or("请重新输入 WAO 账号密码")?;
        if record["email"] != email {
            return Err("登录账号已变化".into());
        }
        if args["localFirst"] == true {
            if let Some(target_profile) = record["profile"].as_str().filter(|p| valid(p)) {
                if root.join(format!("{target_profile}.db")).exists() {
                    if !active.is_empty() && active != target_profile {
                        return Err("请使用原账号重新登录，当前草稿已保留".into());
                    }
                    let (opened, _) =
                        open_local_db(root.to_owned(), target_profile, &mut Keychain::Once, None)?;
                    return Ok(opened);
                }
            }
        }
        json!({"email":email, "resume":record})
    } else {
        if automatic {
            return Err("自动登录需要已保存的会话".into());
        }
        json!({"email":email, "password":text(args, "password")?})
    };
    let (opened, _) = open(root.to_owned(), &credentials, &mut Keychain::Once, None)?;
    if !active.is_empty() && active != opened.vault.profile {
        return Err("请使用原账号重新登录，当前草稿已保留".into());
    }
    if !automatic {
        pause(root)?;
        if args["auto"] == true {
            store(root, email, &opened.vault.profile, &opened.vault.cookies)?;
        }
    }
    Ok(opened)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn isolated_workspace_keys_never_replace_missing_or_invalid_keys() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let key = secret(root, "local", true)?;
        assert_eq!(key, secret(root, "local", false)?);
        assert_ne!(key, secret(root, "recovery-local", true)?);
        assert!(secret(root, "../local", true).is_err());
        let path = root.join("keys/local");
        assert_eq!(path.metadata()?.mode() & 0o777, 0o600);
        fs::write(&path, "invalid")?;
        assert!(secret(root, "local", true).is_err());
        assert_eq!(fs::read_to_string(&path)?, "invalid");
        fs::remove_file(&path)?;
        assert!(secret(root, "local", false).is_err());
        assert!(!path.exists());
        Ok(())
    }

    #[test]
    fn resume_retains_only_session_and_lock_clears_it() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path();
        let jar = Jar::default();
        let url = HOST.parse()?;
        jar.add_cookie_str("WAO_SESSION=example; Secure; Path=/", &url);
        jar.add_cookie_str("other=unrelated; Secure; Path=/", &url);
        let email = "test@example.invalid";
        let profile = random()?;
        store(root, email, &profile, &jar)?;
        assert_eq!(hint(root, "")?, json!({"email":email, "auto":true}));
        assert_eq!(
            load(root)?,
            Some(json!({"profile":profile, "email":email, "cookie":"WAO_SESSION=example"}))
        );
        assert!(!String::from_utf8_lossy(&fs::read(root.join(SESSION))?).contains("WAO_SESSION"));
        let wrong = json!({"email":"other@example.invalid","saved":true});
        assert!(login(root, "", &wrong, "", || panic!()).is_err());
        pause(root)?;
        assert_eq!(hint(root, "")?, Value::Null);
        forget(root, "")?;
        Ok(())
    }
}
