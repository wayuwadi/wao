//! A process serves one authenticated UI archive. User content and API requests
//! stay on the existing protocol branches and never enter this resolver.
use super::*;
use minisign_verify::{PublicKey, Signature};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    io::{Cursor, Read, Write},
    sync::OnceLock,
};
use tauri::http::Response;

const LIMIT: u64 = 128 * 1024 * 1024;
const READY_TIMEOUT: Duration = Duration::from_secs(60);
static UI: OnceLock<Mutex<Runtime>> = OnceLock::new();

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
struct Build {
    commit: String,
    abi: String,
    version: u64,
}
#[derive(Clone, Deserialize, Serialize)]
struct Envelope {
    payload: String,
    signature: String,
}
#[derive(Deserialize)]
struct Release {
    channel: String,
    sequence: u64,
    ui: Build,
    sha256: String,
}
#[derive(Default, Clone, Deserialize, Serialize)]
#[serde(default)]
struct Journal {
    active: Option<Envelope>,
    previous: Option<Envelope>,
    pending: Option<Envelope>,
    high_water: u64,
    trial: bool,
}
struct Loaded {
    release: Release,
    zip: zip::ZipArchive<Cursor<Vec<u8>>>,
}
struct Runtime {
    root: PathBuf,
    builtin: Build,
    journal: Journal,
    current: Option<Loaded>,
    rejected: bool,
    awaiting_ready: bool,
    public_key: String,
}

fn hexadecimal(value: &str, size: usize) -> bool {
    value.len() == size
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn verified(envelope: &Envelope, public_key: &str) -> Result<Release> {
    let key = STANDARD.decode(public_key)?;
    let payload = STANDARD.decode(&envelope.payload)?;
    let signature = STANDARD.decode(envelope.signature.trim())?;
    PublicKey::decode(std::str::from_utf8(&key)?)?.verify(
        &payload,
        &Signature::decode(std::str::from_utf8(&signature)?)?,
        false,
    )?;
    let r: Release = serde_json::from_slice(&payload)?;
    if r.channel != "wao-ui/dev"
        || !hexadecimal(&r.sha256, 64)
        || !hexadecimal(&r.ui.commit, 40)
        || !hexadecimal(&r.ui.abi, 64)
        || r.sequence < r.ui.version
        || r.ui.version == 0
    {
        return Err("界面清单无效".into());
    }
    Ok(r)
}
fn checked_zip(bytes: Vec<u8>, release: Release) -> Result<Loaded> {
    if bytes.len() as u64 > LIMIT || hash(&bytes) != release.sha256 {
        return Err("资源摘要无效".into());
    }
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes))?;
    if zip.len() > 20_000 {
        return Err("资源过多".into());
    }
    let mut names = HashSet::new();
    let mut size = 0u64;
    for i in 0..zip.len() {
        let entry = zip.by_index(i)?;
        let name = entry.name();
        size = size.checked_add(entry.size()).ok_or("资源过大")?;
        if size > 512 * 1024 * 1024
            || entry.size() > LIMIT
            || entry.enclosed_name().is_none()
            || name.contains(['\\', ':'])
            || name
                .split('/')
                .any(|s| s.is_empty() || s == "." || s == "..")
            || !names.insert(name.to_owned())
            || entry.is_symlink()
        {
            return Err("界面资源目录无效".into());
        }
    }
    let meta: Build = serde_json::from_reader(zip.by_name("wao-ui.json")?)?;
    if meta != release.ui || !names.contains("index.html") {
        return Err("界面版本不匹配".into());
    }
    Ok(Loaded { release, zip })
}
fn atomic_file(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("目录无效")?)?;
    temp.write_all(bytes)?;
    temp.as_file().sync_all()?;
    temp.persist(path)?;
    Ok(())
}
impl Runtime {
    fn persist(&mut self, journal: Journal) -> Result<()> {
        atomic_file(
            &self.root.join("state.json"),
            &serde_json::to_vec(&journal)?,
        )?;
        self.journal = journal;
        Ok(())
    }
    fn load(&self, envelope: &Envelope) -> Result<Loaded> {
        let r = verified(envelope, &self.public_key)?;
        if r.ui.abi != self.builtin.abi || r.sequence <= self.builtin.version {
            return Err("界面接口不兼容".into());
        }
        let path = self.root.join(format!("{}.zip", r.sha256));
        if fs::metadata(&path)?.len() > LIMIT {
            return Err("资源过大".into());
        }
        checked_zip(fs::read(path)?, r)
    }
    fn commit_selection(&mut self, next: Journal, bundle: Option<Loaded>) -> Result<()> {
        let trial = next.trial;
        self.persist(next)?;
        self.current = bundle;
        self.awaiting_ready = trial;
        self.rejected = false;
        Ok(())
    }
    fn restore(&mut self) -> Result<()> {
        let mut next = self.journal.clone();
        next.active = next.previous.take();
        let previous = next.active.as_ref().and_then(|e| self.load(e).ok());
        if previous.is_none() {
            next.active = None;
        }
        next.trial = false;
        self.commit_selection(next, previous)
    }
    fn boot(&mut self) -> Result<()> {
        let mut next = self.journal.clone();
        if next.trial {
            next.active = next.previous.take();
            next.trial = false;
        }
        if let Some(pending) = next.pending.take() {
            if let Ok(bundle) = self.load(&pending) {
                next.previous = next.active.take();
                next.active = Some(pending);
                next.trial = true;
                self.commit_selection(next, Some(bundle))?;
                self.cleanup();
                return Ok(());
            }
        }
        let mut bundle = next.active.as_ref().and_then(|e| self.load(e).ok());
        if bundle.is_none() {
            next.active = next.previous.take();
            bundle = next.active.as_ref().and_then(|e| self.load(e).ok());
            if bundle.is_none() {
                next.active = None;
            }
        }
        self.commit_selection(next, bundle)?;
        self.cleanup();
        Ok(())
    }
    fn cleanup(&self) {
        let keep: HashSet<_> = [
            &self.journal.active,
            &self.journal.previous,
            &self.journal.pending,
        ]
        .into_iter()
        .flatten()
        .filter_map(|e| verified(e, &self.public_key).ok())
        .map(|r| r.sha256)
        .collect();
        if let Ok(entries) = fs::read_dir(&self.root) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                if let Some(id) = name.to_str().and_then(|v| v.strip_suffix(".zip")) {
                    if hexadecimal(id, 64) && !keep.contains(id) {
                        let _ = fs::remove_file(entry.path());
                    }
                }
            }
        }
    }
    fn status(&self) -> Value {
        let active = self
            .current
            .as_ref()
            .map(|b| &b.release.ui)
            .unwrap_or(&self.builtin);
        let pending = self
            .journal
            .pending
            .as_ref()
            .and_then(|e| verified(e, &self.public_key).ok());
        json!({"version": active.version, "commit":active.commit,
            "pending":pending.as_ref().map(|r|r.ui.version), "sequence":pending.map(|r|r.sequence),
            "recovery":self.rejected})
    }
}
fn runtime(app: &tauri::AppHandle) -> Result<&'static Mutex<Runtime>> {
    static INIT: Mutex<()> = Mutex::new(());
    if let Some(ui) = UI.get() {
        return Ok(ui);
    }
    let _guard = INIT.lock().map_err(|_| "界面启动中断")?;
    if let Some(ui) = UI.get() {
        return Ok(ui);
    }
    let root = app.path().app_local_data_dir()?.join("ui-updates");
    fs::create_dir_all(&root)?;
    let builtin = app
        .asset_resolver()
        .get("/wao-ui.json".into())
        .ok_or("缺少基础界面版本")?;
    let journal = fs::read(root.join("state.json"))
        .ok()
        .and_then(|v| serde_json::from_slice(&v).ok())
        .unwrap_or_default();
    let config: Value = serde_json::from_str(include_str!("../tauri.conf.json"))?;
    let public_key = config["plugins"]["updater"]["pubkey"]
        .as_str()
        .ok_or("更新公钥缺失")?
        .to_owned();
    let mut state = Runtime {
        public_key,
        root,
        builtin: serde_json::from_slice(builtin.bytes())?,
        journal,
        current: None,
        rejected: false,
        awaiting_ready: false,
    };
    state.boot()?;
    let trial = state
        .current
        .as_ref()
        .filter(|_| state.journal.trial)
        .map(|b| b.release.sequence);
    let ui = UI.get_or_init(|| Mutex::new(state));
    if let Some(seq) = trial {
        watch_trial(app.clone(), ui, seq);
    }
    Ok(ui)
}
// UI-only updates keep independent tools alive. They pick up the new UI
// on next launch and should neither block a refresh nor lose their contents.
fn reloads_with_workspace(label: &str) -> bool {
    !label.starts_with("screenshot-") && !label.starts_with("lookup-")
}

fn reload_target_after_apply(label: &str) -> bool {
    reloads_with_workspace(label)
        && !label.starts_with("quick-note-")
        && !label.starts_with("orca-picker-")
}

fn watch_trial(app: tauri::AppHandle, ui: &'static Mutex<Runtime>, sequence: u64) {
    std::thread::spawn(move || {
        std::thread::sleep(READY_TIMEOUT);
        if let Ok(mut state) = ui.lock() {
            if state.awaiting_ready
                && state
                    .current
                    .as_ref()
                    .is_some_and(|b| b.release.sequence == sequence)
                && state.restore().is_ok()
            {
                drop(state);
                for window in app
                    .webview_windows()
                    .values()
                    .filter(|w| reloads_with_workspace(w.label()))
                {
                    let _ = window.reload();
                }
            }
        }
    });
}
pub(super) fn resource(app: &tauri::AppHandle, path: &str) -> Option<Result<Response<Vec<u8>>>> {
    let mut state = runtime(app).ok()?.lock().ok()?;
    let bundle = state.current.as_mut()?;
    let path = path.trim_start_matches('/');
    let name = if path.is_empty() || !path.rsplit('/').next().unwrap_or("").contains('.') {
        "index.html"
    } else {
        path
    };
    let result = (|| -> Result<_> {
        let mut entry = bundle.zip.by_name(name)?;
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes)?;
        if name == "index.html" {
            let marker = format!(
                "<head><meta name=\"wao-ui-digest\" content=\"{}\">",
                bundle.release.sha256
            );
            bytes = String::from_utf8(bytes)?
                .replacen("<head>", &marker, 1)
                .into_bytes();
        }
        let content_type = super::web_protocol::static_asset_content_type(name)
            .map(str::to_owned)
            .unwrap_or_else(|| {
                mime_guess::from_path(name)
                    .first_or_octet_stream()
                    .as_ref()
                    .to_owned()
            });
        let mut response = Response::builder()
            .header("Cache-Control", "no-store")
            .header("X-Content-Type-Options", "nosniff")
            .header("Content-Type", content_type);
        if let Some(asset) = app.asset_resolver().get("/index.html".into()) {
            if let Some(csp) = asset.csp_header() {
                response = response.header("Content-Security-Policy", csp);
            }
        }
        Ok(response.body(bytes)?)
    })();
    if result.is_err() {
        // Do not serve a chunk from a different release into a live editor.
        state.rejected = true;
        let mut next = state.journal.clone();
        next.trial = true;
        let _ = state.persist(next);
    }
    Some(result)
}
fn download(client: &Client, name: &str, limit: u64) -> Result<Option<Vec<u8>>> {
    let response = client
        .get(format!("{HOST}/desktop-updates/ui/dev/{name}"))
        .send()?
        .error_for_status()?;
    if response.status().as_u16() == 204 {
        return Ok(None);
    }
    if response.status().as_u16() != 200 {
        return Err("资源响应无效".into());
    }
    let mut bytes = Vec::new();
    response.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err("资源过大".into());
    }
    Ok(Some(bytes))
}
pub(super) fn command(
    app: &tauri::AppHandle,
    vault: &State,
    profile: &str,
    action: &str,
    args: &Value,
) -> Result<Value> {
    let ui = runtime(app)?;
    let lock = || ui.lock().map_err(|_| "界面更新中断");
    match action {
        "ui_ready" => {
            let mut state = lock()?;
            if state.journal.trial
                && !state.rejected
                && state
                    .current
                    .as_ref()
                    .is_some_and(|b| args["digest"].as_str() == Some(b.release.sha256.as_str()))
            {
                let mut next = state.journal.clone();
                next.trial = false;
                state.persist(next)?;
                state.awaiting_ready = false;
            }
            Ok(state.status())
        }
        "ui_status" => Ok(lock()?.status()),
        "ui_windows" => Ok(json!(app
            .webview_windows()
            .into_keys()
            .filter(|s| s != "main" && reloads_with_workspace(s))
            .collect::<Vec<_>>())),
        "ui_apply" => {
            let mut windows = app.webview_windows();
            windows.retain(|label, _| reloads_with_workspace(label));
            let mut state = lock()?;
            if args["sequence"].as_u64().is_none() || state.status()["sequence"] != args["sequence"]
            {
                return Err("界面版本已变化".into());
            }
            state.boot()?;
            if !state.journal.trial {
                return Err("界面资源无法启用".into());
            }
            state.rejected = false;
            let seq = state
                .current
                .as_ref()
                .ok_or("缺少界面资源")?
                .release
                .sequence;
            drop(state);
            watch_trial(app.clone(), ui, seq);
            // The old workspace channel ends here. Recreate from the flushed draft on demand.
            super::quick_note::clear(app);
            super::orca_picker::clear(app);
            for (label, window) in &windows {
                if reload_target_after_apply(label) {
                    if let Err(err) = window.reload() {
                        if label == "main" {
                            return Err(err.into());
                        }
                        eprintln!("wao ui_update: peer window {label} reload skipped: {err}");
                    }
                }
            }
            Ok(Value::Null)
        }
        "ui_check" => {
            let cookies = vault
                .http_session()
                .filter(|session| session.profile == profile && session.client.is_some())
                .ok_or("请联网登录")?
                .cookies;
            let client = Client::builder()
                .cookie_provider(cookies.clone())
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(120))
                .build()?;
            let manifest = format!("latest.json?abi={}", lock()?.builtin.abi);
            let Some(bytes) = download(&client, &manifest, 64 * 1024)? else {
                return Ok(lock()?.status());
            };
            let envelope: Envelope = serde_json::from_slice(&bytes)?;
            let r = verified(&envelope, &lock()?.public_key)?;
            {
                let state = lock()?;
                if r.ui.abi != state.builtin.abi
                    || r.sequence <= state.builtin.version.max(state.journal.high_water)
                {
                    return Ok(state.status());
                }
            }
            let name = format!("{}.zip", r.sha256);
            let bytes = download(&client, &name, LIMIT)?.ok_or("缺少界面包")?;
            let bundle = checked_zip(bytes, r)?;
            if !vault.is_session_matching(profile, &cookies) {
                return Err("账号已切换".into());
            }
            let mut state = lock()?;
            if bundle.release.sequence > state.journal.high_water {
                atomic_file(&state.root.join(name), bundle.zip.into_inner().get_ref())?;
                let mut next = state.journal.clone();
                next.high_water = bundle.release.sequence;
                next.pending = Some(envelope);
                state.persist(next)?;
                state.cleanup();
            }
            Ok(state.status())
        }
        _ => Err("未知界面更新操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture(root: &Path) -> (Runtime, Envelope, Vec<u8>) {
        let f: Value = serde_json::from_str(include_str!("../tests/signed-ui.json")).unwrap();
        let e: Envelope = serde_json::from_value(f["envelope"].clone()).unwrap();
        let bytes = STANDARD.decode(f["archive"].as_str().unwrap()).unwrap();
        let state = Runtime {
            root: root.to_owned(),
            builtin: Build {
                commit: "f".repeat(40),
                abi: "a".repeat(64),
                version: 41,
            },
            public_key: f["publicKey"].as_str().unwrap().to_owned(),
            journal: Journal::default(),
            current: None,
            rejected: false,
            awaiting_ready: false,
        };
        (state, e, bytes)
    }
    #[test]
    fn ui_refresh_keeps_independent_tools_open() {
        for label in ["main", "reader-demo", "chat-demo"] {
            assert!(reloads_with_workspace(label));
            assert!(reload_target_after_apply(label));
        }
        for label in ["quick-note-1", "orca-picker-1"] {
            assert!(reloads_with_workspace(label));
            assert!(!reload_target_after_apply(label));
        }
        for label in ["screenshot-overlay-id-0", "screenshot-pin-id", "lookup-id"] {
            assert!(!reloads_with_workspace(label));
            assert!(!reload_target_after_apply(label));
        }
    }

    #[test]
    fn offline_start_trial_and_recover_without_a_webview() {
        let dir = tempfile::tempdir().unwrap();
        let (mut r, e, bytes) = fixture(dir.path());
        fs::write(dir.path().join(format!("{}.zip", hash(&bytes))), bytes).unwrap();
        r.journal.pending = Some(e);
        r.journal.high_water = 43;
        r.boot().unwrap();
        assert_eq!(r.status()["version"], 42);
        assert!(r.journal.trial);
        let (mut restarted, _, _) = fixture(dir.path());
        restarted.journal =
            serde_json::from_slice(&fs::read(dir.path().join("state.json")).unwrap()).unwrap();
        restarted.boot().unwrap();
        assert_eq!(restarted.status()["version"], 41);
        assert_eq!(restarted.journal.high_water, 43);
    }
    #[test]
    fn failed_state_write_keeps_running_version_and_retryable_candidate() {
        let dir = tempfile::tempdir().unwrap();
        let (mut state, envelope, bytes) = fixture(dir.path());
        fs::write(dir.path().join(format!("{}.zip", hash(&bytes))), bytes).unwrap();
        state.journal.pending = Some(envelope);
        fs::create_dir(dir.path().join("state.json")).unwrap();
        assert!(state.boot().is_err());
        assert_eq!(state.status()["version"], 41);
        assert_eq!(state.status()["pending"], 42);
        assert!(!state.awaiting_ready);
    }
    #[test]
    fn signature_digest_compatibility_and_bundled_floor() {
        let dir = tempfile::tempdir().unwrap();
        let (mut r, e, bytes) = fixture(dir.path());
        let path = dir.path().join(format!("{}.zip", hash(&bytes)));
        fs::write(&path, &bytes).unwrap();
        assert!(r.load(&e).is_ok());
        let mut bad = e.clone();
        bad.payload.push('x');
        assert!(r.load(&bad).is_err());
        fs::write(&path, &bytes[..12]).unwrap();
        assert!(r.load(&e).is_err());
        fs::write(&path, &bytes).unwrap();
        r.builtin.version = 43;
        assert!(r.load(&e).is_err());
        r.builtin.version = 41;
        r.builtin.abi = "c".repeat(64);
        assert!(r.load(&e).is_err());
    }
}
