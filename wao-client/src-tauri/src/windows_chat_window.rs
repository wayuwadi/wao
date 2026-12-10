// Separate the detached chat window into its own Windows taskbar group with a dedicated label.
use super::Result;
use windows::Win32::{
    Foundation::HWND,
    Storage::EnhancedStorage::{PKEY_AppUserModel_ID, PKEY_AppUserModel_RelaunchDisplayNameResource},
    System::Com::StructuredStorage::PROPVARIANT,
    UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow},
};

const CHAT_APP_USER_MODEL_ID: &str = "cn.wayuwa.wao.desktop.chat";
const CHAT_DISPLAY_NAME: &str = "WAO 消息";

pub(super) fn apply_chat_taskbar_identity(window: &tauri::WebviewWindow) -> Result<()> {
    let raw = window.hwnd()?;
    let hwnd = HWND(raw.0);
    let store: IPropertyStore = unsafe { SHGetPropertyStoreForWindow(hwnd)? };
    let id = PROPVARIANT::from(CHAT_APP_USER_MODEL_ID);
    let name = PROPVARIANT::from(CHAT_DISPLAY_NAME);
    unsafe {
        store.SetValue(&PKEY_AppUserModel_ID, &id)?;
        store.SetValue(&PKEY_AppUserModel_RelaunchDisplayNameResource, &name)?;
        store.Commit()?;
    }
    Ok(())
}
