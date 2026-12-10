// Each Windows user owns a non-roaming credential. Never regenerate a key for an existing database.
use super::*;
use windows::{
    core::{factory, HRESULT, HSTRING, PWSTR},
    Security::Credentials::UI::{UserConsentVerificationResult, UserConsentVerifier},
    Win32::{
        Foundation::ERROR_NOT_FOUND, Security::Credentials::*,
        System::WinRT::IUserConsentVerifierInterop,
    },
};
pub(super) fn secret(id: &str, new: bool) -> Result<String> {
    #[cfg(not(feature = "live-dev"))]
    let service = "cn.wayuwa.wao.desktop.v1";
    #[cfg(feature = "live-dev")]
    let service = "cn.wayuwa.wao.livedev.v1";
    let name = HSTRING::from(format!("{service}/{id}"));
    let mut data = std::ptr::null_mut();
    // Windows allocates the complete credential and blob in one buffer.
    match unsafe { CredReadW(&name, CRED_TYPE_GENERIC, None, &mut data) } {
        Ok(()) => {
            let bytes = unsafe {
                let c = &*data;
                let bytes = if c.CredentialBlobSize == 64 && !c.CredentialBlob.is_null() {
                    std::slice::from_raw_parts(c.CredentialBlob, 64).to_vec()
                } else {
                    vec![]
                };
                CredFree(data.cast());
                bytes
            };
            let key = String::from_utf8(bytes)?;
            if !valid(&key) {
                return Err("凭据无效，原始资料已保留".into());
            }
            Ok(key)
        }
        Err(e) if new && e.code() == HRESULT::from_win32(ERROR_NOT_FOUND.0) => {
            let key = random()?;
            let entry = CREDENTIALW {
                Type: CRED_TYPE_GENERIC,
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                TargetName: PWSTR(name.as_ptr().cast_mut()),
                CredentialBlob: key.as_ptr().cast_mut(),
                CredentialBlobSize: key.len() as u32,
                ..Default::default()
            };
            unsafe {
                CredWriteW(&entry, 0)?;
            }
            Ok(key)
        }
        Err(_) => Err("Windows 凭据不可用，原始资料已保留".into()),
    }
}
pub(super) fn unlock(window: &tauri::WebviewWindow) -> Result<()> {
    let verifier: IUserConsentVerifierInterop = factory::<UserConsentVerifier, _>()?;
    let op: windows_future::IAsyncOperation<UserConsentVerificationResult> = unsafe {
        verifier.RequestVerificationForWindowAsync(
            window.hwnd()?,
            &HSTRING::from("解锁 WAO 本地资料"),
        )?
    };
    if op.join()? != UserConsentVerificationResult::Verified {
        return Err("解锁已取消或未配置 Windows Hello".into());
    }
    Ok(())
}

// Login records use a separate namespace from SQLCipher keys. Missing records
// are normal, but a locked or unreadable credential must never be replaced.
fn login_name(service: &str, item: &str) -> HSTRING {
    HSTRING::from(format!("{service}/{item}"))
}

pub(super) fn read_login(service: &str, item: &str) -> Result<Option<Vec<u8>>> {
    let mut ptr = std::ptr::null_mut();
    match unsafe {
        CredReadW(
            &login_name(service, item),
            CRED_TYPE_GENERIC,
            None,
            &mut ptr,
        )
    } {
        Ok(()) => {
            let bytes = unsafe {
                let cred = &*ptr;
                let len = cred.CredentialBlobSize;
                let bytes = if !cred.CredentialBlob.is_null()
                    && len > 0
                    && len <= CRED_MAX_CREDENTIAL_BLOB_SIZE
                {
                    Some(std::slice::from_raw_parts(cred.CredentialBlob, len as usize).to_vec())
                } else {
                    None
                };
                CredFree(ptr.cast());
                bytes
            };
            Ok(Some(bytes.ok_or("登录凭据无效，请重新输入密码")?))
        }
        Err(e) if e.code() == HRESULT::from_win32(ERROR_NOT_FOUND.0) => Ok(None),
        Err(_) => Err("无法读取 Windows 登录凭据，请手动登录".into()),
    }
}

pub(super) fn write_login(service: &str, item: &str, bytes: &[u8]) -> Result<()> {
    if bytes.len() > CRED_MAX_CREDENTIAL_BLOB_SIZE as usize {
        return Err("登录凭据过长，请取消勾选记住密码".into());
    }
    let name = login_name(service, item);
    let entry = CREDENTIALW {
        Type: CRED_TYPE_GENERIC,
        Persist: CRED_PERSIST_LOCAL_MACHINE,
        TargetName: PWSTR(name.as_ptr().cast_mut()),
        CredentialBlob: bytes.as_ptr().cast_mut(),
        CredentialBlobSize: bytes.len() as u32,
        ..Default::default()
    };
    unsafe { CredWriteW(&entry, 0)? };
    Ok(())
}

pub(super) fn delete_login(service: &str, item: &str) -> Result<()> {
    match unsafe { CredDeleteW(&login_name(service, item), CRED_TYPE_GENERIC, None) } {
        Ok(()) => Ok(()),
        Err(e) if e.code() == HRESULT::from_win32(ERROR_NOT_FOUND.0) => Ok(()),
        Err(_) => Err("无法清除 Windows 登录凭据".into()),
    }
}
