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
    let name = HSTRING::from(format!("cn.wayuwa.wao.desktop.v1/{id}"));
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
