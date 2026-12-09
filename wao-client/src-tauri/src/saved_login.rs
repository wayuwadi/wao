// The webview gets only a login hint. A stored password goes directly to the fixed WAO endpoint.
use super::{json, open, text, Result, Value, Vault};
#[cfg(target_os = "macos")]
use security_framework::passwords::{
    delete_generic_password, get_generic_password, set_generic_password,
};
use std::{fs, io::ErrorKind, path::Path};

const ITEM: &str = "remembered-login-v1";
const ENABLED: &str = "automatic-login-v1";

fn read(service: &str) -> Result<Option<Value>> {
    #[cfg(target_os = "macos")]
    let bytes = match get_generic_password(service, ITEM) {
        Ok(bytes) => bytes,
        Err(e) if e.code() == -25300 => return Ok(None),
        Err(_) => return Err("无法读取登录钥匙串，请手动登录".into()),
    };
    #[cfg(windows)]
    let Some(bytes) = super::windows_vault::read_login(service, ITEM)?
    else {
        return Ok(None);
    };
    let record: Value = serde_json::from_slice(&bytes).map_err(|_| "请重新输入登录密码")?;
    text(&record, "email")?;
    text(&record, "password")?;
    Ok(Some(record))
}

// A missing marker always means locked. It contains no credentials and is outside the backup DB.
pub fn pause(root: &Path) -> Result<()> {
    match fs::remove_file(root.join(ENABLED)) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(_) => Err("无法关闭自动登录，请检查应用目录权限".into()),
    }
}

pub fn forget(root: &Path, service: &str) -> Result<()> {
    pause(root)?;
    #[cfg(windows)]
    return super::windows_vault::delete_login(service, ITEM);
    #[cfg(target_os = "macos")]
    match delete_generic_password(service, ITEM) {
        Ok(()) => Ok(()),
        Err(e) if e.code() == -25300 => Ok(()),
        Err(_) => Err("无法清除已保存的密码，请检查钥匙串权限".into()),
    }
}

fn enabled(root: &Path, record: &Value) -> bool {
    record["auto"] == true
        && record["profile"].as_str().is_some_and(|profile| {
            fs::read_to_string(root.join(ENABLED)).is_ok_and(|marker| marker == profile)
        })
}

pub fn hint(root: &Path, service: &str) -> Result<Value> {
    Ok(match read(service)? {
        Some(record) => json!({"email": record["email"], "auto": enabled(root, &record)}),
        None => Value::Null,
    })
}

fn store(root: &Path, service: &str, record: &Value) -> Result<()> {
    pause(root)?;
    let bytes = serde_json::to_vec(record)?;
    #[cfg(windows)]
    super::windows_vault::write_login(service, ITEM, &bytes)?;
    #[cfg(target_os = "macos")]
    set_generic_password(service, ITEM, &bytes)
        .map_err(|_| "无法保存到钥匙串，请允许访问或取消勾选记住密码")?;
    if record["auto"] == true {
        fs::write(root.join(ENABLED), text(record, "profile")?)
            .map_err(|_| "密码已保存，但无法启用自动登录")?;
    }
    Ok(())
}

pub fn login(
    root: &Path,
    service: &str,
    args: &Value,
    active: &str,
    unlock: impl FnOnce() -> Result<()>,
) -> Result<Vault> {
    if !args["email"].is_string() {
        let vault = open(root.to_owned(), args)?;
        pause(root)?;
        return Ok(vault);
    }
    let email = text(args, "email")?.trim();
    let saved = args["saved"] == true;
    let automatic = args["automatic"] == true;
    if automatic && !saved {
        return Err("自动登录需要已保存的账号".into());
    }
    let record = if saved {
        let record = read(service)?.ok_or("已清除保存的密码，请重新输入")?;
        if record["email"] != email || (automatic && !enabled(root, &record)) {
            return Err("登录账号或自动登录设置已变化".into());
        }
        if !automatic && !enabled(root, &record) {
            unlock()?;
        }
        record
    } else {
        json!({"email":email,"password":text(args,"password")?})
    };
    let credentials = json!({"email":email,"password":record["password"]});
    let vault = open(root.to_owned(), &credentials)?;
    if !active.is_empty() && vault.profile != active {
        return Err("请使用原账号重新登录，当前草稿已保留".into());
    }
    if saved && record["profile"] != vault.profile {
        pause(root)?;
        return Err("账号身份已变化，请重新输入密码".into());
    }
    // Only change credentials after successful authentication and workspace unlock.
    if !automatic {
        if args["remember"] == true {
            store(
                root,
                service,
                &json!({"email":email,"password":record["password"],
                "profile":vault.profile,"auto":args["auto"] == true}),
            )?;
        } else {
            forget(root, service)?;
        }
    }
    Ok(vault)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_requires_explicit_opt_in_and_the_matching_profile() -> Result<()> {
        let dir = std::env::temp_dir().join(super::super::random()?);
        fs::create_dir(&dir)?;
        let record = json!({"auto":true,"profile":"test-profile"});
        assert!(!enabled(&dir, &record));
        fs::write(dir.join(ENABLED), "another-profile")?;
        assert!(!enabled(&dir, &record));
        fs::write(dir.join(ENABLED), "test-profile")?;
        assert!(enabled(&dir, &record));
        assert!(!enabled(
            &dir,
            &json!({"auto":false,"profile":"test-profile"})
        ));
        pause(&dir)?;
        assert!(!enabled(&dir, &record));
        fs::remove_dir(dir)?;
        Ok(())
    }

    #[test]
    #[cfg_attr(
        target_os = "macos",
        ignore = "uses a disposable macOS login keychain item"
    )]
    fn isolated_login_keychain_roundtrip() -> Result<()> {
        let id = super::super::random()?;
        let dir = std::env::temp_dir().join(&id);
        fs::create_dir(&dir)?;
        let service = format!("cn.wayuwa.wao.test.{id}");
        let record = json!({"email":"test@example.invalid","password":"temporary-fake","profile":"sample","auto":true});
        store(&dir, &service, &record)?;
        let restored = read(&service)?;
        let visible = hint(&dir, &service)?;
        pause(&dir)?;
        let locked = hint(&dir, &service)?;
        forget(&dir, &service)?;
        assert!(read(&service)?.is_none());
        fs::remove_dir(dir)?;
        assert!(restored.as_ref() == Some(&record));
        assert_eq!(visible, json!({"email":"test@example.invalid","auto":true}));
        assert_eq!(locked, json!({"email":"test@example.invalid","auto":false}));
        Ok(())
    }
}
