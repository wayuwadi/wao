// Only Mac builds explicitly enrolled by build-mac.sh local-update have a pin.
// No path, public key or installer bytes are accepted from the webview.
use super::Result;
use ring::signature::{UnparsedPublicKey, ED25519};
use semver::Version;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    ffi::{CString, OsString},
    fs,
    io::Write,
    os::unix::{fs::PermissionsExt, process::CommandExt},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Mutex,
};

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

const CANONICAL_TARGET: &str = "/Applications/WAO.app";
const LEGACY_TARGET: &str = "/Applications/WAO Mac.app";
const INSTALLED_TARGETS: [&str; 2] = [CANONICAL_TARGET, LEGACY_TARGET];
const BUNDLE_NAMES: [&str; 2] = ["WAO.app", "WAO Mac.app"];
const LSREGISTER: &str = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

static PENDING_RELAUNCH_BUNDLE: Mutex<Option<PathBuf>> = Mutex::new(None);

fn set_pending_relaunch_bundle(path: PathBuf) {
    let mut slot = PENDING_RELAUNCH_BUNDLE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    *slot = Some(path);
}

pub(crate) fn take_pending_relaunch_bundle() -> Option<PathBuf> {
    let mut slot = PENDING_RELAUNCH_BUNDLE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    slot.take()
}

fn resolve_installed_target(current_exe: &Path) -> Option<&'static Path> {
    INSTALLED_TARGETS.iter().map(Path::new).find(|target| {
        current_exe == target.join("Contents/MacOS/wao-client") && !target.is_symlink()
    })
}

fn find_staged_bundle(stage_dir: &Path) -> Option<PathBuf> {
    BUNDLE_NAMES
        .iter()
        .map(|name| stage_dir.join(name))
        .find(|candidate| candidate.exists())
}

fn is_regular_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file() && !meta.file_type().is_symlink())
}

fn write_plist_atomic(dir: &Path, dest: &Path, content: &str) -> Result<()> {
    let tmp = tempfile::NamedTempFile::new_in(dir)?;
    tmp.as_file().write_all(content.as_bytes())?;
    let mode = fs::symlink_metadata(dest)
        .map(|meta| meta.permissions().mode() & 0o777)
        .unwrap_or(0o644);
    tmp.as_file()
        .set_permissions(fs::Permissions::from_mode(mode))?;
    tmp.persist(dest).map_err(|err| err.error)?;
    Ok(())
}

fn replace_bundle_paths(
    content: &str,
    legacy_exe: &str,
    canonical_exe: &str,
    legacy_bundle: &str,
    canonical_bundle: &str,
) -> Option<String> {
    let legacy_bundle_tag = format!("<string>{legacy_bundle}</string>");
    let canonical_bundle_tag = format!("<string>{canonical_bundle}</string>");
    let updated = content
        .replace(legacy_exe, canonical_exe)
        .replace(&legacy_bundle_tag, &canonical_bundle_tag);
    (updated != content).then_some(updated)
}

fn migrate_legacy_bundle(legacy: &Path, canonical: &Path) -> Result<bool> {
    if legacy == canonical {
        return Ok(false);
    }
    match fs::symlink_metadata(legacy) {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {}
        Ok(_) => return Ok(false),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(err) => return Err(err.into()),
    }
    match fs::symlink_metadata(canonical) {
        Ok(_) => return Ok(false),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
        Err(err) => return Err(err.into()),
    }
    // Same-volume APFS rename preserves the bundle directory inode for Dock bookmarks.
    fs::rename(legacy, canonical)?;
    Ok(true)
}

fn reconcile_autostart_launch_agents(home: &Path, legacy_bundle: &Path, canonical_bundle: &Path) {
    let agents_dir = home.join("Library/LaunchAgents");
    if !fs::symlink_metadata(&agents_dir)
        .is_ok_and(|meta| meta.is_dir() && !meta.file_type().is_symlink())
    {
        return;
    }
    let Some(legacy_bundle_str) = legacy_bundle.to_str() else {
        return;
    };
    let Some(canonical_bundle_str) = canonical_bundle.to_str() else {
        return;
    };
    let legacy_exe = legacy_bundle.join("Contents/MacOS/wao-client");
    let canonical_exe = canonical_bundle.join("Contents/MacOS/wao-client");
    let (Some(legacy_exe_str), Some(canonical_exe_str)) =
        (legacy_exe.to_str(), canonical_exe.to_str())
    else {
        return;
    };

    let wao_plist = agents_dir.join("WAO.plist");
    if is_regular_file(&wao_plist) {
        match fs::read_to_string(&wao_plist) {
            Ok(content) => {
                if let Some(updated) = replace_bundle_paths(
                    &content,
                    legacy_exe_str,
                    canonical_exe_str,
                    legacy_bundle_str,
                    canonical_bundle_str,
                ) {
                    if let Err(err) = write_plist_atomic(&agents_dir, &wao_plist, &updated) {
                        eprintln!("wao local_update: update WAO.plist failed: {err}");
                    }
                }
            }
            Err(err) => eprintln!("wao local_update: read WAO.plist failed: {err}"),
        }
    }

    let legacy_plist = agents_dir.join("WAO Mac.plist");
    if is_regular_file(&legacy_plist) {
        match fs::read_to_string(&legacy_plist) {
            Ok(content) => {
                if content.contains(legacy_exe_str) || content.contains(legacy_bundle_str) {
                    match fs::symlink_metadata(&wao_plist) {
                        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                            let migrated = content
                                .replace("<string>WAO Mac</string>", "<string>WAO</string>")
                                .replace(legacy_exe_str, canonical_exe_str)
                                .replace(
                                    &format!("<string>{legacy_bundle_str}</string>"),
                                    &format!("<string>{canonical_bundle_str}</string>"),
                                );
                            if let Err(err) = write_plist_atomic(&agents_dir, &wao_plist, &migrated)
                            {
                                eprintln!("wao local_update: migrate WAO Mac.plist failed: {err}");
                            } else if let Err(err) = fs::remove_file(&legacy_plist) {
                                eprintln!("wao local_update: remove WAO Mac.plist failed: {err}");
                            }
                        }
                        Ok(_) => {
                            if let Err(err) = fs::remove_file(&legacy_plist) {
                                eprintln!(
                                    "wao local_update: remove stale WAO Mac.plist failed: {err}"
                                );
                            }
                        }
                        Err(err) => {
                            eprintln!("wao local_update: stat WAO.plist failed: {err}");
                        }
                    }
                }
            }
            Err(err) => eprintln!("wao local_update: read WAO Mac.plist failed: {err}"),
        }
    }
}

fn refresh_launch_services(old_bundle: Option<&Path>, new_bundle: &Path) {
    let lsregister = Path::new(LSREGISTER);
    if !lsregister.is_file() {
        return;
    }
    if let Some(old) = old_bundle {
        let _ = Command::new(lsregister)
            .arg("-u")
            .arg(old)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = Command::new(lsregister)
        .arg("-f")
        .arg(new_bundle)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

fn filter_relaunch_args(args: &[OsString]) -> Vec<OsString> {
    args.iter()
        .filter(|arg| !arg.to_str().is_some_and(|text| text.starts_with("-psn_")))
        .cloned()
        .collect()
}

pub(crate) fn relaunch_bundle(bundle: &Path, args: &[OsString]) -> Result<()> {
    let forwarded = filter_relaunch_args(args);
    let mut open_cmd = Command::new("/usr/bin/open");
    open_cmd.arg("-n").arg(bundle).stdin(Stdio::null());
    if !forwarded.is_empty() {
        open_cmd.arg("--args").args(&forwarded);
    }
    if open_cmd
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|status| status.success())
    {
        return Ok(());
    }
    Command::new(bundle.join("Contents/MacOS/wao-client"))
        .args(&forwarded)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()?;
    Ok(())
}

#[cfg(any(test, not(any(feature = "live-dev", debug_assertions))))]
enum StartupMigrationOutcome {
    Continue,
    Relaunched,
}

#[cfg(any(test, not(any(feature = "live-dev", debug_assertions))))]
fn migrate_legacy_install_with<F>(
    current_exe: &Path,
    legacy_bundle: &Path,
    canonical_bundle: &Path,
    home: Option<&Path>,
    refresh_ls: bool,
    relaunch: F,
) -> StartupMigrationOutcome
where
    F: FnOnce(&Path) -> Result<()>,
{
    if current_exe == canonical_bundle.join("Contents/MacOS/wao-client") {
        if !legacy_bundle.exists() {
            if let Some(home) = home {
                reconcile_autostart_launch_agents(home, legacy_bundle, canonical_bundle);
            }
        }
        return StartupMigrationOutcome::Continue;
    }
    if current_exe != legacy_bundle.join("Contents/MacOS/wao-client") {
        return StartupMigrationOutcome::Continue;
    }
    match migrate_legacy_bundle(legacy_bundle, canonical_bundle) {
        Ok(false) => StartupMigrationOutcome::Continue,
        Err(err) => {
            eprintln!("wao local_update: startup migration skipped: {err}");
            StartupMigrationOutcome::Continue
        }
        Ok(true) => {
            if let Some(home) = home {
                reconcile_autostart_launch_agents(home, legacy_bundle, canonical_bundle);
            }
            if refresh_ls {
                refresh_launch_services(Some(legacy_bundle), canonical_bundle);
            }
            match relaunch(canonical_bundle) {
                Ok(()) => StartupMigrationOutcome::Relaunched,
                Err(err) => {
                    eprintln!("wao local_update: startup relaunch failed, rolling back: {err}");
                    if let Err(rollback_err) = fs::rename(canonical_bundle, legacy_bundle) {
                        eprintln!("wao local_update: rollback rename failed: {rollback_err}");
                    } else {
                        if let Some(home) = home {
                            reconcile_autostart_launch_agents(
                                home,
                                canonical_bundle,
                                legacy_bundle,
                            );
                        }
                        if refresh_ls {
                            refresh_launch_services(Some(canonical_bundle), legacy_bundle);
                        }
                    }
                    StartupMigrationOutcome::Continue
                }
            }
        }
    }
}

#[cfg(all(target_os = "macos", not(feature = "live-dev"), not(debug_assertions)))]
pub(crate) fn migrate_legacy_install_on_startup() {
    if std::env::var_os("WAO_SKIP_BUNDLE_MIGRATION").as_deref() == Some(std::ffi::OsStr::new("1")) {
        return;
    }
    let Ok(current_exe) = std::env::current_exe() else {
        return;
    };
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let args: Vec<OsString> = std::env::args_os().skip(1).collect();
    if matches!(
        migrate_legacy_install_with(
            &current_exe,
            Path::new(LEGACY_TARGET),
            Path::new(CANONICAL_TARGET),
            home.as_deref(),
            true,
            |bundle| relaunch_bundle(bundle, &args),
        ),
        StartupMigrationOutcome::Relaunched
    ) {
        std::process::exit(0);
    }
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
        swap_contents(target, &app)?;
        if target == Path::new(LEGACY_TARGET) {
            let canonical = Path::new(CANONICAL_TARGET);
            match migrate_legacy_bundle(target, canonical) {
                Ok(true) => {
                    reconcile_autostart_launch_agents(home, target, canonical);
                    refresh_launch_services(Some(target), canonical);
                    set_pending_relaunch_bundle(canonical.to_path_buf());
                }
                Ok(false) => {
                    refresh_launch_services(None, target);
                }
                Err(err) => {
                    eprintln!("wao local_update: legacy bundle migration skipped: {err}");
                    refresh_launch_services(None, target);
                }
            }
        } else {
            if !Path::new(LEGACY_TARGET).exists() {
                reconcile_autostart_launch_agents(home, Path::new(LEGACY_TARGET), target);
            }
            refresh_launch_services(None, target);
        }
        Ok(())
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

    #[test]
    fn migrates_legacy_bundle_preserving_inode_and_skips_when_canonical_exists() {
        use std::os::unix::fs::{symlink, MetadataExt};

        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("WAO Mac.app");
        let canonical = dir.path().join("WAO.app");
        fs::create_dir_all(legacy.join("Contents")).unwrap();
        fs::write(legacy.join("Contents/marker"), "v1").unwrap();
        let original_inode = legacy.metadata().unwrap().ino();

        assert!(migrate_legacy_bundle(&legacy, &canonical).unwrap());
        assert!(!legacy.exists());
        assert_eq!(canonical.metadata().unwrap().ino(), original_inode);
        assert_eq!(
            fs::read_to_string(canonical.join("Contents/marker")).unwrap(),
            "v1"
        );

        // 目标已存在时绝不覆盖，保持两者不动。
        fs::create_dir_all(legacy.join("Contents")).unwrap();
        fs::write(legacy.join("Contents/marker"), "legacy").unwrap();
        assert!(!migrate_legacy_bundle(&legacy, &canonical).unwrap());
        assert_eq!(
            fs::read_to_string(canonical.join("Contents/marker")).unwrap(),
            "v1"
        );
        assert_eq!(
            fs::read_to_string(legacy.join("Contents/marker")).unwrap(),
            "legacy"
        );

        // 符号链接不迁移。
        let link_dir = tempfile::tempdir().unwrap();
        let real = link_dir.path().join("real.app");
        let link = link_dir.path().join("WAO Mac.app");
        let target = link_dir.path().join("WAO.app");
        fs::create_dir_all(&real).unwrap();
        symlink(&real, &link).unwrap();
        assert!(!migrate_legacy_bundle(&link, &target).unwrap());
        assert!(link.is_symlink());
        assert!(!target.exists());
    }

    #[test]
    fn reconciles_current_and_legacy_autostart_launch_agents_safely() {
        use std::os::unix::fs::symlink;

        let legacy_bundle = Path::new("/Applications/WAO Mac.app");
        let canonical_bundle = Path::new("/Applications/WAO.app");
        let legacy_exe = "/Applications/WAO Mac.app/Contents/MacOS/wao-client";
        let canonical_exe = "/Applications/WAO.app/Contents/MacOS/wao-client";

        // 1) WAO.plist 含旧路径时重写为新路径；无关 plist 与 symlink 保持不变。
        let home1 = tempfile::tempdir().unwrap();
        let agents1 = home1.path().join("Library/LaunchAgents");
        fs::create_dir_all(&agents1).unwrap();
        let wao1 = agents1.join("WAO.plist");
        let unrelated = agents1.join("other.plist");
        let linked_target = home1.path().join("target.plist");
        fs::write(
            &wao1,
            format!(
                "<plist><dict><key>Label</key><string>WAO</string><key>ProgramArguments</key><array><string>{legacy_exe}</string></array></dict></plist>"
            ),
        )
        .unwrap();
        fs::write(&unrelated, format!("<string>{legacy_exe}</string>")).unwrap();
        fs::write(&linked_target, format!("<string>{legacy_exe}</string>")).unwrap();
        symlink(&linked_target, agents1.join("WAO Mac.plist")).unwrap();

        reconcile_autostart_launch_agents(home1.path(), legacy_bundle, canonical_bundle);
        assert!(fs::read_to_string(&wao1).unwrap().contains(canonical_exe));
        assert!(!fs::read_to_string(&wao1).unwrap().contains(legacy_exe));
        assert_eq!(
            fs::read_to_string(&unrelated).unwrap(),
            format!("<string>{legacy_exe}</string>")
        );
        assert!(agents1.join("WAO Mac.plist").is_symlink());

        // 2) 仅存在旧版 WAO Mac.plist 且含旧路径时迁移为 WAO.plist 并移除旧文件。
        let home2 = tempfile::tempdir().unwrap();
        let agents2 = home2.path().join("Library/LaunchAgents");
        fs::create_dir_all(&agents2).unwrap();
        let legacy2 = agents2.join("WAO Mac.plist");
        let wao2 = agents2.join("WAO.plist");
        fs::write(
            &legacy2,
            format!(
                "<plist><dict><key>Label</key><string>WAO Mac</string><key>ProgramArguments</key><array><string>{legacy_exe}</string></array></dict></plist>"
            ),
        )
        .unwrap();

        reconcile_autostart_launch_agents(home2.path(), legacy_bundle, canonical_bundle);
        assert!(!legacy2.exists());
        let migrated = fs::read_to_string(&wao2).unwrap();
        assert!(migrated.contains("<string>WAO</string>"));
        assert!(migrated.contains(canonical_exe));
        assert!(!migrated.contains(legacy_exe));

        // 3) 两者并存时删除陈旧 WAO Mac.plist 并更新 WAO.plist。
        let home3 = tempfile::tempdir().unwrap();
        let agents3 = home3.path().join("Library/LaunchAgents");
        fs::create_dir_all(&agents3).unwrap();
        let wao3 = agents3.join("WAO.plist");
        let legacy3 = agents3.join("WAO Mac.plist");
        fs::write(
            &wao3,
            "<plist><dict><key>Label</key><string>WAO</string><key>ProgramArguments</key><array><string>/Applications/WAO Mac.app</string></array></dict></plist>",
        )
        .unwrap();
        fs::write(
            &legacy3,
            format!("<plist><dict><string>{legacy_exe}</string></dict></plist>"),
        )
        .unwrap();

        reconcile_autostart_launch_agents(home3.path(), legacy_bundle, canonical_bundle);
        assert!(!legacy3.exists());
        assert!(fs::read_to_string(&wao3)
            .unwrap()
            .contains("<string>/Applications/WAO.app</string>"));
    }

    #[test]
    fn startup_migration_relaunches_canonical_and_rolls_back_on_relaunch_failure() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("home");
        let agents = home.join("Library/LaunchAgents");
        let apps = dir.path().join("Applications");
        let legacy = apps.join("WAO Mac.app");
        let canonical = apps.join("WAO.app");
        fs::create_dir_all(&agents).unwrap();
        fs::create_dir_all(legacy.join("Contents/MacOS")).unwrap();
        let legacy_exe = legacy.join("Contents/MacOS/wao-client");
        let canonical_exe = canonical.join("Contents/MacOS/wao-client");
        fs::write(&legacy_exe, "bin").unwrap();

        let wao_plist = agents.join("WAO.plist");
        fs::write(
            &wao_plist,
            format!("<string>{}</string>", legacy_exe.display()),
        )
        .unwrap();

        // 非 /Applications 路径不触发迁移。
        let mut called = false;
        assert!(matches!(
            migrate_legacy_install_with(
                Path::new("/tmp/other.app/Contents/MacOS/wao-client"),
                &legacy,
                &canonical,
                Some(&home),
                false,
                |_| {
                    called = true;
                    Ok(())
                },
            ),
            StartupMigrationOutcome::Continue
        ));
        assert!(!called);
        assert!(legacy.exists());

        // relaunch 失败时回滚目录与 plist 并返回 Continue。
        assert!(matches!(
            migrate_legacy_install_with(
                &legacy_exe,
                &legacy,
                &canonical,
                Some(&home),
                false,
                |_| Err("open failed".into()),
            ),
            StartupMigrationOutcome::Continue
        ));
        assert!(legacy.exists());
        assert!(!canonical.exists());
        assert!(fs::read_to_string(&wao_plist)
            .unwrap()
            .contains(&legacy_exe.display().to_string()));

        // relaunch 成功时完成改名、更新 plist 并返回 Relaunched。
        let mut relaunched_path = None;
        assert!(matches!(
            migrate_legacy_install_with(
                &legacy_exe,
                &legacy,
                &canonical,
                Some(&home),
                false,
                |bundle| {
                    relaunched_path = Some(bundle.to_path_buf());
                    Ok(())
                },
            ),
            StartupMigrationOutcome::Relaunched
        ));
        assert_eq!(relaunched_path.as_deref(), Some(canonical.as_path()));
        assert!(!legacy.exists());
        assert!(canonical.exists());
        assert!(fs::read_to_string(&wao_plist)
            .unwrap()
            .contains(&canonical_exe.display().to_string()));

        // 已位于 canonical 路径时顺带修复残留旧路径 plist 并返回 Continue。
        fs::write(
            &wao_plist,
            format!("<string>{}</string>", legacy_exe.display()),
        )
        .unwrap();
        assert!(matches!(
            migrate_legacy_install_with(
                &canonical_exe,
                &legacy,
                &canonical,
                Some(&home),
                false,
                |_| panic!("should not relaunch canonical bundle"),
            ),
            StartupMigrationOutcome::Continue
        ));
        assert!(fs::read_to_string(&wao_plist)
            .unwrap()
            .contains(&canonical_exe.display().to_string()));
    }

    #[test]
    fn filters_macos_psn_arguments_before_relaunch() {
        let input = vec![
            OsString::from("-psn_0_123456"),
            OsString::from("--open"),
            OsString::from("note"),
            OsString::from("-psn_99"),
        ];
        assert_eq!(
            filter_relaunch_args(&input),
            vec![OsString::from("--open"), OsString::from("note")]
        );
    }
}
