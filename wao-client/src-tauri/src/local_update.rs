// Only Mac builds explicitly enrolled by build-mac.sh local-update have a pin.
// No path, public key or installer bytes are accepted from the webview.
use super::Result;
use ring::signature::{UnparsedPublicKey, ED25519};
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{ffi::CString, fs, path::Path, process::Command};

#[derive(Deserialize)]
struct Envelope {
    payload: String,
    signature: String,
}
#[derive(Deserialize)]
pub struct Release {
    pub version: String,
    pub commit: Option<String>,
    pub notes: String,
    sha256: String,
}

fn verify(raw: &[u8], pin: &str, current: &Version) -> Result<Option<Release>> {
    let signed: Envelope = serde_json::from_slice(raw)?;
    UnparsedPublicKey::new(&ED25519, hex::decode(pin)?)
        .verify(signed.payload.as_bytes(), &hex::decode(signed.signature)?)
        .map_err(|_| "本机更新验签失败")?;
    let release: Release = serde_json::from_str(&signed.payload)?;
    Ok(Version::parse(&release.version)?
        .cmp_precedence(current)
        .is_gt()
        .then_some(release))
}

pub fn prepare(home: &Path, current: &Version) -> Result<Option<(Release, Vec<u8>)>> {
    let Some(pin) = option_env!("WAO_LOCAL_UPDATE_PIN") else {
        return Ok(None);
    };
    let dir = home.join("Library/Application Support/WAO-Local-Updater");
    let file = dir.join("latest.json");
    if !file.try_exists()? {
        return Ok(None);
    }
    if file.symlink_metadata()?.len() > 65536 || !file.symlink_metadata()?.is_file() {
        return Err("更新清单异常".into());
    }
    let Some(release) = verify(&fs::read(file)?, pin, current)? else {
        return Ok(None);
    };
    let archive = dir.join("update.zip");
    let meta = archive.symlink_metadata()?;
    if !meta.is_file() || meta.len() > 512 * 1024 * 1024 {
        return Err("更新包异常".into());
    }
    let bytes = fs::read(archive)?;
    release.check_bytes(&bytes)?;
    Ok(Some((release, bytes)))
}

const INSTALLED_TARGETS: [&str; 2] = ["/Applications/WAO.app", "/Applications/WAO Mac.app"];
const BUNDLE_NAMES: [&str; 2] = ["WAO.app", "WAO Mac.app"];

fn resolve_installed_target(current_exe: &Path) -> Option<&'static Path> {
    INSTALLED_TARGETS.iter().map(Path::new).find(|target| {
        current_exe == target.join("Contents/MacOS/wao-client") && !target.is_symlink()
    })
}

fn find_staged_bundle(stage_dir: &Path) -> Option<std::path::PathBuf> {
    BUNDLE_NAMES
        .iter()
        .map(|name| stage_dir.join(name))
        .find(|candidate| candidate.exists())
}

impl Release {
    fn check_bytes(&self, bytes: &[u8]) -> Result<()> {
        if hex::encode(Sha256::digest(bytes)) != self.sha256 {
            return Err("更新包校验失败".into());
        }
        Ok(())
    }

    pub fn install(&self, bytes: &[u8], home: &Path) -> Result<()> {
        self.check_bytes(bytes)?;
        let current_exe = std::env::current_exe()?;
        let target = resolve_installed_target(&current_exe)
            .ok_or("请从应用程序目录打开 WAO")?;
        // Extract the exact verified bytes on the target filesystem. A failed
        // validation or swap leaves the running bundle intact.
        let stage = tempfile::Builder::new()
            .prefix(".wao-install-")
            .tempdir_in("/Applications")?;
        let zip = stage.path().join("verified.zip");
        fs::write(&zip, bytes)?;
        if !Command::new("/usr/bin/ditto")
            .args(["-x", "-k"])
            .arg(zip)
            .arg(stage.path())
            .status()?
            .success()
        {
            return Err("无法验证应用包".into());
        }
        let app = find_staged_bundle(stage.path()).ok_or("无法验证应用包")?;
        if app.is_symlink()
            || !Command::new("/usr/bin/codesign")
                .args(["--verify", "--deep", "--strict"])
                .arg(&app)
                .status()?
                .success()
        {
            return Err("无法验证应用包".into());
        }
        let info = |bundle: &Path, key: &str| -> Result<String> {
            let out = Command::new("/usr/libexec/PlistBuddy")
                .arg("-c")
                .arg(format!("Print :{key}"))
                .arg(bundle.join("Contents/Info.plist"))
                .output()?;
            if !out.status.success() {
                return Err("无法读取应用版本".into());
            }
            Ok(String::from_utf8(out.stdout)?.trim().to_string())
        };
        if info(&app, "CFBundleIdentifier")? != "cn.wayuwa.wao.mac"
            || info(&app, "CFBundleExecutable")? != "wao-client"
            || info(&app, "CFBundleShortVersionString")? != self.version
            || Version::parse(&self.version)?
                .cmp_precedence(&Version::parse(&info(
                    target,
                    "CFBundleShortVersionString",
                )?)?)
                .is_le()
        {
            return Err("安装包身份或版本不符".into());
        }
        let backup = home.join("Library/Application Support/WAO-Local-Updater");
        backup_previous_best_effort(target, &backup);
        swap_contents(target, &app)
    }
}

fn cleanup_stale_backup_temps(backup_dir: &Path) {
    let Ok(entries) = fs::read_dir(backup_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if name.starts_with(".wao-prev-") || name.starts_with(".tmp") {
            let path = entry.path();
            if path.is_dir() {
                let _ = fs::remove_dir_all(&path);
            } else {
                let _ = fs::remove_file(&path);
            }
        }
    }
}

fn backup_previous(target: &Path, backup_dir: &Path) -> Result<()> {
    fs::create_dir_all(backup_dir)?;
    cleanup_stale_backup_temps(backup_dir);
    let tmp = tempfile::Builder::new()
        .prefix(".wao-prev-")
        .tempdir_in(backup_dir)?;
    let archive = tmp.path().join("previous.zip");
    if !Command::new("/usr/bin/ditto")
        .args(["-c", "-k", "--keepParent"])
        .arg(target)
        .arg(&archive)
        .status()?
        .success()
    {
        return Err("无法备份旧版".into());
    }
    let dest = backup_dir.join("previous.zip");
    if let Err(first_err) = fs::rename(&archive, &dest) {
        // 旧版 previous.zip 可能是只读或历史遗留文件，先移除再原子覆盖。
        let _ = fs::remove_file(&dest);
        fs::rename(&archive, &dest).map_err(|_| first_err)?;
    }
    Ok(())
}

// 升级安装前尽力保留旧版 previous.zip；任何备份目录权限/磁盘/覆盖异常仅记日志，绝不阻断已验签新包替换。
fn backup_previous_best_effort(target: &Path, backup_dir: &Path) {
    if let Err(err) = backup_previous(target, backup_dir) {
        eprintln!(
            "wao local_update: previous.zip backup failed (continuing upgrade): {err}"
        );
    }
}

// Keep the application directory (including its Dock bookmark) at the same inode.
fn swap_contents(target: &Path, app: &Path) -> Result<()> {
    let target = target.join("Contents");
    let app = app.join("Contents");
    if target.is_symlink() || app.is_symlink() || !target.is_dir() || !app.is_dir() {
        return Err("安装包目录异常".into());
    }
    let old = CString::new(target.as_os_str().as_encoded_bytes())?;
    let new = CString::new(app.as_os_str().as_encoded_bytes())?;
    // Both paths are NUL-terminated and valid until renamex_np returns.
    if unsafe { libc::renamex_np(old.as_ptr(), new.as_ptr(), libc::RENAME_SWAP) } != 0 {
        return Err(std::io::Error::last_os_error().into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::{
        rand::SystemRandom,
        signature::{Ed25519KeyPair, KeyPair},
    };
    use serde_json::json;
    #[test]
    fn upgrade_keeps_dock_target_and_swaps_complete_contents() {
        use std::os::unix::fs::MetadataExt;
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.app");
        let new = dir.path().join("new.app");
        for path in [&old, &new] {
            fs::create_dir_all(path.join("Contents")).unwrap();
        }
        fs::write(old.join("Contents/version"), "old").unwrap();
        fs::write(new.join("Contents/version"), "new").unwrap();
        let inode = old.metadata().unwrap().ino();
        swap_contents(&old, &new).unwrap();
        assert_eq!(old.metadata().unwrap().ino(), inode);
        assert_eq!(
            fs::read_to_string(old.join("Contents/version")).unwrap(),
            "new"
        );
        assert_eq!(
            fs::read_to_string(new.join("Contents/version")).unwrap(),
            "old"
        );
    }

    #[test]
    fn only_newer_signed_payload_and_matching_archive_are_accepted() {
        let key = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
        let key = Ed25519KeyPair::from_pkcs8(key.as_ref()).unwrap();
        let pin = hex::encode(key.public_key());
        let payload = json!({"version":"2.0.0-alpha.20","notes":"test","sha256":hex::encode(Sha256::digest(b"archive"))}).to_string();
        let mut signed =
            json!({"signature":hex::encode(key.sign(payload.as_bytes())), "payload":payload});
        let raw = signed.to_string();
        let read = |v: &str| verify(raw.as_bytes(), &pin, &Version::parse(v).unwrap()).unwrap();
        let release = read("2.0.0-alpha.9").unwrap();
        assert!(release.check_bytes(b"archive").is_ok());
        assert!(release.check_bytes(b"changed").is_err());
        assert!(read("2.0.0-alpha.20").is_none());
        assert!(read("2.0.0").is_none());
        signed["payload"] = json!(payload.replace("20", "21"));
        assert!(verify(
            signed.to_string().as_bytes(),
            &pin,
            &Version::parse("1.0.0").unwrap()
        )
        .is_err());
    }

    #[test]
    fn resolves_both_wao_and_legacy_wao_mac_bundles() {
        assert_eq!(
            resolve_installed_target(Path::new("/Applications/WAO.app/Contents/MacOS/wao-client")),
            Some(Path::new("/Applications/WAO.app"))
        );
        assert_eq!(
            resolve_installed_target(Path::new(
                "/Applications/WAO Mac.app/Contents/MacOS/wao-client"
            )),
            Some(Path::new("/Applications/WAO Mac.app"))
        );
        assert_eq!(
            resolve_installed_target(Path::new("/tmp/WAO.app/Contents/MacOS/wao-client")),
            None
        );

        let dir = tempfile::tempdir().unwrap();
        assert_eq!(find_staged_bundle(dir.path()), None);
        fs::create_dir_all(dir.path().join("WAO Mac.app")).unwrap();
        assert_eq!(
            find_staged_bundle(dir.path()),
            Some(dir.path().join("WAO Mac.app"))
        );
        fs::create_dir_all(dir.path().join("WAO.app")).unwrap();
        assert_eq!(
            find_staged_bundle(dir.path()),
            Some(dir.path().join("WAO.app"))
        );
    }

    #[test]
    fn backup_previous_cleans_stale_temps_overwrites_existing_and_never_blocks_on_failure() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("WAO.app");
        fs::create_dir_all(target.join("Contents")).unwrap();
        fs::write(target.join("Contents/Info.plist"), "demo").unwrap();

        let backup_dir = dir.path().join("updater");
        let stale = backup_dir.join(".wao-prev-stale");
        fs::create_dir_all(&stale).unwrap();
        fs::write(stale.join("leftover"), "old").unwrap();

        let existing = backup_dir.join("previous.zip");
        fs::write(&existing, "old-zip").unwrap();
        fs::set_permissions(&existing, fs::Permissions::from_mode(0o444)).unwrap();

        backup_previous(&target, &backup_dir).unwrap();
        assert!(!stale.exists());
        assert!(existing.is_file());
        assert!(fs::metadata(&existing).unwrap().len() > 16);

        // 备份目录不可创建时（被同名普通文件占用），尽力备份记录告警但不中断升级。
        let blocked = dir.path().join("blocked-dir");
        fs::write(&blocked, "not-a-dir").unwrap();
        assert!(backup_previous(&target, &blocked).is_err());
        backup_previous_best_effort(&target, &blocked);
    }
}
