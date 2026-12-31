//! Permanent automated performance anti-regression guards for `wao-client`.
//! These tests enforce the non-negotiable CPU, memory, subprocess, SQLite, and
//! custom-protocol redlines established in Round 1 (PR #463) and Round 2.

use super::*;

#[cfg(target_os = "macos")]
#[test]
fn guard_orca_monitor_poll_bounds_and_schedule_redlines() {
    // 1. Subprocess TTL & poll cadence redlines (forbid collapsing back to 2s/10s/30s storms).
    assert!(
        orca_monitor::UNREACHABLE_BOT_LIST_TTL >= orca_monitor::BOT_LIST_TTL
            && orca_monitor::UNREACHABLE_BOT_LIST_TTL >= Duration::from_secs(300),
        "UNREACHABLE_BOT_LIST_TTL must never collapse below BOT_LIST_TTL / 300s"
    );
    assert!(orca_monitor::FAST_ACTIVE_INTERVAL >= Duration::from_secs(30));
    assert!(orca_monitor::FAST_UNFOCUSED_INTERVAL >= Duration::from_secs(120));
    assert!(orca_monitor::REMOTE_ACTIVE_INTERVAL >= Duration::from_secs(180));
    assert!(orca_monitor::WORKTREE_INTERVAL >= Duration::from_secs(60));
    assert!(orca_monitor::WORKTREE_CACHE_TTL >= Duration::from_secs(30));
    assert!(orca_monitor::FOCUS_REFRESH_MIN_AGE >= Duration::from_secs(45));
    assert!(orca_monitor::EVENT_REFRESH_DEBOUNCE >= Duration::from_secs(2));
    assert!(orca_monitor::PENDING_RETURN_TTL <= Duration::from_secs(600));
    assert!(orca_monitor::MAX_CONCURRENT_ITEM_LISTS <= 4);
    assert!(orca_monitor::REMOTE_CLI_TIMEOUT <= Duration::from_secs(6));

    // 2. Monotonic remote exponential backoff bounded cleanly in [60s, 600s].
    assert!(!orca_monitor::REMOTE_ENV_BACKOFF_SECS.is_empty());
    assert!(orca_monitor::REMOTE_ENV_BACKOFF_SECS[0] >= 60);
    assert!(*orca_monitor::REMOTE_ENV_BACKOFF_SECS.last().unwrap() <= 600);
    for pair in orca_monitor::REMOTE_ENV_BACKOFF_SECS.windows(2) {
        assert!(pair[1] >= pair[0], "remote backoff must be monotonic");
    }

    // 3. Hidden / minimized / locked / idle states must stop remote and background polls.
    for state in [
        orca_monitor::MonitorActivityState {
            window_visible: false,
            window_minimized: false,
            window_focused: false,
            picker_visible: false,
            has_needs_you: true,
            desktop_idle_secs: 0,
        },
        orca_monitor::MonitorActivityState {
            window_visible: true,
            window_minimized: true,
            window_focused: false,
            picker_visible: false,
            has_needs_you: true,
            desktop_idle_secs: 0,
        },
        orca_monitor::MonitorActivityState {
            window_visible: true,
            window_minimized: false,
            window_focused: true,
            picker_visible: false,
            has_needs_you: true,
            desktop_idle_secs: -1,
        },
        orca_monitor::MonitorActivityState {
            window_visible: true,
            window_minimized: false,
            window_focused: true,
            picker_visible: false,
            has_needs_you: true,
            desktop_idle_secs: 300,
        },
    ] {
        let sched = orca_monitor::decide_monitor_schedule(state);
        assert_eq!(sched.fast_interval, None);
        assert!(!sched.include_remote_envs);
        assert!(!sched.include_worktrees);
        assert!(sched.loop_sleep >= Duration::from_secs(10));
    }

    // 4. Unfocused visible window polls local-only at a slow interval (never remote envs).
    let unfocused = orca_monitor::decide_monitor_schedule(orca_monitor::MonitorActivityState {
        window_visible: true,
        window_minimized: false,
        window_focused: false,
        picker_visible: false,
        has_needs_you: false,
        desktop_idle_secs: 5,
    });
    assert!(unfocused.fast_interval.is_some_and(|d| d >= Duration::from_secs(120)));
    assert!(!unfocused.include_remote_envs);
    assert!(!unfocused.include_worktrees);
    assert!(unfocused.loop_sleep >= Duration::from_secs(10));

    // 5. Redundant tray rebuild guards.
    assert!(!orca_monitor::should_sync_tray_on_publish(false, true));
    assert!(orca_monitor::should_sync_tray_on_publish(false, false));
    assert!(orca_monitor::should_sync_tray_on_publish(true, true));
    assert!(!orca_monitor::should_sync_tray_on_base_update("1", "1", "1", "1", true));
    assert!(orca_monitor::should_sync_tray_on_base_update("1", "1", "1", "1", false));
    assert!(orca_monitor::should_sync_tray_on_base_update("1", "1", "2", "1", true));

    // 6. Remote env backoff tracker enforces cap and resets on success.
    let mut tracker = orca_monitor::RemoteEnvBackoffTracker::default();
    let t0 = std::time::Instant::now();
    assert_eq!(tracker.record_failure("dead-env", t0), Duration::from_secs(60));
    assert!(tracker.should_skip("dead-env", t0 + Duration::from_secs(30)));
    assert_eq!(tracker.record_failure("dead-env", t0), Duration::from_secs(120));
    assert_eq!(tracker.record_failure("dead-env", t0), Duration::from_secs(300));
    assert_eq!(tracker.record_failure("dead-env", t0), Duration::from_secs(600));
    assert_eq!(tracker.record_failure("dead-env", t0), Duration::from_secs(600));
    tracker.record_success("dead-env");
    assert!(!tracker.should_skip("dead-env", t0));
}

#[cfg(target_os = "macos")]
#[test]
fn guard_orca_regia_single_flight_and_inactive_ttl_redlines() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use std::thread;

    assert!(orca_regia::REGIA_CACHE_TTL >= Duration::from_secs(5));
    assert!(orca_regia::REGIA_INACTIVE_CACHE_TTL >= Duration::from_secs(30));

    let cache = Arc::new(orca_regia::RegiaSnapshotCacheState::default());
    let calls = Arc::new(AtomicUsize::new(0));
    let t0 = std::time::Instant::now();
    let handles: Vec<_> = (0..4)
        .map(|_| {
            let cache = Arc::clone(&cache);
            let calls = Arc::clone(&calls);
            thread::spawn(move || {
                cache.get_or_fetch_with_ttl(false, t0, orca_regia::REGIA_CACHE_TTL, || {
                    let n = calls.fetch_add(1, Ordering::SeqCst) + 1;
                    thread::sleep(Duration::from_millis(40));
                    orca_regia::RegiaSnapshotDto {
                        fetched_at: n as i64,
                        installed: true,
                        running: true,
                        error: None,
                        summary: Default::default(),
                        bots: Vec::new(),
                        workers: Vec::new(),
                        items: Vec::new(),
                        open_prs: Vec::new(),
                    }
                })
            })
        })
        .collect();
    for h in handles {
        assert_eq!(h.join().unwrap().fetched_at, 1);
    }
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[cfg(target_os = "macos")]
#[test]
fn guard_agy_quota_and_wetype_voice_sync_backoff_redlines() {
    assert!(agy_quota::POLL_INTERVAL >= Duration::from_secs(30));
    assert_eq!(agy_quota::RETRY_BACKOFF_SECS, &[60, 180, 600]);
    assert_eq!(agy_quota::retry_backoff_for_failures(1), Duration::from_secs(60));
    assert_eq!(agy_quota::retry_backoff_for_failures(2), Duration::from_secs(180));
    assert_eq!(agy_quota::retry_backoff_for_failures(3), Duration::from_secs(600));
    assert_eq!(agy_quota::retry_backoff_for_failures(10), Duration::from_secs(600));

    assert!(wetype_voice_sync::WATCH_IDLE_POLL_INTERVAL >= Duration::from_millis(2000));
    assert!(wetype_voice_sync::WATCH_IDLE_POLL_INTERVAL > wetype_voice_sync::WATCH_ACTIVE_POLL_INTERVAL);
}

#[test]
fn guard_web_protocol_sse_concurrency_and_media_verification_cache() {
    // 1. Reject buffered GET/HEAD SSE while permitting POST streams.
    assert!(web_protocol::is_unsupported_buffered_sse_request(
        "GET",
        "/api/task-changes",
        None
    ));
    assert!(web_protocol::is_unsupported_buffered_sse_request(
        "HEAD",
        "/api/conversations/events?x=1",
        None
    ));
    assert!(web_protocol::is_unsupported_buffered_sse_request(
        "GET",
        "/api/custom",
        Some("text/event-stream")
    ));
    assert!(!web_protocol::is_unsupported_buffered_sse_request(
        "POST",
        "/api/ai/stream",
        Some("text/event-stream")
    ));
    assert!(web_protocol::is_unsupported_buffered_sse_response(
        "GET",
        "text/event-stream; charset=utf-8"
    ));
    assert!(!web_protocol::is_unsupported_buffered_sse_response(
        "POST",
        "text/event-stream"
    ));

    // 2. Bounded remote forward worker pool & strict legacy asset path matching.
    assert!(web_protocol::MAX_API_FORWARD_WORKERS <= 16);
    assert!(!web_protocol::is_legacy_asset_path("/api/images/abc/preview"));
    assert!(web_protocol::is_legacy_asset_path("/api/images/abc/raw"));

    // 3. Verified media cache avoids repeat SHA-256 hashing and reads only Range slices.
    let dir = tempfile::tempdir().unwrap();
    let media_path = dir.path().join("blob");
    let payload = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ".to_vec();
    fs::write(&media_path, &payload).unwrap();
    let sha = hash(&payload);
    let cache = web_protocol::VerifiedMediaCache::default();

    // Cold miss hashes once.
    let (resp1, hashed1, read1) = web_protocol::read_verified_cached_media_with_cache(
        &cache,
        "p1",
        &media_path,
        &sha,
        1,
        "/api/files/f1/download",
        "application/octet-stream",
        "attachment; filename=\"a.bin\"",
        None,
        false,
    )
    .unwrap()
    .expect("cold hit");
    assert!(hashed1);
    assert_eq!(read1, payload.len());
    assert_eq!(resp1.body(), &payload);

    // Warm HEAD reads 0 bytes and skips hashing.
    let (resp_head, hashed_head, read_head) = web_protocol::read_verified_cached_media_with_cache(
        &cache,
        "p1",
        &media_path,
        &sha,
        1,
        "/api/files/f1/download",
        "application/octet-stream",
        "attachment; filename=\"a.bin\"",
        None,
        true,
    )
    .unwrap()
    .expect("warm head");
    assert!(!hashed_head);
    assert_eq!(read_head, 0);
    assert!(resp_head.body().is_empty());
    assert_eq!(
        resp_head.headers().get("content-length").and_then(|v| v.to_str().ok()),
        Some("36")
    );

    // Warm Range reads only the requested 8 bytes and skips hashing.
    let (resp_range, hashed_range, read_range) = web_protocol::read_verified_cached_media_with_cache(
        &cache,
        "p1",
        &media_path,
        &sha,
        1,
        "/api/files/f1/download",
        "application/octet-stream",
        "attachment; filename=\"a.bin\"",
        Some("bytes=4-11"),
        false,
    )
    .unwrap()
    .expect("warm range");
    assert!(!hashed_range);
    assert_eq!(read_range, 8);
    assert_eq!(resp_range.status().as_u16(), 206);
    assert_eq!(resp_range.body(), &payload[4..=11]);

    // Epoch bump forces re-verification.
    let (_, hashed_epoch, _) = web_protocol::read_verified_cached_media_with_cache(
        &cache,
        "p1",
        &media_path,
        &sha,
        2,
        "/api/files/f1/download",
        "application/octet-stream",
        "attachment; filename=\"a.bin\"",
        None,
        false,
    )
    .unwrap()
    .expect("epoch reverify");
    assert!(hashed_epoch);

    // File mutation invalidates cache and rejects mismatched digest.
    fs::write(&media_path, b"corrupted-different-length-payload-data").unwrap();
    let mutated = web_protocol::read_verified_cached_media_with_cache(
        &cache,
        "p1",
        &media_path,
        &sha,
        2,
        "/api/files/f1/download",
        "application/octet-stream",
        "attachment; filename=\"a.bin\"",
        None,
        false,
    )
    .unwrap();
    assert!(mutated.is_none());
}

#[test]
fn guard_sqlite_indexes_search_cache_and_snapshot_slimming() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("guards.db");
    let mut vault = Vault {
        #[cfg(target_os = "macos")]
        files: Default::default(),
        cookies: Arc::default(),
        prepared: None,
        profile: "guard".into(),
        db: connect(&file, &random()?, false)?,
        screenshot_key: hash(b"guard-key"),
        root: dir.path().to_path_buf(),
        preview: None,
        search_docs_cache: None,
    };

    // 1. Verify SQLite uses dedicated indexes instead of full-table scans.
    let deadline_plan: String = vault
        .db
        .query_row(
            "EXPLAIN QUERY PLAN SELECT payload FROM records WHERE deadline<>0 AND deadline<=?",
            [now()],
            |r| r.get(3),
        )?;
    assert!(
        deadline_plan.contains("idx_records_deadline_nonzero"),
        "expected idx_records_deadline_nonzero in plan, got: {deadline_plan}"
    );
    let media_plan: String = vault
        .db
        .query_row(
            "EXPLAIN QUERY PLAN SELECT COUNT(*) FROM media_cache WHERE sha256=?",
            ["abc"],
            |r| r.get(3),
        )?;
    assert!(
        media_plan.contains("idx_media_cache_sha256"),
        "expected idx_media_cache_sha256 in plan, got: {media_plan}"
    );

    // 2. Verify tight pre-filter rejects tasks containing Tiptap "type":"doc".
    assert!(!may_be_doc_or_note_record(
        r#"{"key":"t1","value":{"kind":"task","title":"T","body":"type\":\"doc"}}"#
    ));
    assert!(may_be_doc_or_note_record(
        r#"{"key":"d1","value":{"kind":"doc","title":"D"}}"#
    ));
    assert!(may_be_doc_or_note_record(
        r#"{"key":"n1","value":{"kind": "note","title":"N"}}"#
    ));

    // 3. Seed doc + drawing and verify workspace_bytes slimming + lossless commit merge + FTS5.
    let doc_row = json!({
        "key": "d-key",
        "deadline": 0,
        "files": [],
        "value": {
            "id": "doc-1",
            "kind": "doc",
            "title": "防回归文档",
            "body": "唯一关键词-ALPHA",
            "parent": "kb-1",
            "folder": "f-1",
            "shared": false,
            "version": "1:false:f-1",
            "rich": {"version": 1, "document": null, "markdown": "唯一关键词-ALPHA"}
        },
        "base": {
            "id": "doc-1",
            "kind": "doc",
            "title": "防回归文档",
            "body": "唯一关键词-ALPHA",
            "parent": "kb-1",
            "folder": "f-1",
            "shared": false,
            "version": "1:false:f-1"
        },
        "web": {"id": "doc-1", "rev": 1, "content": {"version": 1, "document": null, "markdown": "唯一关键词-ALPHA"}}
    });
    let drawing_row = json!({
        "key": "drw-key",
        "deadline": 0,
        "files": [],
        "value": {
            "id": "drw-1",
            "kind": "drawing",
            "title": "架构图",
            "body": "{\"type\":\"wao-drawio\",\"xml\":\"<mxfile/>\"}",
            "engine": "drawio",
            "shared": false,
            "version": "1:false:"
        },
        "web": {"id": "drw-1", "engine": "drawio", "revision": 1, "sceneJson": "{\"type\":\"wao-drawio\",\"xml\":\"<mxfile/>\"}"}
    });
    handle(&mut vault, false, "commit", &json!({"rows": [doc_row, drawing_row]}))?;

    let snapshot: Vec<Value> = serde_json::from_slice(&workspace_bytes(&vault.db)?)?;
    let snap_doc = snapshot.iter().find(|r| r["key"] == "d-key").unwrap();
    let snap_drw = snapshot.iter().find(|r| r["key"] == "drw-key").unwrap();
    assert_eq!(snap_doc["bodyDeferred"], true);
    assert_eq!(snap_doc["value"]["body"], "");
    assert_eq!(snap_drw["bodyDeferred"], true);
    assert!(snap_drw["web"].get("sceneJson").is_none());
    assert_eq!(record_get(&vault.db, "d-key")?["value"]["body"], "唯一关键词-ALPHA");

    let mut meta_patch = snap_doc.clone();
    meta_patch["value"]["title"] = json!("防回归文档-改名");
    handle(&mut vault, false, "commit", &json!({"rows": [meta_patch]}))?;
    assert_eq!(record_get(&vault.db, "d-key")?["value"]["body"], "唯一关键词-ALPHA");
    assert_eq!(list(&vault.db, "唯一关键词-ALPHA")?.len(), 1);

    // 4. Vault::search_docs_cached serves from memory cache until invalidated by commit or deadline.
    let first = vault.search_docs_cached()?;
    assert_eq!(first.as_array().unwrap().len(), 1);
    // Insert a row directly behind commit's back to prove repeat call hits cache (zero re-scan).
    let sneaky = json!({
        "key": "d-sneaky",
        "deadline": 0,
        "files": [],
        "value": {"id": "doc-sneaky", "kind": "doc", "title": "绕过写入", "body": "x", "parent": "kb-1", "shared": false},
        "web": {"id": "doc-sneaky", "rev": 1}
    });
    vault
        .db
        .execute("INSERT INTO records VALUES ('d-sneaky', ?, 0)", [sneaky.to_string()])?;
    let cached = vault.search_docs_cached()?;
    assert_eq!(cached.as_array().unwrap().len(), 1);

    // Committing a task does NOT invalidate doc/note search cache.
    let task_row = json!({
        "key": "t-1",
        "deadline": 0,
        "files": [],
        "value": {"id": "task-1", "kind": "task", "title": "普通任务", "body": "", "shared": false},
        "web": {"id": "task-1"}
    });
    handle(&mut vault, false, "commit", &json!({"rows": [task_row]}))?;
    assert_eq!(vault.search_docs_cached()?.as_array().unwrap().len(), 1);

    // Committing a doc DOES invalidate cache so fresh row becomes visible immediately.
    handle(&mut vault, false, "commit", &json!({"rows": [sneaky]}))?;
    assert_eq!(vault.search_docs_cached()?.as_array().unwrap().len(), 2);

    // Earliest expired deadline also forces rebuild automatically.
    let expired_doc = json!({
        "key": "d-exp",
        "deadline": now() - 1,
        "files": [],
        "value": {"id": "doc-exp", "kind": "doc", "title": "过期", "body": "", "parent": "kb-1", "shared": true},
        "web": {"id": "doc-exp", "rev": 1}
    });
    handle(&mut vault, false, "commit", &json!({"rows": [expired_doc]}))?;
    assert_eq!(vault.search_docs_cached()?.as_array().unwrap().len(), 2);
    if let Some(cache) = vault.search_docs_cache.as_mut() {
        cache.earliest_deadline = Some(now() - 1);
    }
    vault.db.execute("DELETE FROM records WHERE id='d-sneaky'", [])?;
    assert_eq!(vault.search_docs_cached()?.as_array().unwrap().len(), 1);

    Ok(())
}

#[cfg(target_os = "macos")]
#[test]
fn guard_orca_multihost_discovery_backoff_and_single_flight() {
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };
    use std::thread;

    assert_eq!(orca_bridge::REMOTE_DISCOVERY_BACKOFF_SECS, &[60, 120, 300, 600]);
    assert!(orca_bridge::BOT_CACHE_FRESH_TTL >= Duration::from_secs(30));
    assert!(orca_bridge::BOT_CACHE_MIN_REFRESH_GAP >= Duration::from_secs(5));

    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(orca_bridge::OrcaBotDiscoveryState::default());
    let calls = Arc::new(AtomicUsize::new(0));
    let handles: Vec<_> = (0..4)
        .map(|_| {
            let state = Arc::clone(&state);
            let calls = Arc::clone(&calls);
            let home = dir.path().to_path_buf();
            thread::spawn(move || {
                state.get_or_refresh_with(&home, true, std::time::Instant::now(), move |_, _| {
                    calls.fetch_add(1, Ordering::AcqRel);
                    thread::sleep(Duration::from_millis(30));
                    orca_bridge::PersistedBotCache {
                        version: 1,
                        installed: true,
                        running: true,
                        executable: None,
                        cached_at: "2026-12-31T08:00:00Z".to_owned(),
                        groups: Vec::new(),
                        error: None,
                    }
                })
            })
        })
        .collect();
    for h in handles {
        assert_eq!(h.join().unwrap()["running"], true);
    }
    assert_eq!(calls.load(Ordering::Acquire), 1);
}

#[cfg(target_os = "macos")]
#[test]
fn guard_orca_handoff_queue_empty_zero_wake_and_bounded_backoff() {
    assert!(!orca_handoff_queue::HANDOFF_RETRY_BACKOFF_SECS.is_empty());
    assert!(orca_handoff_queue::HANDOFF_RETRY_BACKOFF_SECS[0] >= 15);
    assert!(*orca_handoff_queue::HANDOFF_RETRY_BACKOFF_SECS.last().unwrap() <= 600);
    for pair in orca_handoff_queue::HANDOFF_RETRY_BACKOFF_SECS.windows(2) {
        assert!(pair[1] >= pair[0], "handoff queue backoff must be monotonic");
    }
    assert!(orca_handoff_queue::FOCUS_FLUSH_COOLDOWN >= Duration::from_secs(30));
    assert!(orca_handoff_queue::ONLINE_KICK_COOLDOWN >= Duration::from_secs(5));

    let state = orca_handoff_queue::OrcaHandoffQueueState::default();
    let now = std::time::Instant::now();
    state.notify_window_focus_at(now);
    state.notify_online_at(now, orca_handoff_queue::now_millis());
    assert!(!state.has_pending());
    assert_eq!(state.worker_spawn_count(), 0);
}

#[cfg(target_os = "macos")]
#[test]
fn guard_orca_handoff_tracker_zero_poll_bounds_and_isolation() {
    assert_eq!(orca_handoff_tracker::MAX_TRACKED_TASKS, 50);
    assert_eq!(
        orca_handoff_tracker::TASK_TTL_MS,
        7 * 24 * 60 * 60 * 1000
    );
    assert_eq!(orca_handoff_tracker::MAX_SUMMARY_CHARS, 280);
    assert!(!orca_handoff_tracker::RECEIPT_RETRY_BACKOFF_SECS.is_empty());
    assert!(orca_handoff_tracker::RECEIPT_RETRY_BACKOFF_SECS[0] >= 15);
    assert!(*orca_handoff_tracker::RECEIPT_RETRY_BACKOFF_SECS.last().unwrap() <= 600);
    for pair in orca_handoff_tracker::RECEIPT_RETRY_BACKOFF_SECS.windows(2) {
        assert!(pair[1] >= pair[0], "tracker retry backoff must be monotonic");
    }
    assert!(orca_handoff_tracker::FOCUS_CHECK_COOLDOWN >= Duration::from_secs(15));
    assert!(orca_handoff_tracker::ONLINE_FLUSH_COOLDOWN >= Duration::from_secs(5));
    assert!(orca_handoff_tracker::ITEM_PROBE_COOLDOWN >= Duration::from_secs(30));

    let dir = tempfile::tempdir().unwrap();
    let missing = dir.path().join("orca-handoff-tracker-v1.json");
    let state = orca_handoff_tracker::OrcaHandoffTrackerState::default();
    let now = std::time::Instant::now();
    assert!(!state.has_work());
    assert!(!state.notify_window_focus_at(now));
    assert!(!state.notify_online_at(now, orca_handoff_queue::now_millis()));
    state.reconcile_with_runners(
        &missing,
        None,
        now,
        orca_handoff_queue::now_millis(),
        orca_handoff_tracker::ITEM_PROBE_COOLDOWN,
        |_, _| panic!("empty tracker must never list items"),
        |_, _| panic!("empty tracker must never show item"),
        |_, _| panic!("empty tracker must never post receipt"),
    );
    assert_eq!(state.wake_count(), 0);

    assert!(orca_handoff_tracker::is_company_bot_or_context(
        "bot_tms",
        Some("小士达"),
        None,
        None
    ));
    assert!(orca_handoff_tracker::is_company_bot_or_context(
        "bot_ok",
        Some("WAO助手"),
        Some("xingshi/xswc-tms"),
        Some("https://codeup.aliyun.com/xingshi/xswc/change/12")
    ));
    assert!(!orca_handoff_tracker::is_company_bot_or_context(
        "bot_pd",
        Some("产品经理-乔布斯（24h）"),
        Some("wayuwadi/wao"),
        Some("https://github.com/wayuwadi/wao/pull/492")
    ));
}
