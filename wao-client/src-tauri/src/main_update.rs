// Only enrolled local main builds can signal the fixed LaunchAgent. The webview
// supplies neither a Git reference nor a command, path or public key.
use super::{random, Result};
use semver::Version;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path, process::Command, time::Duration};

#[derive(Deserialize)]
pub(super) struct Tip {
    commit: String,
    version: String,
    changes: Vec<String>,
}

fn sequence(version: &Version) -> Option<usize> {
    version.pre.as_str().strip_prefix("alpha.")?.parse().ok()
}

impl Tip {
    pub(super) fn display(&self, current: &Version, ready: Option<&str>) -> Option<Value> {
        let version = Version::parse(&self.version).ok()?;
        let behind = sequence(&version)?.checked_sub(sequence(current)?)?;
        if behind == 0 || !version.cmp_precedence(current).is_gt() || !valid_sha(&self.commit) {
            return None;
        }
        let changes: Vec<_> = self.changes.iter().take(behind.min(30)).collect();
        Some(json!({
            "version": self.version, "current": current.to_string(),
            "behind": behind, "changes": changes, "commit": self.commit,
            "needsBuild": ready != Some(&self.commit)
        }))
    }
}

fn valid_sha(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

fn read<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 65536 {
        return None;
    }
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

const DIR: &str = "Library/Application Support/WAO-Main-Build";

pub(super) fn available(home: &Path, current: &Version, ready: Option<&str>) -> Option<Value> {
    let installed = option_env!("WAO_MAIN_COMMIT")?;
    let _pin = option_env!("WAO_LOCAL_UPDATE_PIN")?;
    let tip: Tip = read(&home.join(DIR).join("available.json"))?;
    if tip.commit == installed {
        return None;
    }
    tip.display(current, ready)
}

#[derive(Deserialize)]
struct Outcome {
    id: String,
    commit: Option<String>,
    error: Option<String>,
}

pub(super) fn build(home: &Path, current: &Version) -> Result<String> {
    if available(home, current, None).is_none() {
        return Err("请重新检查 main 更新".into());
    }
    let root = home.join(DIR);
    let (id, created) = queue(&root)?;
    let request = root.join("request");
    let label = format!("gui/{}/cn.wayuwa.wao-main-build", unsafe { libc::getuid() });
    // No -k: never terminate a running check or build.
    if created
        && !Command::new("/bin/launchctl")
            .args(["kickstart", &label])
            .status()
            .is_ok_and(|status| status.success())
    {
        let _ = fs::remove_file(request);
        return Err("请先启用本机跟进 main".into());
    }
    wait_for_build(&root, &id)
}

fn queue(root: &Path) -> Result<(String, bool)> {
    let request = root.join("request");
    let id = random()?;
    let mut file = tempfile::NamedTempFile::new_in(root)?;
    file.write_all(id.as_bytes())?;
    let (id, created) = match file.persist_noclobber(&request) {
        Ok(_) => (id, true),
        Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => {
            let pending = fs::read_to_string(&request)?;
            if !super::valid(&pending) {
                return Err("本机构建请求无效，请重新检查更新".into());
            }
            (pending, false)
        }
        Err(e) => return Err(e.error.into()),
    };
    Ok((id, created))
}

fn wait_for_build(root: &Path, id: &str) -> Result<String> {
    let result = root.join("result.json");
    for _ in 0..1800 {
        if let Some(out) = read::<Outcome>(&result).filter(|out| out.id == id) {
            if let Some(commit) = out.commit.filter(|sha| valid_sha(sha)) {
                return Ok(commit);
            }
            return Err(out
                .error
                .unwrap_or_else(|| "本机构建失败，请重试".into())
                .into());
        }
        std::thread::sleep(Duration::from_secs(1));
    }
    Err("本机构建超时，请稍后检查更新".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeated_request_joins_the_same_local_build() -> Result<()> {
        let root = tempfile::tempdir()?;
        let (id, created) = queue(root.path())?;
        assert!(created);
        assert_eq!(queue(root.path())?, (id.clone(), false));
        let sha = "d".repeat(40);
        fs::write(
            root.path().join("result.json"),
            json!({"id":id,"commit":sha}).to_string(),
        )?;
        assert_eq!(wait_for_build(root.path(), &id)?, sha);
        fs::write(root.path().join("request"), "invalid")?;
        assert!(queue(root.path()).is_err());
        Ok(())
    }

    #[test]
    fn compares_running_version_and_only_shows_missing_changes() {
        let tip = Tip {
            commit: "a".repeat(40),
            version: "2.0.0-alpha.100".into(),
            changes: vec!["new".into(), "older".into(), "already installed".into()],
        };
        let current = Version::parse("2.0.0-alpha.98").unwrap();
        let result = tip.display(&current, None).unwrap();
        assert_eq!(result["behind"], 2);
        assert_eq!(result["changes"], json!(["new", "older"]));
        assert_eq!(result["needsBuild"], true);
        assert_eq!(
            tip.display(&current, Some(&tip.commit)).unwrap()["needsBuild"],
            false
        );
        for version in ["2.0.0-alpha.100", "2.0.0-alpha.101", "2.0.0"] {
            assert!(tip
                .display(&Version::parse(version).unwrap(), None)
                .is_none());
        }
    }
}
