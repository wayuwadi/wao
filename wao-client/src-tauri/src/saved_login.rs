// The webview gets only a login hint. A stored password goes directly to the fixed WAO endpoint.
use super::{json, open, text, Keychain, Result, Value, Vault};
use std::{fs, io::ErrorKind, path::Path};

#[cfg(windows)]
const ITEM: &str = "remembered-login-v1";
#[cfg(target_os = "macos")]
const ITEM: &str = "remembered-login-v3";
#[cfg(target_os = "macos")]
const LEGACY: &str = "remembered-login-v2";
#[cfg(target_os = "macos")]
const HINT: &str = "remembered-login-hint-v2";
const ENABLED: &str = "automatic-login-v1";

fn read(service: &str, item: &str, keychain: &mut Keychain) -> Result<Option<Value>> {
    let Some(bytes) = keychain.read(service, item)? else {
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
    let mut keychain = Keychain::Once;
    forget_current(root, service, &mut keychain)?;
    #[cfg(target_os = "macos")]
    {
        // A previous installation may have left an inaccessible legacy item.
        keychain.delete(service, "remembered-login-v1")?;
    }
    Ok(())
}

fn forget_current(root: &Path, service: &str, keychain: &mut Keychain) -> Result<()> {
    pause(root)?;
    keychain.delete(service, ITEM)?;
    #[cfg(target_os = "macos")]
    keychain.delete(service, LEGACY)?;
    #[cfg(windows)]
    return Ok(());
    #[cfg(target_os = "macos")]
    {
        match fs::remove_file(root.join(HINT)) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.into()),
        }
    }
}

fn enabled(root: &Path, record: &Value) -> bool {
    record["auto"] == true
        && record["profile"].as_str().is_some_and(|profile| {
            fs::read_to_string(root.join(ENABLED)).is_ok_and(|marker| marker == profile)
        })
}

#[cfg(target_os = "macos")]
fn read_hint(root: &Path) -> Option<Value> {
    let bytes = fs::read(root.join(HINT)).ok()?;
    let record: Value = serde_json::from_slice(&bytes).ok()?;
    text(&record, "email").ok()?;
    text(&record, "profile").ok()?;
    Some(record)
}

pub fn hint(root: &Path, _service: &str) -> Result<Value> {
    #[cfg(target_os = "macos")]
    let record = read_hint(root);
    #[cfg(windows)]
    let record = read(_service, ITEM, &mut Keychain::Once)?;
    Ok(match record {
        Some(record) => json!({"email": record["email"], "auto": enabled(root, &record)}),
        None => Value::Null,
    })
}

fn store(root: &Path, service: &str, record: &Value, keychain: &mut Keychain) -> Result<()> {
    let bytes = serde_json::to_vec(record)?;
    #[cfg(windows)]
    {
        pause(root)?;
        keychain.save(service, ITEM, &bytes)?;
    }
    #[cfg(target_os = "macos")]
    {
        let mut hint = tempfile::NamedTempFile::new_in(root)?;
        serde_json::to_writer(
            &mut hint,
            &json!({"format":3,"email":record["email"],"profile":record["profile"],"auto":record["auto"]}),
        )?;
        // A successful login must never start another authorization for a write.
        keychain.save(service, ITEM, &bytes)?;
        pause(root)?;
        hint.persist(root.join(HINT))?;
        // Retire only the superseded password item, never the original DB key.
        let _ = Keychain::Silent.delete(service, LEGACY);
    }
    if record["auto"] == true {
        fs::write(root.join(ENABLED), text(record, "profile")?)
            .map_err(|_| "密码已保存，但无法启用自动登录")?;
    }
    Ok(())
}

pub(super) fn workspace_key(
    profile: &str,
    remembered: Option<(&str, &str)>,
    load: impl FnOnce() -> Result<String>,
) -> Result<String> {
    match remembered {
        Some((owner, key)) if owner == profile && super::valid(key) => Ok(key.to_owned()),
        Some(_) => Err("账号身份或本机凭据已变化，请重新输入 WAO 账号密码".into()),
        None => load(),
    }
}

#[cfg(target_os = "macos")]
fn mac_record(
    hint: &Value,
    keychain: &mut Keychain,
    load: impl FnOnce(&str, &mut Keychain) -> Result<Option<Value>>,
    silent_workspace: impl FnOnce(&str) -> Result<String>,
) -> Result<(Value, bool)> {
    let profile = text(hint, "profile")?;
    let legacy = hint["format"] != 3;
    // An older signature may require separate consent for each item. Reserve
    // the prompt for the workspace when it cannot be opened silently.
    let cached = if legacy && super::valid(profile) {
        silent_workspace(profile).ok()
    } else {
        None
    };
    let mut record = if !legacy {
        load(ITEM, keychain)?
    } else if cached.is_some() {
        load(LEGACY, keychain)?
    } else {
        load(LEGACY, &mut Keychain::Silent)
            .map_err(|_| "旧版钥匙串需要分别授权，请输入一次 WAO 账号密码以更新登录凭据")?
    }
    .ok_or("已清除保存的密码，请重新输入 WAO 账号密码")?;
    if record["profile"] != profile {
        return Err("登录账号已变化，请重新输入 WAO 账号密码".into());
    }
    if legacy {
        record["workspaceKey"] = cached.into();
    } else if !record["workspaceKey"].as_str().is_some_and(super::valid) {
        return Err("已保存的凭据不完整，请重新输入 WAO 账号密码".into());
    }
    Ok((record, legacy))
}

fn login_item(email: &str, password: &str, profile: &str, auto: bool, _secret: String) -> Value {
    #[cfg(target_os = "macos")]
    return json!({"email":email, "password":password, "profile":profile, "auto":auto, "workspaceKey":_secret});
    #[cfg(windows)]
    return json!({"email":email, "password":password, "profile":profile, "auto":auto});
}

pub fn login(
    root: &Path,
    service: &str,
    args: &Value,
    active: &str,
    unlock: impl FnOnce() -> Result<()>,
) -> Result<Vault> {
    #[cfg(target_os = "macos")]
    {
        static FALLBACK: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);
        with_login_access(&FALLBACK, args, |keychain| {
            authenticate(root, service, args, active, unlock, keychain)
        })
    }
    #[cfg(windows)]
    authenticate(root, service, args, active, unlock, &mut Keychain::Once)
}

// The startup attempt and its password fallback are separate IPC calls. Keep
// only the account fingerprint across them, never the password or workspace key.
#[cfg(target_os = "macos")]
fn with_login_access<T>(
    fallback: &std::sync::Mutex<Option<String>>,
    args: &Value,
    run: impl FnOnce(&mut Keychain) -> Result<T>,
) -> Result<T> {
    let account = args["email"]
        .as_str()
        .map(|email| super::hash(email.trim().to_lowercase().as_bytes()));
    let previous = fallback.lock().unwrap_or_else(|e| e.into_inner()).take();
    // Native development restarts can happen while the user is in another app.
    // A silent attempt doesn't spend the explicit login's authorization.
    #[cfg(feature = "live-dev")]
    if args["automatic"] == true {
        return run(&mut Keychain::Silent);
    }
    let mut access = if account.is_some() && previous == account && args["password"].is_string() {
        Keychain::Silent
    } else {
        Keychain::Once
    };
    let result = run(&mut access);
    if args["automatic"] == true && result.is_err() && matches!(access, Keychain::Silent) {
        *fallback.lock().unwrap_or_else(|e| e.into_inner()) = account;
    }
    result
}

fn authenticate(
    root: &Path,
    service: &str,
    args: &Value,
    active: &str,
    unlock: impl FnOnce() -> Result<()>,
    keychain: &mut Keychain,
) -> Result<Vault> {
    if !args["email"].is_string() {
        let (vault, _) = open(root.to_owned(), args, keychain, None)?;
        pause(root)?;
        return Ok(vault);
    }
    let email = text(args, "email")?.trim();
    let saved = args["saved"] == true;
    let automatic = args["automatic"] == true;
    if automatic && !saved {
        return Err("自动登录需要已保存的账号".into());
    }
    let (record, migrate) = if saved {
        #[cfg(target_os = "macos")]
        let (record, legacy) = {
            let hint = read_hint(root).ok_or("请重新输入 WAO 账号密码以启用指纹登录")?;
            if hint["email"] != email || (automatic && !enabled(root, &hint)) {
                return Err("登录账号或自动登录设置已变化".into());
            }
            if !automatic {
                unlock()?;
                // In development only, the first manual login after changing
                // signing identity may need consent for the old credential.
                #[cfg(not(feature = "live-dev"))]
                {
                    *keychain = Keychain::Silent;
                }
            }
            mac_record(
                &hint,
                keychain,
                |item, access| read(service, item, access),
                |profile| Keychain::Silent.secret(profile, false),
            )?
        };
        #[cfg(windows)]
        let (record, legacy) = (
            read(service, ITEM, keychain)?.ok_or("已清除保存的密码，请重新输入")?,
            false,
        );
        if record["email"] != email || (automatic && !enabled(root, &record)) {
            return Err("登录账号或自动登录设置已变化".into());
        }
        #[cfg(windows)]
        if !automatic && !enabled(root, &record) {
            unlock()?;
        }
        (record, legacy)
    } else {
        (
            json!({"email":email,"password":text(args,"password")?}),
            false,
        )
    };
    let credentials = json!({"email":email,"password":record["password"]});
    #[cfg(target_os = "macos")]
    let remembered = record["profile"]
        .as_str()
        .zip(record["workspaceKey"].as_str());
    #[cfg(windows)]
    let remembered = None;
    let (vault, _secret) =
        open(root.to_owned(), &credentials, keychain, remembered).map_err(|e| {
            if !saved && e.to_string().starts_with("钥匙串需要授权") {
                "尚未获得工作区授权，请再次点击登录并允许访问钥匙串。".into()
            } else {
                e
            }
        })?;
    if !active.is_empty() && vault.profile != active {
        return Err("请使用原账号重新登录，当前草稿已保留".into());
    }
    if saved && record["profile"] != vault.profile {
        pause(root)?;
        return Err("账号身份已变化，请重新输入密码".into());
    }
    // Migrate only after server authentication and SQLCipher unlock. The
    // combined item lives in Keychain, never in the hint, HTTP body or Vault.
    if !automatic || migrate {
        let auto = automatic || args["auto"] == true;
        if automatic || args["remember"] == true {
            if saved && !migrate && record["auto"] == auto && enabled(root, &record) == auto {
                return Ok(vault);
            }
            let updated = login_item(
                email,
                text(&record, "password")?,
                &vault.profile,
                auto,
                _secret,
            );
            let result = store(root, service, &updated, &mut Keychain::Silent);
            // An optional migration must not invalidate a working old login.
            if !automatic {
                result?;
            }
        } else {
            forget_current(root, service, &mut Keychain::Silent)?;
        }
    }
    Ok(vault)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(all(target_os = "macos", feature = "live-dev"))]
    fn development_restarts_are_silent_and_manual_login_can_request_consent() -> Result<()> {
        let state = std::sync::Mutex::new(None);
        let auto = json!({"email":"demo@example.invalid","saved":true,"automatic":true});
        for _ in 0..2 {
            let result: Result<()> = with_login_access(&state, &auto, |access| {
                assert!(matches!(access, Keychain::Silent));
                Err("permission required".into())
            });
            assert!(result.is_err());
        }
        let manual = json!({"email":"demo@example.invalid","saved":true});
        with_login_access(&state, &manual, |access| {
            assert!(matches!(access, Keychain::Once));
            Ok(())
        })
    }

    #[test]
    #[cfg(all(target_os = "macos", not(feature = "live-dev")))]
    fn password_fallback_shares_the_startup_prompt_only_for_the_same_account() -> Result<()> {
        let auto = json!({"email":"demo@example.invalid","saved":true,"automatic":true});
        for (spent, email, silent) in [
            (true, "demo@example.invalid", true),
            (true, "other@example.invalid", false),
            (false, "demo@example.invalid", false),
        ] {
            let state = std::sync::Mutex::new(None);
            let failed: Result<()> = with_login_access(&state, &auto, |access| {
                assert!(matches!(access, Keychain::Once));
                if spent {
                    *access = Keychain::Silent;
                }
                Err("startup failed".into())
            });
            assert!(failed.is_err());
            let typed = json!({"email":email,"password":"synthetic"});
            with_login_access(&state, &typed, |access| {
                assert_eq!(matches!(access, Keychain::Silent), silent);
                Ok(())
            })?;
            assert!(state.into_inner().unwrap().is_none());
        }
        Ok(())
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn legacy_migration_reserves_at_most_one_prompt_including_password_fallback() -> Result<()> {
        let profile = "a".repeat(64);
        let key = "b".repeat(64);
        let hint = json!({"profile":profile, "email":"demo@example.invalid", "auto":true});
        for (password_locked, workspace_locked) in
            [(false, false), (true, false), (false, true), (true, true)]
        {
            let mut access = Keychain::Once;
            let mut prompts = 0;
            let result = mac_record(
                &hint,
                &mut access,
                |item, policy| {
                    assert_eq!(item, LEGACY);
                    if password_locked {
                        if matches!(policy, Keychain::Silent) {
                            return Err("blocked".into());
                        }
                        prompts += 1;
                        *policy = Keychain::Silent;
                    }
                    Ok(Some(json!({"profile":profile, "password":"synthetic"})))
                },
                |_| {
                    if workspace_locked {
                        Err("blocked".into())
                    } else {
                        Ok(key.clone())
                    }
                },
            );
            let record = if password_locked && workspace_locked {
                assert_eq!(prompts, 0);
                assert!(result.unwrap_err().to_string().contains("输入一次"));
                // The manually entered password is the only fallback.
                json!({"password":"synthetic"})
            } else {
                let (record, migrate) = result?;
                assert!(migrate);
                record
            };
            let remembered = record["profile"]
                .as_str()
                .zip(record["workspaceKey"].as_str());
            let unlocked = workspace_key(&profile, remembered, || {
                assert!(workspace_locked);
                assert!(matches!(access, Keychain::Once));
                prompts += 1;
                Ok(key.clone())
            })?;
            assert_eq!(unlocked, key);
            assert_eq!(prompts, usize::from(password_locked || workspace_locked));
        }
        Ok(())
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn combined_login_opens_original_encrypted_db_without_another_read() -> Result<()> {
        let root = tempfile::tempdir()?;
        let profile = super::super::random()?;
        let key = super::super::random()?;
        let path = root.path().join(format!("{profile}.db"));
        let db = super::super::connect(&path, &key, false)?;
        super::super::set(&db, "draft", "preserved")?;
        drop(db);
        let item = login_item(
            "demo@example.invalid",
            "synthetic",
            &profile,
            true,
            key.clone(),
        );
        let hint = json!({"format":3,"profile":profile,"email":"demo@example.invalid","auto":true});
        let mut access = Keychain::Once;
        let (record, migrate) = mac_record(
            &hint,
            &mut access,
            |id, policy| {
                assert_eq!(id, ITEM);
                *policy = Keychain::Silent;
                Ok(Some(item))
            },
            |_| panic!("combined login accessed the old workspace key"),
        )?;
        assert!(!migrate);
        let remembered = record["profile"]
            .as_str()
            .zip(record["workspaceKey"].as_str());
        let secret = workspace_key(&profile, remembered, || panic!("second keychain access"))?;
        let reopened = super::super::connect(&path, &secret, true)?;
        assert_eq!(
            super::super::read(&reopened, "draft")?.as_deref(),
            Some("preserved")
        );
        assert!(workspace_key(&"c".repeat(64), remembered, || panic!(
            "cross-account fallback"
        ))
        .is_err());
        assert!(
            workspace_key(&profile, Some((&profile, "invalid")), || panic!(
                "broken key fallback"
            ))
            .is_err()
        );
        Ok(())
    }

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
    #[cfg(target_os = "macos")]
    fn mac_login_hint_needs_no_keychain_and_manual_login_unlocks_first() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let service = format!("cn.wayuwa.wao.test.{}", super::super::random()?);
        let args = json!({"email":"test@example.invalid","saved":true});
        assert_eq!(hint(dir.path(), &service)?, Value::Null);
        fs::write(
            dir.path().join(HINT),
            r#"{"email":"test@example.invalid","profile":"sample","auto":false}"#,
        )?;
        assert_eq!(
            hint(dir.path(), &service)?,
            json!({"email":"test@example.invalid","auto":false})
        );
        let result = login(dir.path(), &service, &args, "", || {
            Err("取消测试解锁".into())
        });
        assert_eq!(result.err().unwrap().to_string(), "取消测试解锁");
        let auto = json!({"email":"test@example.invalid","saved":true,"automatic":true});
        let result = login(dir.path(), &service, &auto, "", || {
            panic!("自动登录不应弹出授权")
        });
        assert_eq!(
            result.err().unwrap().to_string(),
            "登录账号或自动登录设置已变化"
        );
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
        let record = login_item(
            "test@example.invalid",
            "temporary-fake",
            &"a".repeat(64),
            true,
            "b".repeat(64),
        );
        #[cfg(target_os = "macos")]
        {
            let mut old = record.clone();
            old.as_object_mut().unwrap().remove("workspaceKey");
            Keychain::Silent.save(&service, LEGACY, &serde_json::to_vec(&old)?)?;
        }
        store(&dir, &service, &record, &mut Keychain::Silent)?;
        #[cfg(target_os = "macos")]
        {
            assert!(read(&service, LEGACY, &mut Keychain::Silent)?.is_none());
            let hint = read_hint(&dir).unwrap();
            assert_eq!(hint["format"], 3);
            assert!(hint.get("password").is_none() && hint.get("workspaceKey").is_none());
        }
        let restored = read(&service, ITEM, &mut Keychain::Silent)?;
        let visible = hint(&dir, &service)?;
        pause(&dir)?;
        let locked = hint(&dir, &service)?;
        forget(&dir, &service)?;
        assert!(read(&service, ITEM, &mut Keychain::Silent)?.is_none());
        fs::remove_dir(dir)?;
        assert!(restored.as_ref() == Some(&record));
        assert_eq!(visible, json!({"email":"test@example.invalid","auto":true}));
        assert_eq!(locked, json!({"email":"test@example.invalid","auto":false}));
        Ok(())
    }
}
