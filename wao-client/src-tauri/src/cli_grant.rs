// Only the running app can use its current online session. The local protocol
// accepts no caller-provided credentials, endpoints, resource IDs or permissions.
use super::{json, request, Client, Result, State, Value, HOST};
use std::{
    fs::{self, DirBuilder},
    io::{Read, Write},
    os::unix::{
        fs::{DirBuilderExt, FileTypeExt, MetadataExt},
        net::{UnixListener, UnixStream},
    },
    path::Path,
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};

const ACTIONS: [&str; 8] = [
    "get_workspace_info",
    "list_projects",
    "list_tasks",
    "get_task",
    "create_task",
    "list_notes",
    "get_document",
    "create_note",
];
const REQUEST: &[u8; 11] = b"wao-cli-v1\n";
const PAGES_REQUEST: &[u8; 11] = b"wao-web-v1\n";
const DRAWINGS_REQUEST: &[u8; 11] = b"wao-drw-v1\n";
const PAGES_ACTIONS: [&str; 2] = ["get_workspace_info", "publish_html"];
const DRAWINGS_ACTIONS: [&str; 6] = [
    "get_workspace_info",
    "list_drawings",
    "get_drawing",
    "create_drawing",
    "update_drawing",
    "share_drawing",
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Grant {
    Workspace,
    Pages,
    Drawings,
}

impl Grant {
    fn account(self) -> &'static str {
        match self {
            Self::Workspace => "workspace-mac-v1",
            Self::Pages => "workspace-mac-pages-v1",
            Self::Drawings => "workspace-mac-drawings-v1",
        }
    }

    fn policy(self) -> Value {
        match self {
            Self::Workspace => {
                json!({"name":"Mac · 小记与待办", "clientType":"CLI", "permissions": ACTIONS,
                "projectIds": null, "knowledgeBaseIds":["kb-notes"]})
            }
            Self::Pages => {
                json!({"name":"Mac · 发布 HTML 页面", "clientType":"CLI", "permissions": PAGES_ACTIONS,
                "projectIds": null, "knowledgeBaseIds": null})
            }
            Self::Drawings => {
                json!({"name":"Mac · WAO 画板", "clientType":"CLI", "permissions": DRAWINGS_ACTIONS,
                "projectIds": null, "knowledgeBaseIds": null})
            }
        }
    }

    fn confirm_scope(self) -> i32 {
        match self {
            Self::Workspace => 0,
            Self::Pages => 1,
            Self::Drawings => 2,
        }
    }
}

const SERVICE: &str = "cn.wayuwa.wao.cli";

extern "C" {
    fn wao_confirm_cli_grant(member: *const libc::c_char, pages: i32) -> i32;
}

fn valid_grant(grant: Grant, token: &Value, secret: &str) -> bool {
    let policy = grant.policy();
    let expected: &[&str] = match grant {
        Grant::Workspace => &ACTIONS,
        Grant::Pages => &PAGES_ACTIONS,
        Grant::Drawings => &DRAWINGS_ACTIONS,
    };
    let actions = token["permissions"].as_array();
    token["clientType"] == "CLI"
        && token["permissionMode"] == "granular"
        && token["canPublishHostedPage"] == (grant == Grant::Pages)
        && token["canWrite"] == (grant != Grant::Pages)
        && token["projectIds"].is_null()
        && token["knowledgeBaseIds"] == policy["knowledgeBaseIds"]
        && actions.is_some_and(|items| {
            items.len() == expected.len() && expected.iter().all(|a| items.iter().any(|v| v == a))
        })
        && secret.strip_prefix("wao_workspace_").is_some_and(|v| {
            v.len() == 43
                && v.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        })
}

fn security(action: &str, account: &str) -> Command {
    let mut cmd = Command::new("/usr/bin/security");
    cmd.args([action, "-a", account, "-s", SERVICE])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd
}

fn empty_slot(grant: Grant) -> bool {
    let missing = |account: &str| {
        security("find-generic-password", account)
            .status()
            .is_ok_and(|s| s.code() == Some(44))
    };
    missing(grant.account()) && (grant != Grant::Workspace || missing("workspace-token"))
}

// Use the same Keychain writer as the CLI, with no -U so concurrent enrollment cannot replace an item.
fn add_credential(grant: Grant, secret: &str) -> Result<()> {
    let mut child = security("add-generic-password", grant.account())
        .arg("-w")
        .stdin(Stdio::piped())
        .spawn()?;
    let written = writeln!(child.stdin.take().ok_or("stdin")?, "{secret}\n{secret}");
    let status = child.wait()?;
    written?;
    if !status.success() {
        return Err("keychain".into());
    }
    Ok(())
}

fn revoke(client: &Client, token: &Value) -> bool {
    let Some(id) = token["id"]
        .as_str()
        .filter(|v| v.len() == 32 && v.bytes().all(|c| c.is_ascii_hexdigit()))
    else {
        return false;
    };
    client
        .delete(format!("{HOST}/workspace-mcp/tokens/{id}"))
        .timeout(Duration::from_secs(8))
        .send()
        .and_then(|r| r.error_for_status())
        .and_then(|r| r.json::<Value>())
        .is_ok_and(|v| v["code"] == 0)
}

fn issue(state: &State, stream: &UnixStream, grant: Grant) -> &'static str {
    let Some((client, session, name)) = state.http_session().and_then(|http| {
        let client = http.client?;
        let cookies = http.cookies;
        let lock = state.lock_vault().ok()?;
        let v = lock.as_ref().filter(|v| Arc::ptr_eq(&v.cookies, &cookies))?;
        let info: Value = serde_json::from_str(&super::read(&v.db, "identity").ok()??).ok()?;
        let name = info["name"].as_str().or_else(|| info["member"].as_str())?;
        let label: String = name.chars().filter(|c| !c.is_control()).take(32).collect();
        Some((client, cookies, std::ffi::CString::new(label).ok()?))
    }) else {
        return "locked";
    };
    if !empty_slot(grant) {
        return "exists";
    }
    let active = || {
        state
            .http_session()
            .is_some_and(|s| Arc::ptr_eq(&session, &s.cookies) && s.client.is_some())
    };
    enroll(
        grant,
        || unsafe { wao_confirm_cli_grant(name.as_ptr(), grant.confirm_scope()) == 1 },
        || active() && connected(stream),
        || request(&client, "workspace-mcp/tokens", &grant.policy()),
        |secret| {
            empty_slot(grant)
                && active()
                && connected(stream)
                && add_credential(grant, secret).is_ok()
        },
        |token| revoke(&client, token),
    )
}

fn enroll(
    grant: Grant,
    confirm: impl FnOnce() -> bool,
    active: impl Fn() -> bool,
    create: impl FnOnce() -> Result<Value>,
    save: impl FnOnce(&str) -> bool,
    rollback: impl FnOnce(&Value) -> bool,
) -> &'static str {
    if !confirm() {
        return "cancelled";
    }
    if !active() {
        return "changed";
    }
    let Ok(data) = create() else { return "failed" };
    let token = &data["token"];
    let secret = data["secret"].as_str().unwrap_or_default();
    if valid_grant(grant, token, secret) && active() && save(secret) {
        return "ok";
    }
    if rollback(token) {
        "revoked"
    } else {
        "failed"
    }
}

fn connected(stream: &UnixStream) -> bool {
    use std::os::fd::AsRawFd;
    let mut fd = libc::pollfd {
        fd: stream.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // A closed peer, extra bytes or an I/O error cancel the pending grant.
    unsafe { libc::poll(&mut fd, 1, 0) == 0 }
}

fn serve(
    mut stream: UnixStream,
    action: impl FnOnce(&UnixStream, Grant) -> &'static str,
) -> Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(2)))?;
    let mut request = [0; REQUEST.len()];
    stream.read_exact(&mut request)?;
    let grant = match &request {
        REQUEST => Grant::Workspace,
        PAGES_REQUEST => Grant::Pages,
        DRAWINGS_REQUEST => Grant::Drawings,
        _ => return Ok(()),
    };
    if connected(&stream) {
        let result = action(&stream, grant);
        stream.write_all(result.as_bytes())?;
    }
    Ok(())
}

fn bind(home: &Path) -> Result<UnixListener> {
    let dir = home.join("Library/Application Support/WAO-CLI");
    DirBuilder::new().recursive(true).mode(0o700).create(&dir)?;
    let attr = fs::symlink_metadata(&dir)?;
    if !attr.is_dir() || attr.uid() != unsafe { libc::geteuid() } || attr.mode() & 0o077 != 0 {
        return Err("unsafe directory".into());
    }
    let path = dir.join(if cfg!(feature = "live-dev") {
        "dev.sock"
    } else {
        "mac.sock"
    });
    if let Ok(meta) = fs::symlink_metadata(&path) {
        if !meta.file_type().is_socket()
            || !matches!(UnixStream::connect(&path), Err(e) if e.kind()==std::io::ErrorKind::ConnectionRefused)
        {
            return Err("socket busy".into());
        }
        fs::remove_file(&path)?;
    }
    Ok(UnixListener::bind(path)?)
}

pub(super) fn start(home: &Path, state: State) -> Result<()> {
    let listener = bind(home)?;
    std::thread::Builder::new()
        .name("wao-cli-grant".into())
        .spawn(move || {
            let mut last = None;
            for socket in listener.incoming().flatten() {
                let _ = serve(socket, |peer, grant| {
                    if last
                        .is_some_and(|t: std::time::Instant| t.elapsed() < Duration::from_secs(5))
                    {
                        return "busy";
                    }
                    let result = issue(&state, peer, grant);
                    last = Some(std::time::Instant::now());
                    result
                });
            }
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_scope_only() {
        let mut token = Grant::Workspace.policy();
        token["canWrite"] = json!(true);
        token["permissionMode"] = json!("granular");
        token["canPublishHostedPage"] = json!(false);
        let secret = format!("wao_workspace_{}", "x".repeat(43));
        assert!(valid_grant(Grant::Workspace, &token, &secret));
        assert!(!valid_grant(Grant::Workspace, &token, "bad"));
        for (key, value) in [
            ("clientType", json!("MCP")),
            ("knowledgeBaseIds", Value::Null),
            ("canPublishHostedPage", json!(true)),
            ("permissionMode", json!("legacy")),
            ("projectIds", json!(["other"])),
        ] {
            let mut changed = token.clone();
            changed[key] = value;
            assert!(!valid_grant(Grant::Workspace, &changed, &secret));
        }
        token["permissions"][0] = json!("vault_lookup");
        assert!(!valid_grant(Grant::Workspace, &token, &secret));
    }

    #[test]
    fn pages_grant_is_independent_and_cannot_acquire_other_operations() {
        let mut token = Grant::Pages.policy();
        token["permissionMode"] = json!("granular");
        token["canWrite"] = json!(false);
        token["canPublishHostedPage"] = json!(true);
        let secret = format!("wao_workspace_{}", "x".repeat(43));
        assert_ne!(Grant::Workspace.account(), Grant::Pages.account());
        assert!(valid_grant(Grant::Pages, &token, &secret));
        assert!(!valid_grant(Grant::Workspace, &token, &secret));
        for (key, value) in [
            ("canWrite", json!(true)),
            ("canPublishHostedPage", json!(false)),
            (
                "permissions",
                json!(["get_workspace_info", "publish_html", "create_note"]),
            ),
            ("permissions", json!(["publish_html", "publish_html"])),
            ("knowledgeBaseIds", json!(["kb-notes"])),
        ] {
            let mut changed = token.clone();
            changed[key] = value;
            assert!(!valid_grant(Grant::Pages, &changed, &secret));
        }
        let (mut peer, server) = UnixStream::pair().unwrap();
        peer.write_all(PAGES_REQUEST).unwrap();
        serve(server, |_, grant| {
            assert_eq!(grant, Grant::Pages);
            "ok"
        })
        .unwrap();
        let mut reply = String::new();
        peer.read_to_string(&mut reply).unwrap();
        assert_eq!(reply, "ok");
    }

    #[test]
    fn cancellation_session_switch_and_save_failure() {
        let never = || panic!("should not issue");
        let no_save = |_: &str| panic!("should not store");
        let no_revoke = |_: &Value| panic!("should not revoke");
        assert_eq!(
            enroll(
                Grant::Workspace,
                || false,
                || true,
                never,
                no_save,
                no_revoke
            ),
            "cancelled"
        );
        assert_eq!(
            enroll(
                Grant::Workspace,
                || true,
                || false,
                never,
                no_save,
                no_revoke
            ),
            "changed"
        );
        let create = || {
            let mut token = Grant::Workspace.policy();
            token["canWrite"] = json!(true);
            token["permissionMode"] = json!("granular");
            token["canPublishHostedPage"] = json!(false);
            token["id"] = json!("fixture");
            Ok(json!({"token":token,"secret":format!("wao_workspace_{}", "x".repeat(43))}))
        };
        let rollback = |v: &Value| v["id"] == "fixture";
        let active = std::cell::Cell::new(true);
        assert_eq!(
            enroll(
                Grant::Workspace,
                || true,
                || active.replace(false),
                create,
                no_save,
                rollback
            ),
            "revoked"
        );
        assert_eq!(
            enroll(
                Grant::Workspace,
                || true,
                || true,
                create,
                |_| false,
                rollback
            ),
            "revoked"
        );
        assert_eq!(
            enroll(
                Grant::Workspace,
                || true,
                || true,
                create,
                |_| false,
                |_| false
            ),
            "failed"
        );
        assert_eq!(
            enroll(
                Grant::Workspace,
                || true,
                || true,
                create,
                |_| true,
                no_revoke
            ),
            "ok"
        );
    }

    #[test]
    fn rejects_other_requests_and_disconnected_clients() {
        for bytes in [b"invalid-v1\n".as_slice(), b"wao-cli-v1\nother"] {
            let (mut peer, server) = UnixStream::pair().unwrap();
            peer.write_all(bytes).unwrap();
            serve(server, |_, _| panic!("unexpected grant")).unwrap();
        }
        let (mut peer, server) = UnixStream::pair().unwrap();
        peer.write_all(REQUEST).unwrap();
        drop(peer);
        // A disconnected socket may fail before read_exact on macOS.
        let _ = serve(server, |_, _| panic!("peer closed"));
    }

    #[test]
    fn socket_is_private_and_locked_session_cannot_issue() {
        let home = tempfile::tempdir_in("/tmp").unwrap();
        let listener = bind(home.path()).unwrap();
        let path = listener
            .local_addr()
            .unwrap()
            .as_pathname()
            .unwrap()
            .to_owned();
        assert_eq!(path.parent().unwrap().metadata().unwrap().mode() & 0o077, 0);
        let mut peer = UnixStream::connect(&path).unwrap();
        peer.write_all(REQUEST).unwrap();
        serve(listener.accept().unwrap().0, |s, grant| {
            issue(&State::default(), s, grant)
        })
        .unwrap();
        let mut answer = String::new();
        peer.read_to_string(&mut answer).unwrap();
        assert_eq!(answer, "locked");
        assert!(bind(home.path()).is_err());
        drop(listener);
        fs::remove_file(&path).unwrap();
        fs::write(&path, "unrelated").unwrap();
        assert!(bind(home.path()).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "unrelated");
    }
}
