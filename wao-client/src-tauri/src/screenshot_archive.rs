//! An optional per-profile SQLCipher sidecar, excluded from workspace sync and backups.
use super::super::{connect, hash, read, set, Result};
use super::{Inner, PinRecord};
use rusqlite::{params, Connection};
use std::path::Path;

pub(super) fn open(path: &Path, key: &str) -> Result<Connection> {
    let db = connect(path, key, false)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS pins(id TEXT PRIMARY KEY, meta TEXT NOT NULL, image BLOB);
         CREATE TABLE IF NOT EXISTS shot_details(digest TEXT PRIMARY KEY, meta TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS history(seq INTEGER PRIMARY KEY, digest TEXT UNIQUE, image BLOB NOT NULL);"
    )?;
    Ok(db)
}

pub(super) fn enabled(db: &Connection) -> Result<bool> {
    Ok(read(db, "restore")?.as_deref() == Some("yes"))
}

pub(super) fn disable(db: &Connection) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    tx.execute_batch("DELETE FROM pins; DELETE FROM history; DELETE FROM shot_details;")?;
    set(&tx, "restore", "no")?;
    tx.commit()?;
    Ok(())
}

pub(super) fn checkpoint_best_effort(state: &Inner) -> Option<Connection> {
    if state.pins.is_empty() {
        return None;
    }
    let temporary = if state.archive.is_none() {
        let Some((path, key)) = state.archive_key.as_ref() else {
            eprintln!("wao screenshot_archive: missing archive key during restart checkpoint");
            return None;
        };
        if let Some(parent) = path.parent() {
            if let Err(err) = std::fs::create_dir_all(parent) {
                eprintln!("wao screenshot_archive: create_dir_all failed during restart checkpoint: {err}");
                return None;
            }
        }
        match open(path, key) {
            Ok(db) => Some(db),
            Err(err) => {
                eprintln!("wao screenshot_archive: open failed during restart checkpoint: {err}");
                return None;
            }
        }
    } else {
        None
    };
    let db = state.archive.as_ref().or(temporary.as_ref())?;
    let tx = match db.unchecked_transaction() {
        Ok(tx) => tx,
        Err(err) => {
            eprintln!("wao screenshot_archive: begin tx failed during restart checkpoint: {err}");
            return None;
        }
    };
    if let Err(err) = tx.execute("DELETE FROM pins", []) {
        eprintln!("wao screenshot_archive: clear pins failed during restart checkpoint: {err}");
        return None;
    }
    for (id, pin) in &state.pins {
        if let Err(err) = save_pin(&tx, pin, true) {
            eprintln!("wao screenshot_archive: save pin {id} failed during restart checkpoint: {err}");
        }
    }
    if temporary.is_some() {
        if let Err(err) = set(&tx, "restore", "once") {
            eprintln!("wao screenshot_archive: mark restore=once failed during restart checkpoint: {err}");
            return None;
        }
    }
    if let Err(err) = tx.commit() {
        eprintln!("wao screenshot_archive: commit failed during restart checkpoint: {err}");
        return None;
    }
    temporary
}

// A confirmed restart can carry open pins across once without enabling
// history or persistent pin recovery for subsequent sessions.
#[cfg(test)]
pub(super) fn checkpoint(state: &Inner) -> Result<Option<Connection>> {
    if state.pins.is_empty() {
        return Ok(None);
    }
    let temporary = if state.archive.is_none() {
        let (path, key) = state.archive_key.as_ref().ok_or("缺少贴图存储位置")?;
        std::fs::create_dir_all(path.parent().ok_or("无效目录")?)?;
        Some(open(path, key)?)
    } else {
        None
    };
    let db = state
        .archive
        .as_ref()
        .or(temporary.as_ref())
        .ok_or("无法保存贴图")?;
    let tx = db.unchecked_transaction()?;
    tx.execute("DELETE FROM pins", [])?;
    for pin in state.pins.values() {
        save_pin(&tx, pin, true)?;
    }
    if temporary.is_some() {
        set(&tx, "restore", "once")?;
    }
    tx.commit()?;
    Ok(temporary)
}

pub(super) fn enable(state: &Inner, db: &Connection) -> Result<()> {
    let tx = db.unchecked_transaction()?;
    for pin in state.pins.values() {
        save_pin(&tx, pin, true)?;
    }
    for image in state.history.iter().rev() {
        append(&tx, image)?;
    }
    details(&tx, &state.details)?;
    set(&tx, "restore", "yes")?;
    tx.commit()?;
    Ok(())
}

pub(super) fn details(
    db: &Connection,
    details: &std::collections::HashMap<String, serde_json::Value>,
) -> Result<()> {
    db.execute("DELETE FROM shot_details", [])?;
    for (id, meta) in details {
        db.execute(
            "INSERT INTO shot_details VALUES(?1,?2)",
            params![id, meta.to_string()],
        )?;
    }
    Ok(())
}

fn append(db: &Connection, image: &[u8]) -> Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO history(digest,image) VALUES(?1,?2)",
        params![hash(image), image],
    )?;
    db.execute_batch(
        "DELETE FROM history WHERE seq IN (
        SELECT seq FROM (SELECT seq, row_number() OVER w AS n, sum(length(image)) OVER w AS bytes
         FROM history WINDOW w AS (ORDER BY seq DESC)) WHERE n>10 OR bytes>67108864)",
    )?;
    Ok(())
}

pub(super) fn save_pin(db: &Connection, pin: &PinRecord, image: bool) -> Result<()> {
    let meta = serde_json::to_string(pin)?;
    if image {
        db.execute(
            "INSERT OR REPLACE INTO pins(id,meta,image) VALUES(?1,?2,?3)",
            params![pin.id, meta, pin.png],
        )?;
    } else {
        db.execute("UPDATE pins SET meta=?2 WHERE id=?1", params![pin.id, meta])?;
    }
    Ok(())
}

pub(super) fn restore(db: &Connection, state: &mut Inner) -> Result<Vec<PinRecord>> {
    let mut shots = db.prepare("SELECT image FROM history ORDER BY seq DESC LIMIT 10")?;
    state.history = shots
        .query_map([], |row| row.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    state.details.clear();
    for image in &state.history {
        let id = hash(image);
        let raw: String = db.query_row(
            "SELECT COALESCE((SELECT meta FROM shot_details WHERE digest=?1),'{}')",
            [&id],
            |row| row.get(0),
        )?;
        state.details.insert(id, serde_json::from_str(&raw)?);
    }
    let mut pins = db.prepare("SELECT meta,image FROM pins ORDER BY rowid")?;
    let mut rows = pins.query([])?;
    let mut windows = vec![];
    while let Some(row) = rows.next()? {
        let mut pin: PinRecord = serde_json::from_str(&row.get::<_, String>(0)?)?;
        pin.png = row.get(1)?;
        windows.push(pin);
    }
    Ok(windows)
}

impl Inner {
    pub(super) fn persist_pin(&self, id: &str, image: bool) -> std::result::Result<(), String> {
        if let Some(db) = &self.archive {
            if let Some(pin) = self.pins.get(id) {
                save_pin(db, pin, image).map_err(|e| format!("无法保存贴图，请重试：{e}"))?;
            } else {
                db.execute("DELETE FROM pins WHERE id=?1", [id])
                    .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }
    pub(super) fn persist_history(&self, image: &[u8]) -> Result<()> {
        if let Some(db) = &self.archive {
            let tx = db.unchecked_transaction()?;
            append(&tx, image)?;
            details(&tx, &self.details)?;
            tx.commit()?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restart_preserves_pins_once_without_enabling_history() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("shots/test.db");
        let key = hash(b"example");
        let mut state = Inner {
            archive_key: Some((path.clone(), key.clone())),
            ..Default::default()
        };
        assert!(checkpoint(&state)?.is_none());
        state.remember(b"not part of the upgrade");
        let pin = PinRecord {
            id: "pin".into(),
            text: Some("example pin".into()),
            ..Default::default()
        };
        state.pins.insert(pin.id.clone(), pin);
        drop(checkpoint(&state)?);
        let db = open(&path, &key)?;
        assert!(!enabled(&db)?);
        assert_eq!(read(&db, "restore")?.as_deref(), Some("once"));
        let mut fresh = Inner::default();
        assert_eq!(
            restore(&db, &mut fresh)?[0].text.as_deref(),
            Some("example pin")
        );
        assert!(fresh.history.is_empty());
        disable(&db)?;
        assert!(restore(&db, &mut fresh)?.is_empty());
        Ok(())
    }

    #[test]
    fn encrypted_history_is_bounded_and_opt_in() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("test.db");
        let key = hash(b"synthetic");
        let db = open(&path, &key)?;
        assert!(!enabled(&db)?);
        let mut state = Inner::default();
        state.remember(b"synthetic-private-pixels");
        state
            .details
            .get_mut(&hash(b"synthetic-private-pixels"))
            .unwrap()["tag"] = serde_json::json!("example");
        let pin = PinRecord {
            id: "demo".into(),
            kind: "image".into(),
            png: Some(vec![1, 2, 3]),
            group: "草稿".into(),
            hidden: true,
            width: 320.,
            height: 160.,
            opacity: 0.75,
            ..Default::default()
        };
        state.pins.insert(pin.id.clone(), pin);
        enable(&state, &db)?;
        drop(db);
        assert!(!std::fs::read(&path)?
            .windows(24)
            .any(|w| w == b"synthetic-private-pixels"));
        assert!(open(&path, &hash(b"different")).is_err());
        let db = open(&path, &key)?;
        assert!(enabled(&db)?);
        let mut saved = restore(&db, &mut state)?;
        assert_eq!(
            state.details[&hash(b"synthetic-private-pixels")]["tag"],
            "example"
        );
        let mut pin = saved.pop().unwrap();
        assert!(pin.hidden);
        assert_eq!(pin.group, "草稿");
        assert_eq!(pin.opacity, 0.75);
        pin.hidden = false;
        save_pin(&db, &pin, false)?;
        let restored = restore(&db, &mut state)?.pop().unwrap();
        assert!(!restored.hidden);
        assert_eq!(restored.png, Some(vec![1, 2, 3]));
        for i in 0..14 {
            append(&db, &[i])?;
        }
        restore(&db, &mut state)?;
        assert_eq!(state.history.len(), 10);
        assert_eq!(state.history[0], vec![13]);
        disable(&db)?;
        assert!(restore(&db, &mut state)?.is_empty());
        assert!(state.history.is_empty());
        assert!(!enabled(&db)?);
        Ok(())
    }
}
