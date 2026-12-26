use reqwest::blocking::Client;
use reqwest::cookie::CookieStore;
use serde_json::{json, Value};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub(super) const PRESENCE_OFFLINE_PATH: &str = "/api/conversations/presence/offline";
pub(super) const OFFLINE_REQUEST_TIMEOUT: Duration = Duration::from_millis(1800);
pub(super) const OFFLINE_EXIT_WAIT_CAP: Duration = Duration::from_millis(500);
pub(super) const OFFLINE_DEDUP_WINDOW: Duration = Duration::from_secs(5);
pub(super) const MAX_DEVICE_ID_LEN: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum OfflineReason {
    AppExit,
    WindowClose,
    SystemSleep,
}

impl OfflineReason {
    pub(super) fn as_str(self) -> &'static str {
        match self {
            Self::AppExit => "app_exit",
            Self::WindowClose => "window_close",
            Self::SystemSleep => "system_sleep",
        }
    }
}

pub(super) fn is_valid_device_id(device_id: &str) -> bool {
    !device_id.is_empty()
        && device_id.len() <= MAX_DEVICE_ID_LEN
        && device_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'))
}

pub(super) fn should_capture_presence_path(path: &str) -> bool {
    matches!(
        path,
        "/api/conversations" | "/api/conversations/presence" | "/api/conversations/events"
    )
}

pub(super) fn has_session_cookie(cookies: &reqwest::cookie::Jar, origin: &str) -> bool {
    let Ok(url) = format!("{}{}", origin.trim_end_matches('/'), PRESENCE_OFFLINE_PATH)
        .parse::<reqwest::Url>()
    else {
        return false;
    };
    let Some(header) = cookies.cookies(&url) else {
        return false;
    };
    let Ok(raw) = header.to_str() else {
        return false;
    };
    raw.split(';')
        .map(str::trim)
        .any(|pair| pair.starts_with("WAO_SESSION=") || pair.starts_with("SESSION="))
}

#[derive(Clone)]
pub(super) struct PresenceContext {
    pub(super) profile: String,
    pub(super) origin: String,
    pub(super) device_id: String,
    pub(super) platform: &'static str,
    pub(super) cookies: Arc<reqwest::cookie::Jar>,
    pub(super) client: Client,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct OfflineRequestSpec {
    pub(super) url: String,
    pub(super) headers: Vec<(&'static str, String)>,
    pub(super) body: Value,
}

pub(super) fn build_offline_request_spec(
    origin: &str,
    device_id: &str,
    platform: &str,
    reason: OfflineReason,
    client_version: &str,
) -> OfflineRequestSpec {
    let url = format!("{}{}", origin.trim_end_matches('/'), PRESENCE_OFFLINE_PATH);
    let mut headers = vec![
        ("Content-Type", "application/json".to_owned()),
        ("X-WAO-Device-Id", device_id.to_owned()),
        ("X-WAO-Client-Platform", platform.to_owned()),
    ];
    if !client_version.trim().is_empty() {
        headers.push(("X-WAO-Client-Version", client_version.trim().to_owned()));
    }
    // Intentionally omit `window` so the server evicts all active slots for this Mac deviceId.
    let body = json!({
        "deviceId": device_id,
        "platform": platform,
        "reason": reason.as_str(),
    });
    OfflineRequestSpec { url, headers, body }
}

pub(super) struct CompletionSignal {
    done: Mutex<bool>,
    cv: Condvar,
}

impl CompletionSignal {
    fn new() -> Self {
        Self {
            done: Mutex::new(false),
            cv: Condvar::new(),
        }
    }

    fn is_done(&self) -> bool {
        self.done.lock().map(|g| *g).unwrap_or(true)
    }

    fn mark_done(&self) {
        if let Ok(mut done) = self.done.lock() {
            *done = true;
            self.cv.notify_all();
        }
    }

    fn wait_timeout(&self, max_wait: Duration) {
        let Ok(mut done) = self.done.lock() else {
            return;
        };
        let deadline = Instant::now() + max_wait;
        while !*done {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                break;
            }
            let Ok((guard, res)) = self.cv.wait_timeout(done, remaining) else {
                break;
            };
            done = guard;
            if res.timed_out() {
                break;
            }
        }
    }
}

struct CompletionGuard(Arc<CompletionSignal>);

impl Drop for CompletionGuard {
    fn drop(&mut self) {
        self.0.mark_done();
    }
}

#[derive(Default)]
struct PresenceOfflineInner {
    context: Option<PresenceContext>,
    in_flight: Option<Arc<CompletionSignal>>,
    last_sent: Option<(String, String, Instant)>,
}

#[derive(Default)]
pub(super) struct PresenceOfflineStore {
    inner: Mutex<PresenceOfflineInner>,
}

impl PresenceOfflineStore {
    pub(super) fn capture(
        &self,
        profile: &str,
        origin: &str,
        device_id: &str,
        platform: &'static str,
        path: &str,
        method: &str,
        cookies: Arc<reqwest::cookie::Jar>,
        client: Client,
    ) -> bool {
        let trimmed_id = device_id.trim();
        let trimmed_origin = origin.trim().trim_end_matches('/');
        if profile.is_empty()
            || trimmed_origin.is_empty()
            || !should_capture_presence_path(path)
            || !is_valid_device_id(trimmed_id)
        {
            return false;
        }
        let Ok(mut inner) = self.inner.lock() else {
            return false;
        };
        let identity_changed = inner.context.as_ref().is_some_and(|prev| {
            prev.profile != profile
                || prev.origin != trimmed_origin
                || prev.device_id != trimmed_id
                || !Arc::ptr_eq(&prev.cookies, &cookies)
        });
        if identity_changed
            || (path == "/api/conversations/presence" && method.eq_ignore_ascii_case("POST"))
        {
            inner.last_sent = None;
        }
        inner.context = Some(PresenceContext {
            profile: profile.to_owned(),
            origin: trimmed_origin.to_owned(),
            device_id: trimmed_id.to_owned(),
            platform,
            cookies,
            client,
        });
        true
    }

    pub(super) fn clear(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.context = None;
            inner.last_sent = None;
        }
    }

    pub(super) fn reset_dedup(&self) {
        if let Ok(mut inner) = self.inner.lock() {
            inner.last_sent = None;
        }
    }

    #[cfg(test)]
    pub(super) fn cached_device_id(&self) -> Option<String> {
        self.inner
            .lock()
            .ok()
            .and_then(|inner| inner.context.as_ref().map(|c| c.device_id.clone()))
    }

    fn prepare_dispatch(
        &self,
        now: Instant,
    ) -> Option<(PresenceContext, Arc<CompletionSignal>)> {
        let Ok(mut inner) = self.inner.lock() else {
            return None;
        };
        if inner
            .in_flight
            .as_ref()
            .is_some_and(|signal| !signal.is_done())
        {
            return None;
        }
        let ctx = inner.context.as_ref()?.clone();
        if !is_valid_device_id(&ctx.device_id) || !has_session_cookie(&ctx.cookies, &ctx.origin) {
            return None;
        }
        if let Some((last_profile, last_device, sent_at)) = &inner.last_sent {
            if last_profile == &ctx.profile
                && last_device == &ctx.device_id
                && now.saturating_duration_since(*sent_at) < OFFLINE_DEDUP_WINDOW
            {
                return None;
            }
        }
        let signal = Arc::new(CompletionSignal::new());
        inner.in_flight = Some(signal.clone());
        inner.last_sent = Some((ctx.profile.clone(), ctx.device_id.clone(), now));
        Some((ctx, signal))
    }

    pub(super) fn trigger_async(&self, reason: OfflineReason, client_version: String) -> bool {
        let Some((ctx, signal)) = self.prepare_dispatch(Instant::now()) else {
            return false;
        };
        let spec = build_offline_request_spec(
            &ctx.origin,
            &ctx.device_id,
            ctx.platform,
            reason,
            &client_version,
        );
        let thread_signal = Arc::clone(&signal);
        let spawned = std::thread::Builder::new()
            .name("wao-presence-offline".to_owned())
            .spawn(move || {
                let _guard = CompletionGuard(thread_signal);
                let mut req = ctx.client.post(&spec.url).timeout(OFFLINE_REQUEST_TIMEOUT);
                for (name, value) in &spec.headers {
                    req = req.header(*name, value);
                }
                let _ = req.json(&spec.body).send();
            });
        if spawned.is_err() {
            signal.mark_done();
            return false;
        }
        true
    }

    pub(super) fn wait_inflight(&self, max_wait: Duration) {
        let signal = self
            .inner
            .lock()
            .ok()
            .and_then(|inner| inner.in_flight.clone());
        if let Some(signal) = signal {
            signal.wait_timeout(max_wait);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_client_and_jar(with_session: bool) -> (Client, Arc<reqwest::cookie::Jar>) {
        let jar = Arc::new(reqwest::cookie::Jar::default());
        if with_session {
            let url: reqwest::Url = "https://wao.wayuwa.cn/".parse().unwrap();
            jar.add_cookie_str("WAO_SESSION=test-session-token; Path=/; HttpOnly", &url);
        }
        let client = Client::builder()
            .cookie_provider(jar.clone())
            .build()
            .unwrap();
        (client, jar)
    }

    #[test]
    fn validates_device_id_charset_and_max_length() {
        assert!(is_valid_device_id("mac-550e8400-e29b-41d4-a716-446655440000"));
        assert!(is_valid_device_id("a_b.c:d-09"));
        assert!(is_valid_device_id(&"x".repeat(64)));

        assert!(!is_valid_device_id(""));
        assert!(!is_valid_device_id(&"x".repeat(65)));
        assert!(!is_valid_device_id("mac/invalid"));
        assert!(!is_valid_device_id("mac device"));
        assert!(!is_valid_device_id("mac\r\ninjected"));
    }

    #[test]
    fn captures_and_clears_presence_context_for_presence_paths_only() {
        let store = PresenceOfflineStore::default();
        let (client, jar) = test_client_and_jar(true);

        // Non-presence path is ignored.
        assert!(!store.capture(
            "p1",
            "https://wao.wayuwa.cn",
            "mac-dev-1",
            "mac",
            "/api/tasks",
            "GET",
            jar.clone(),
            client.clone(),
        ));
        assert_eq!(store.cached_device_id(), None);

        // Invalid deviceId is rejected.
        assert!(!store.capture(
            "p1",
            "https://wao.wayuwa.cn",
            "mac bad id!",
            "mac",
            "/api/conversations/presence",
            "POST",
            jar.clone(),
            client.clone(),
        ));
        assert_eq!(store.cached_device_id(), None);

        // Allowed conversation/presence paths capture deviceId.
        for (path, id) in [
            ("/api/conversations", "mac-dev-1"),
            ("/api/conversations/events", "mac-dev-2"),
            ("/api/conversations/presence", "mac-dev-3"),
        ] {
            assert!(store.capture(
                "p1",
                "https://wao.wayuwa.cn",
                id,
                "mac",
                path,
                "GET",
                jar.clone(),
                client.clone(),
            ));
            assert_eq!(store.cached_device_id().as_deref(), Some(id));
        }

        // Clearing wipes cached deviceId.
        store.clear();
        assert_eq!(store.cached_device_id(), None);
    }

    #[test]
    fn builds_offline_request_without_window_field_or_header() {
        let spec = build_offline_request_spec(
            "https://wao.wayuwa.cn/",
            "mac-dev-123",
            "mac",
            OfflineReason::SystemSleep,
            "1.1.10",
        );
        assert_eq!(
            spec.url,
            "https://wao.wayuwa.cn/api/conversations/presence/offline"
        );
        assert!(spec
            .headers
            .iter()
            .any(|(k, v)| *k == "X-WAO-Device-Id" && v == "mac-dev-123"));
        assert!(spec
            .headers
            .iter()
            .any(|(k, v)| *k == "X-WAO-Client-Platform" && v == "mac"));
        assert!(spec
            .headers
            .iter()
            .any(|(k, v)| *k == "X-WAO-Client-Version" && v == "1.1.10"));
        assert!(spec
            .headers
            .iter()
            .all(|(k, _)| !k.eq_ignore_ascii_case("X-WAO-Window-Id")));

        assert_eq!(
            spec.body,
            json!({
                "deviceId": "mac-dev-123",
                "platform": "mac",
                "reason": "system_sleep",
            })
        );
        assert!(spec.body.get("window").is_none());
    }

    #[test]
    fn skips_when_unauthenticated_or_missing_device_id() {
        let store = PresenceOfflineStore::default();
        let now = Instant::now();
        // No context captured yet.
        assert!(store.prepare_dispatch(now).is_none());

        // Captured context without WAO_SESSION cookie skips silently.
        let (client_no_cookie, jar_no_cookie) = test_client_and_jar(false);
        assert!(store.capture(
            "p1",
            "https://wao.wayuwa.cn",
            "mac-dev-1",
            "mac",
            "/api/conversations/presence",
            "POST",
            jar_no_cookie,
            client_no_cookie,
        ));
        assert!(store.prepare_dispatch(now).is_none());
    }

    #[test]
    fn deduplicates_rapid_triggers_and_resets_after_heartbeat_or_wake() {
        let store = PresenceOfflineStore::default();
        let (client, jar) = test_client_and_jar(true);
        assert!(store.capture(
            "p1",
            "https://wao.wayuwa.cn",
            "mac-dev-1",
            "mac",
            "/api/conversations/presence",
            "POST",
            jar.clone(),
            client.clone(),
        ));

        let t0 = Instant::now();
        let first = store.prepare_dispatch(t0);
        assert!(first.is_some());
        let (_, sig1) = first.unwrap();

        // While in-flight, duplicate trigger is suppressed.
        assert!(store.prepare_dispatch(t0).is_none());

        // Even after completion, duplicate within dedup window is suppressed.
        sig1.mark_done();
        assert!(store.prepare_dispatch(t0 + Duration::from_secs(1)).is_none());

        // After dedup window elapses, dispatch is allowed again.
        let after_window = store.prepare_dispatch(t0 + OFFLINE_DEDUP_WINDOW + Duration::from_millis(1));
        assert!(after_window.is_some());
        after_window.unwrap().1.mark_done();

        // A fresh POST heartbeat resets dedup immediately.
        assert!(store.capture(
            "p1",
            "https://wao.wayuwa.cn",
            "mac-dev-1",
            "mac",
            "/api/conversations/presence",
            "POST",
            jar.clone(),
            client.clone(),
        ));
        let after_heartbeat = store.prepare_dispatch(t0 + Duration::from_secs(6));
        assert!(after_heartbeat.is_some());
        after_heartbeat.unwrap().1.mark_done();

        // Explicit wake reset also clears dedup.
        store.reset_dedup();
        let after_wake = store.prepare_dispatch(t0 + Duration::from_secs(6));
        assert!(after_wake.is_some());
        after_wake.unwrap().1.mark_done();
    }

    #[test]
    fn offline_reason_wire_values_match_contract() {
        assert_eq!(OfflineReason::AppExit.as_str(), "app_exit");
        assert_eq!(OfflineReason::WindowClose.as_str(), "window_close");
        assert_eq!(OfflineReason::SystemSleep.as_str(), "system_sleep");
    }

    #[test]
    fn trigger_async_posts_cookie_headers_and_body_without_window_over_wire() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let origin = format!("http://{addr}");

        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut buf = vec![0u8; 4096];
            let n = stream.read(&mut buf).unwrap();
            let req_text = String::from_utf8_lossy(&buf[..n]).into_owned();
            let resp = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 36\r\nConnection: close\r\n\r\n{\"code\":0,\"message\":\"ok\",\"data\":null}";
            let _ = stream.write_all(resp.as_bytes());
            req_text
        });

        let jar = Arc::new(reqwest::cookie::Jar::default());
        let url: reqwest::Url = format!("{origin}/").parse().unwrap();
        jar.add_cookie_str("WAO_SESSION=wire-cookie-xyz; Path=/", &url);
        let client = Client::builder()
            .no_proxy()
            .cookie_provider(jar.clone())
            .build()
            .unwrap();

        let store = PresenceOfflineStore::default();
        assert!(store.capture(
            "p1",
            &origin,
            "mac-wire-device-01",
            "mac",
            "/api/conversations/presence",
            "POST",
            jar,
            client,
        ));
        assert!(store.trigger_async(OfflineReason::AppExit, "1.1.10".to_owned()));
        store.wait_inflight(Duration::from_secs(2));

        let raw_req = server.join().unwrap();
        let lower = raw_req.to_ascii_lowercase();
        assert!(raw_req.starts_with("POST /api/conversations/presence/offline HTTP/1.1\r\n"));
        assert!(lower.contains("cookie: wao_session=wire-cookie-xyz"));
        assert!(lower.contains("x-wao-device-id: mac-wire-device-01"));
        assert!(lower.contains("x-wao-client-platform: mac"));
        assert!(!lower.contains("x-wao-window-id:"));

        let body_str = raw_req.split("\r\n\r\n").nth(1).unwrap_or("");
        let parsed: Value = serde_json::from_str(body_str).unwrap();
        assert_eq!(parsed["deviceId"], "mac-wire-device-01");
        assert_eq!(parsed["platform"], "mac");
        assert_eq!(parsed["reason"], "app_exit");
        assert!(parsed.get("window").is_none());
    }
}
