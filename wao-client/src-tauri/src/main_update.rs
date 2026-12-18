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
    #[serde(default, rename = "changeTimes")]
    change_times: Vec<i64>,
    #[serde(default, rename = "changeAuthors")]
    change_authors: Vec<String>,
    #[serde(rename = "failedAt")]
    failed_at: Option<u64>,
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
        let count = behind.min(30);
        let changes: Vec<_> = self.changes.iter().take(count).collect();
        let change_times: Vec<_> = self.change_times.iter().take(count).collect();
        let change_authors: Vec<_> = self.change_authors.iter().take(count).collect();
        Some(json!({
            "version": self.version, "current": current.to_string(),
            "behind": behind, "changes": changes, "changeTimes": change_times,
            "changeAuthors": change_authors,
            "commit": self.commit,
            "needsBuild": ready != Some(&self.commit),
            "preparationFailed": self.failed_at.is_some() && ready != Some(&self.commit)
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

#[derive(Deserialize)]
struct Progress {
    id: String,
    stage: String,
}

fn stage(root: &Path, id: &str) -> Option<String> {
    let update: Progress = read(&root.join("progress.json"))?;
    if update.id != id {
        return None;
    }
    match update.stage.as_str() {
        "sync" | "waiting" | "check" | "package" | "verify" => Some(update.stage),
        _ => None,
    }
}

pub(super) fn build(home: &Path, current: &Version, report: impl FnMut(&str)) -> Result<String> {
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
    wait_for_build(&root, &id, report)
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

fn wait_for_build(root: &Path, id: &str, mut report: impl FnMut(&str)) -> Result<String> {
    let mut last = String::new();
    let result = root.join("result.json");
    for _ in 0..1800 {
        if let Some(out) = read::<Outcome>(&result).filter(|out| out.id == id) {
            if let Some(commit) = out.commit.filter(|sha| valid_sha(sha)) {
                if last != "verify" {
                    report("verify");
                }
                return Ok(commit);
            }
            return Err(out
                .error
                .unwrap_or_else(|| "本机构建失败，请重试".into())
                .into());
        }
        if let Some(next) = stage(root, id).filter(|value| value != &last) {
            report(&next);
            last = next;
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
        let mut updates = Vec::new();
        assert_eq!(
            wait_for_build(root.path(), &id, |step| updates.push(step.to_owned()))?,
            sha
        );
        assert_eq!(updates, ["verify"]);
        fs::write(root.path().join("request"), "invalid")?;
        assert!(queue(root.path()).is_err());
        Ok(())
    }

    #[test]
    fn progress_only_reports_known_stages_for_the_active_request() -> Result<()> {
        let root = tempfile::tempdir()?;
        let path = root.path().join("progress.json");
        assert_eq!(stage(root.path(), "active"), None);
        for name in ["sync", "waiting", "check", "package", "verify", "unknown"] {
            fs::write(&path, json!({"id":"active", "stage": name}).to_string())?;
            assert_eq!(stage(root.path(), "previous"), None);
            assert_eq!(
                stage(root.path(), "active").as_deref(),
                (name != "unknown").then_some(name)
            );
        }
        Ok(())
    }

    #[test]
    fn compares_running_version_and_only_shows_missing_changes() {
        let tip = Tip {
            commit: "a".repeat(40),
            failed_at: Some(123),
            version: "2.0.0-alpha.100".into(),
            changes: vec!["new".into(), "older".into(), "already installed".into()],
            change_times: vec![1700000200, 1700000100, 1700000000],
            change_authors: vec!["wage".into(), "娃弟".into(), "other".into()],
        };
        let current = Version::parse("2.0.0-alpha.98").unwrap();
        let result = tip.display(&current, None).unwrap();
        assert_eq!(result["behind"], 2);
        assert_eq!(result["changes"], json!(["new", "older"]));
        assert_eq!(result["changeTimes"], json!([1700000200, 1700000100]));
        assert_eq!(result["changeAuthors"], json!(["wage", "娃弟"]));
        assert_eq!(result["needsBuild"], true);
        assert_eq!(result["preparationFailed"], true);
        let legacy: Tip = serde_json::from_str(&json!({
            "commit": "a".repeat(40),
            "version": "2.0.0-alpha.100",
            "changes": ["new", "older"],
            "failedAt": null
        }).to_string()).unwrap();
        assert_eq!(legacy.display(&current, None).unwrap()["changeTimes"], json!([]));
        assert_eq!(legacy.display(&current, None).unwrap()["changeAuthors"], json!([]));
        assert_eq!(
            tip.display(&current, Some(&tip.commit)).unwrap()["preparationFailed"],
            false
        );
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
