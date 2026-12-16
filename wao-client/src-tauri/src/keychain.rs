// A login spans several independent items. Only retry a UI-required operation,
// once across the whole login, never after cancellation or an access denial.
use super::Result;
#[cfg(target_os = "macos")]
use security_framework::{
    base::Result as SecurityResult,
    os::macos::keychain::SecKeychain,
    passwords::{delete_generic_password, get_generic_password, set_generic_password},
};

pub(super) enum Keychain {
    Silent,
    Once,
}

impl Keychain {
    pub(super) fn local_secret(
        &mut self,
        _root: &std::path::Path,
        id: &str,
        new: bool,
    ) -> Result<String> {
        self.secret(id, new)
    }

    pub(super) fn secret(&mut self, id: &str, new: bool) -> Result<String> {
        #[cfg(windows)]
        return super::windows_vault::secret(id, new);
        #[cfg(target_os = "macos")]
        match self.run(|| get_generic_password(super::SERVICE, id)) {
            Ok(bytes) => Ok(String::from_utf8(bytes)?),
            Err(e) if e.code() == ITEM_NOT_FOUND && new => {
                let key = super::random()?;
                self.run(|| set_generic_password(super::SERVICE, id, key.as_bytes()))?;
                Ok(key)
            }
            Err(e) if matches!(e.code(), INTERACTION_REQUIRED | AUTH_FAILED) => {
                if id.starts_with("recovery-") {
                    Err("备份密钥需要钥匙串授权，请点击「立即备份」".into())
                } else {
                    Err("钥匙串需要授权，请输入 WAO 账号密码登录，原始资料已保留".into())
                }
            }
            Err(_) => Err("无法获取钥匙串密钥，原始资料已保留".into()),
        }
    }
}

#[cfg(target_os = "macos")]
const ITEM_NOT_FOUND: i32 = -25300;
#[cfg(target_os = "macos")]
const INTERACTION_REQUIRED: i32 = -25308; // errSecInteractionNotAllowed

// The file-based keychain can report errSecAuthFailed when a silent
// read hits an ACL from an earlier signature.
#[cfg(target_os = "macos")]
const AUTH_FAILED: i32 = -25293;

#[cfg(target_os = "macos")]
impl Keychain {
    fn run<T>(&mut self, mut operation: impl FnMut() -> SecurityResult<T>) -> SecurityResult<T> {
        // The file-based keychain's UI switch is shared. Serialize only the
        // Security calls, never network requests, Touch ID or database work.
        static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _lock = LOCK.lock().unwrap_or_else(|e| e.into_inner());
        if !SecKeychain::user_interaction_allowed()? {
            return operation();
        }
        let result = {
            let _silent = SecKeychain::disable_user_interaction()?;
            operation()
        };
        if matches!(self, Self::Once)
            && matches!(&result, Err(e) if matches!(e.code(), INTERACTION_REQUIRED | AUTH_FAILED))
        {
            *self = Self::Silent;
            return operation();
        }
        result
    }

    pub(super) fn read(&mut self, service: &str, item: &str) -> Result<Option<Vec<u8>>> {
        let silent = matches!(self, Self::Silent);
        match self.run(|| get_generic_password(service, item)) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.code() == ITEM_NOT_FOUND => Ok(None),
            Err(e) if silent && matches!(e.code(), INTERACTION_REQUIRED | AUTH_FAILED) => {
                Err("需要手动授权登录钥匙串".into())
            }
            Err(_) => Err("无法读取登录钥匙串，请输入 WAO 账号密码登录".into()),
        }
    }

    pub(super) fn save(&mut self, service: &str, item: &str, bytes: &[u8]) -> Result<()> {
        self.run(|| set_generic_password(service, item, bytes))
            .map_err(|_| "无法保存到钥匙串，请允许访问或取消勾选记住密码".into())
    }

    pub(super) fn delete(&mut self, service: &str, item: &str) -> Result<()> {
        match self.run(|| delete_generic_password(service, item)) {
            Ok(()) => Ok(()),
            Err(e) if e.code() == ITEM_NOT_FOUND => Ok(()),
            Err(_) => Err("无法清除已保存的密码，请检查钥匙串权限".into()),
        }
    }
}

#[cfg(windows)]
impl Keychain {
    pub(super) fn read(&mut self, service: &str, item: &str) -> Result<Option<Vec<u8>>> {
        super::windows_vault::read_login(service, item)
    }

    pub(super) fn save(&mut self, service: &str, item: &str, bytes: &[u8]) -> Result<()> {
        super::windows_vault::write_login(service, item, bytes)
    }

    pub(super) fn delete(&mut self, service: &str, item: &str) -> Result<()> {
        super::windows_vault::delete_login(service, item)
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use security_framework::base::Error;

    fn protected() -> SecurityResult<bool> {
        if SecKeychain::user_interaction_allowed()? {
            Ok(true)
        } else {
            Err(Error::from_code(INTERACTION_REQUIRED))
        }
    }

    #[test]
    fn login_and_workspace_share_one_prompt_in_either_order() -> Result<()> {
        for login_needs_ui in [false, true] {
            let mut login = Keychain::Once;
            let prompted = login.run(|| {
                if login_needs_ui {
                    protected()
                } else {
                    SecKeychain::user_interaction_allowed()
                }
            })?;
            assert_eq!(prompted, login_needs_ui);
            let workspace = login.run(protected);
            if login_needs_ui {
                assert_eq!(workspace.unwrap_err().code(), INTERACTION_REQUIRED);
            } else {
                assert!(workspace?);
            }
            assert_eq!(
                login.run(protected).unwrap_err().code(),
                INTERACTION_REQUIRED
            );
        }
        Ok(())
    }

    #[test]
    fn background_access_is_silent_and_denials_are_never_retried() {
        let blocked = Keychain::Silent.run(protected).unwrap_err();
        assert_eq!(blocked.code(), INTERACTION_REQUIRED);
        for code in [-128, ITEM_NOT_FOUND] {
            let mut attempts = 0;
            let result: SecurityResult<()> = Keychain::Once.run(|| {
                attempts += 1;
                assert!(!SecKeychain::user_interaction_allowed()?);
                Err(Error::from_code(code))
            });
            assert_eq!(result.unwrap_err().code(), code);
            assert_eq!(attempts, 1);
        }
    }

    #[test]
    fn legacy_acl_gets_one_interactive_attempt_even_when_declined() {
        for code in [-128, AUTH_FAILED] {
            let mut login = Keychain::Once;
            let mut modes = vec![];
            let result: SecurityResult<()> = login.run(|| {
                let interactive = SecKeychain::user_interaction_allowed()?;
                modes.push(interactive);
                Err(Error::from_code(if interactive {
                    code
                } else {
                    AUTH_FAILED
                }))
            });
            assert_eq!(result.unwrap_err().code(), code);
            assert_eq!(modes, [false, true]);
            assert_eq!(
                login.run(protected).unwrap_err().code(),
                INTERACTION_REQUIRED
            );
        }
    }
}
