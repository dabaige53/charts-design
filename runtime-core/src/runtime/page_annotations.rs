//! Page-level annotation persistence shared by author projects and published workspaces.
//! Each page stores its annotations lazily in `pages/<pageId>/annotations.sqlite3`.
use super::{
    error::{require, Error, Result},
    model,
    serialization::{canonical_json, utcnow},
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::Path,
    time::Duration,
};

const SCHEMA: &str = "
PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS annotations (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL CHECK(origin IN ('author', 'reader')),
  component_id TEXT,
  source_publication_version TEXT,
  visibility TEXT NOT NULL DEFAULT 'private',
  status TEXT NOT NULL DEFAULT 'open',
  payload TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS annotation_history (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  annotation_id TEXT NOT NULL,
  origin TEXT NOT NULL CHECK(origin IN ('author', 'reader')),
  action TEXT NOT NULL,
  publication_version TEXT,
  at TEXT NOT NULL,
  payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_annotation_history_id ON annotation_history(annotation_id, seq);
";

#[derive(Debug, Clone, Default)]
pub struct MergeSummary {
    pub inserted: usize,
    pub updated: usize,
    pub deleted: usize,
    pub unchanged: usize,
    pub reader_preserved: usize,
}

#[derive(Debug, Clone, Default)]
pub struct SyncSummary {
    pub inserted: usize,
    pub updated: usize,
    pub unchanged: usize,
    pub total_reader: usize,
}

fn open_rw(path: &Path) -> Result<Connection> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let db = Connection::open(path)?;
    db.busy_timeout(Duration::from_secs(10))?;
    db.execute_batch(SCHEMA)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(db)
}

fn open_ro(path: &Path) -> Result<Option<Connection>> {
    if !path.is_file() {
        return Ok(None);
    }
    let db = Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    db.busy_timeout(Duration::from_secs(10))?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")?;
    Ok(Some(db))
}

pub fn fingerprint(value: &Value) -> Result<String> {
    let raw = canonical_json(value)?;
    Ok(format!("{:x}", Sha256::digest(raw.as_bytes())))
}

pub fn normalize_visibility(value: Option<&str>, default_visibility: &str) -> Result<String> {
    match value.unwrap_or(default_visibility) {
        "public" => Ok("public".to_owned()),
        "private" => Ok("private".to_owned()),
        _ => Err(Error::new(
            "INVALID_ARGUMENT",
            "Annotation visibility must be 'public' or 'private'",
        )),
    }
}

pub fn normalize_status(value: Option<&str>) -> Result<String> {
    match value.unwrap_or("open") {
        "open" => Ok("open".to_owned()),
        "resolved" => Ok("resolved".to_owned()),
        _ => Err(Error::new(
            "INVALID_ARGUMENT",
            "Annotation status must be 'open' or 'resolved'",
        )),
    }
}

fn strip_transient(note: &Value) -> Value {
    let mut clean = note.clone();
    if let Some(obj) = clean.as_object_mut() {
        obj.remove("updatedAt");
    }
    clean
}

type NormalizedNote = (
    String,
    Value,
    String,
    Option<String>,
    Option<String>,
    String,
    String,
    String,
);

fn normalize_note_object(
    mut note: Value,
    origin: &str,
    default_visibility: &str,
    source_publication_version: Option<&str>,
    now: &str,
) -> Result<NormalizedNote> {
    require(
        origin == "author" || origin == "reader",
        "Invalid annotation origin",
        "INVALID_ARGUMENT",
    )?;
    let obj = note
        .as_object_mut()
        .ok_or_else(|| Error::new("INVALID_ARGUMENT", "Annotation must be an object"))?;
    obj.remove("updatedAt");
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 120)
        .ok_or_else(|| Error::new("INVALID_ARGUMENT", "Annotation requires a stable id"))?
        .to_owned();
    let text = obj
        .get("text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 4000)
        .ok_or_else(|| Error::new("INVALID_ARGUMENT", "Annotation text must be 1..=4000 chars"))?
        .to_owned();
    let created_at = obj
        .get("createdAt")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 100)
        .map(str::to_owned)
        .unwrap_or_else(|| now.to_owned());
    let component_id = obj
        .get("componentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let visibility = normalize_visibility(
        obj.get("visibility").and_then(Value::as_str),
        default_visibility,
    )?;
    let status = normalize_status(obj.get("status").and_then(Value::as_str))?;
    let pub_version = source_publication_version.map(str::to_owned).or_else(|| {
        obj.get("sourcePublicationVersion")
            .and_then(Value::as_str)
            .map(str::to_owned)
    });

    obj.insert("id".to_owned(), json!(id));
    obj.insert("text".to_owned(), json!(text));
    obj.insert("createdAt".to_owned(), json!(created_at));
    obj.insert("origin".to_owned(), json!(origin));
    obj.insert("visibility".to_owned(), json!(visibility));
    obj.insert("status".to_owned(), json!(status));
    if let Some(cid) = &component_id {
        obj.insert("componentId".to_owned(), json!(cid));
    } else {
        obj.remove("componentId");
    }
    if let Some(ver) = &pub_version {
        obj.insert("sourcePublicationVersion".to_owned(), json!(ver));
    } else {
        obj.remove("sourcePublicationVersion");
    }
    // Validate annotation shape against existing model rules (anchor, replies, bounds).
    model::validate_annotations(&json!([note.clone()]), None)?;
    let fp = fingerprint(&note)?;
    Ok((
        id,
        note,
        fp,
        component_id,
        pub_version,
        visibility,
        status,
        created_at,
    ))
}

pub fn list(
    path: &Path,
    origin_filter: Option<&str>,
    visibility_filter: Option<&str>,
) -> Result<Vec<Value>> {
    let Some(db) = open_ro(path)? else {
        return Ok(Vec::new());
    };
    let mut stmt = db.prepare(
        "SELECT payload, origin, visibility, status, component_id, source_publication_version, created_at, updated_at
         FROM annotations
         WHERE deleted = 0
         ORDER BY created_at ASC, rowid ASC",
    )?;
    let mut rows = stmt.query([])?;
    let mut notes = Vec::new();
    while let Some(row) = rows.next()? {
        let raw: String = row.get(0)?;
        let origin: String = row.get(1)?;
        let visibility: String = row.get(2)?;
        let status: String = row.get(3)?;
        let component_id: Option<String> = row.get(4)?;
        let pub_version: Option<String> = row.get(5)?;
        let created_at: String = row.get(6)?;
        let updated_at: String = row.get(7)?;
        if origin_filter.is_some_and(|f| f != origin) {
            continue;
        }
        if visibility_filter.is_some_and(|f| f != visibility) {
            continue;
        }
        let mut note: Value = serde_json::from_str(&raw)?;
        if let Some(obj) = note.as_object_mut() {
            obj.insert("origin".to_owned(), json!(origin));
            obj.insert("visibility".to_owned(), json!(visibility));
            obj.insert("status".to_owned(), json!(status));
            obj.insert("createdAt".to_owned(), json!(created_at));
            obj.insert("updatedAt".to_owned(), json!(updated_at));
            if let Some(cid) = component_id {
                obj.insert("componentId".to_owned(), json!(cid));
            }
            if let Some(ver) = pub_version {
                obj.insert("sourcePublicationVersion".to_owned(), json!(ver));
            }
        }
        notes.push(note);
    }
    Ok(notes)
}

pub fn history(path: &Path, annotation_id: Option<&str>) -> Result<Vec<Value>> {
    let Some(db) = open_ro(path)? else {
        return Ok(Vec::new());
    };
    let mut events = Vec::new();
    if let Some(id) = annotation_id {
        let mut stmt = db.prepare(
            "SELECT seq, annotation_id, origin, action, publication_version, at, payload
             FROM annotation_history WHERE annotation_id = ?1 ORDER BY seq ASC",
        )?;
        let mut rows = stmt.query([id])?;
        while let Some(row) = rows.next()? {
            events.push(json!({
                "seq": row.get::<_, i64>(0)?,
                "annotationId": row.get::<_, String>(1)?,
                "origin": row.get::<_, String>(2)?,
                "action": row.get::<_, String>(3)?,
                "publicationVersion": row.get::<_, Option<String>>(4)?,
                "at": row.get::<_, String>(5)?,
                "payload": serde_json::from_str::<Value>(&row.get::<_, String>(6)?)?
            }));
        }
    } else {
        let mut stmt = db.prepare(
            "SELECT seq, annotation_id, origin, action, publication_version, at, payload
             FROM annotation_history ORDER BY seq ASC",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            events.push(json!({
                "seq": row.get::<_, i64>(0)?,
                "annotationId": row.get::<_, String>(1)?,
                "origin": row.get::<_, String>(2)?,
                "action": row.get::<_, String>(3)?,
                "publicationVersion": row.get::<_, Option<String>>(4)?,
                "at": row.get::<_, String>(5)?,
                "payload": serde_json::from_str::<Value>(&row.get::<_, String>(6)?)?
            }));
        }
    }
    Ok(events)
}

pub fn append(
    path: &Path,
    note: Value,
    origin: &str,
    default_visibility: &str,
    source_publication_version: Option<&str>,
    max_notes: Option<usize>,
) -> Result<Value> {
    let now = utcnow();
    let (id, normalized, fp, component_id, pub_version, visibility, status, created_at) =
        normalize_note_object(
            note,
            origin,
            default_visibility,
            source_publication_version,
            &now,
        )?;
    let mut db = open_rw(path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if let Some((existing_fp, existing_origin, existing_deleted, existing_payload)) = tx
        .query_row(
            "SELECT fingerprint, origin, deleted, payload FROM annotations WHERE id = ?1",
            [&id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            },
        )
        .optional()?
    {
        if existing_fp == fp && existing_origin == origin && existing_deleted == 0 {
            tx.commit()?;
            return Ok(serde_json::from_str(&existing_payload)?);
        }
        return Err(Error::new(
            "ANNOTATION_CONFLICT",
            format!("Annotation id '{id}' already exists with different content"),
        )
        .with_status(409));
    }
    if let Some(limit) = max_notes {
        let count: i64 = tx.query_row(
            "SELECT count(*) FROM annotations WHERE deleted = 0",
            [],
            |r| r.get(0),
        )?;
        require(
            (count as usize) < limit,
            format!("Page annotation limit ({limit}) reached"),
            "LIMIT_EXCEEDED",
        )?;
    }
    let payload_str = canonical_json(&normalized)?;
    tx.execute(
        "INSERT INTO annotations (id, origin, component_id, source_publication_version, visibility, status, payload, fingerprint, deleted, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9, ?10)",
        params![
            id,
            origin,
            component_id,
            pub_version,
            visibility,
            status,
            payload_str,
            fp,
            created_at,
            now
        ],
    )?;
    tx.execute(
        "INSERT INTO annotation_history (annotation_id, origin, action, publication_version, at, payload)
         VALUES (?1, ?2, 'create', ?3, ?4, ?5)",
        params![id, origin, pub_version, now, payload_str],
    )?;
    tx.commit()?;
    Ok(normalized)
}

/// Author replaces author-origin annotations on a page while preserving all reader feedback.
pub fn replace_author_notes(
    path: &Path,
    expected_annotations: Option<&[Value]>,
    next_annotations: Vec<Value>,
) -> Result<Vec<Value>> {
    let now = utcnow();
    if next_annotations.is_empty() && !path.is_file() {
        if let Some(expected) = expected_annotations {
            require(
                expected.is_empty(),
                "Annotations changed; reload before updating",
                "REVISION_CONFLICT",
            )
            .map_err(|e| e.with_status(409))?;
        }
        return Ok(Vec::new());
    }

    let mut normalized_next = Vec::with_capacity(next_annotations.len());
    let mut seen = HashSet::new();
    for raw_note in next_annotations {
        // Ignore reader-origin notes if a client echoed the full combined list back.
        if raw_note.get("origin").and_then(Value::as_str) == Some("reader") {
            continue;
        }
        let item = normalize_note_object(raw_note, "author", "private", None, &now)?;
        require(
            seen.insert(item.0.clone()),
            format!("Duplicate annotation id '{}'", item.0),
            "INVALID_ARGUMENT",
        )?;
        normalized_next.push(item);
    }

    let mut db = open_rw(path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if let Some(expected) = expected_annotations {
        let mut current = Vec::new();
        {
            let mut stmt = tx.prepare(
                "SELECT payload FROM annotations WHERE deleted = 0 ORDER BY created_at ASC, rowid ASC",
            )?;
            let mut rows = stmt.query([])?;
            while let Some(row) = rows.next()? {
                current.push(serde_json::from_str::<Value>(&row.get::<_, String>(0)?)?);
            }
        }
        let expected_clean: Vec<Value> = expected.iter().map(strip_transient).collect();
        let matches_all = canonical_json(&Value::Array(current.clone()))?
            == canonical_json(&Value::Array(expected_clean.clone()))?;
        let current_author: Vec<Value> = current
            .into_iter()
            .filter(|n| n.get("origin").and_then(Value::as_str) != Some("reader"))
            .collect();
        let matches_author = canonical_json(&Value::Array(current_author))?
            == canonical_json(&Value::Array(expected_clean))?;
        require(
            matches_all || matches_author,
            "Annotations changed; reload before updating",
            "REVISION_CONFLICT",
        )
        .map_err(|e| e.with_status(409))?;
    }

    let mut existing: HashMap<String, (String, String, i64)> = HashMap::new();
    {
        let mut stmt = tx.prepare("SELECT id, origin, fingerprint, deleted FROM annotations")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            existing.insert(row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?));
        }
    }

    let incoming_ids: HashSet<String> = normalized_next.iter().map(|n| n.0.clone()).collect();
    for (id, note, fp, component_id, pub_version, visibility, status, created_at) in
        &normalized_next
    {
        if let Some((orig, prev_fp, prev_deleted)) = existing.get(id) {
            if orig == "reader" {
                return Err(Error::new(
                    "ANNOTATION_CONFLICT",
                    format!("Annotation id '{id}' belongs to reader feedback"),
                )
                .with_status(409));
            }
            if prev_fp == fp && *prev_deleted == 0 {
                continue;
            }
        }
        let action = if existing.contains_key(id) {
            "update"
        } else {
            "create"
        };
        let payload_str = canonical_json(note)?;
        tx.execute(
            "INSERT INTO annotations (id, origin, component_id, source_publication_version, visibility, status, payload, fingerprint, deleted, created_at, updated_at)
             VALUES (?1, 'author', ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
               component_id = excluded.component_id,
               source_publication_version = excluded.source_publication_version,
               visibility = excluded.visibility,
               status = excluded.status,
               payload = excluded.payload,
               fingerprint = excluded.fingerprint,
               deleted = 0,
               updated_at = excluded.updated_at
             WHERE annotations.origin = 'author'",
            params![
                id,
                component_id,
                pub_version,
                visibility,
                status,
                payload_str,
                fp,
                created_at,
                now
            ],
        )?;
        tx.execute(
            "INSERT INTO annotation_history (annotation_id, origin, action, publication_version, at, payload)
             VALUES (?1, 'author', ?2, ?3, ?4, ?5)",
            params![id, action, pub_version, now, payload_str],
        )?;
    }

    for (id, (orig, _, deleted)) in &existing {
        if orig == "author" && *deleted == 0 && !incoming_ids.contains(id) {
            tx.execute(
                "UPDATE annotations SET deleted = 1, updated_at = ?1 WHERE id = ?2 AND origin = 'author'",
                params![now, id],
            )?;
            tx.execute(
                "INSERT INTO annotation_history (annotation_id, origin, action, publication_version, at, payload)
                 VALUES (?1, 'author', 'delete', NULL, ?2, '{}')",
                params![id, now],
            )?;
        }
    }
    tx.commit()?;
    list(path, None, None)
}

/// Merge public author annotations into a published page's annotations.sqlite3.
/// Preserves all reader annotations and guarantees idempotent publish retries.
pub fn merge_author_for_publish(
    target_path: &Path,
    author_public_notes: &[Value],
    publication_version: &str,
) -> Result<MergeSummary> {
    if author_public_notes.is_empty() && !target_path.is_file() {
        return Ok(MergeSummary::default());
    }
    let now = utcnow();
    let mut normalized = Vec::with_capacity(author_public_notes.len());
    let mut seen = HashSet::new();
    for raw_note in author_public_notes {
        let mut clean = raw_note.clone();
        if let Some(obj) = clean.as_object_mut() {
            obj.insert("visibility".to_owned(), json!("public"));
        }
        let item =
            normalize_note_object(clean, "author", "public", Some(publication_version), &now)?;
        require(
            seen.insert(item.0.clone()),
            format!("Duplicate author annotation id '{}'", item.0),
            "INVALID_ARGUMENT",
        )?;
        normalized.push(item);
    }

    let mut db = open_rw(target_path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut existing: HashMap<String, (String, String, i64)> = HashMap::new();
    {
        let mut stmt = tx.prepare("SELECT id, origin, fingerprint, deleted FROM annotations")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            existing.insert(row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?));
        }
    }

    let mut summary = MergeSummary {
        reader_preserved: existing
            .values()
            .filter(|(o, _, d)| o == "reader" && *d == 0)
            .count(),
        ..Default::default()
    };
    let incoming_ids: HashSet<String> = normalized.iter().map(|n| n.0.clone()).collect();

    for (id, note, fp, component_id, pub_version, visibility, status, created_at) in &normalized {
        if let Some((orig, prev_fp, prev_deleted)) = existing.get(id) {
            if orig == "reader" {
                return Err(Error::new(
                    "ANNOTATION_CONFLICT",
                    format!("Author annotation id '{id}' collides with existing reader feedback"),
                )
                .with_status(409));
            }
            if prev_fp == fp && *prev_deleted == 0 {
                summary.unchanged += 1;
                continue;
            }
        }
        let is_new = !existing.contains_key(id);
        let action = if is_new { "create" } else { "update" };
        let payload_str = canonical_json(note)?;
        tx.execute(
            "INSERT INTO annotations (id, origin, component_id, source_publication_version, visibility, status, payload, fingerprint, deleted, created_at, updated_at)
             VALUES (?1, 'author', ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
               component_id = excluded.component_id,
               source_publication_version = excluded.source_publication_version,
               visibility = excluded.visibility,
               status = excluded.status,
               payload = excluded.payload,
               fingerprint = excluded.fingerprint,
               deleted = 0,
               updated_at = excluded.updated_at
             WHERE annotations.origin = 'author'",
            params![
                id,
                component_id,
                pub_version,
                visibility,
                status,
                payload_str,
                fp,
                created_at,
                now
            ],
        )?;
        tx.execute(
            "INSERT INTO annotation_history (annotation_id, origin, action, publication_version, at, payload)
             VALUES (?1, 'author', ?2, ?3, ?4, ?5)",
            params![id, action, pub_version, now, payload_str],
        )?;
        if is_new {
            summary.inserted += 1;
        } else {
            summary.updated += 1;
        }
    }

    for (id, (orig, _, deleted)) in &existing {
        if orig == "author" && *deleted == 0 && !incoming_ids.contains(id) {
            tx.execute(
                "UPDATE annotations SET deleted = 1, updated_at = ?1 WHERE id = ?2 AND origin = 'author'",
                params![now, id],
            )?;
            tx.execute(
                "INSERT INTO annotation_history (annotation_id, origin, action, publication_version, at, payload)
                 VALUES (?1, 'author', 'delete', ?2, ?3, '{}')",
                params![id, publication_version, now],
            )?;
            summary.deleted += 1;
        }
    }

    tx.execute(
        "INSERT INTO sync_meta(key, value) VALUES ('last_published_version', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [publication_version],
    )?;
    tx.commit()?;
    Ok(summary)
}

/// Pull reader feedback from a published workspace into the author's page annotations.sqlite3.
/// Preserves all author annotations and is idempotent across repeated syncs.
pub fn merge_reader_feedback_to_author(
    author_path: &Path,
    reader_notes: &[Value],
) -> Result<SyncSummary> {
    if reader_notes.is_empty() && !author_path.is_file() {
        return Ok(SyncSummary::default());
    }
    let now = utcnow();
    let mut normalized = Vec::with_capacity(reader_notes.len());
    let mut seen = HashSet::new();
    for raw_note in reader_notes {
        let item = normalize_note_object(raw_note.clone(), "reader", "public", None, &now)?;
        require(
            seen.insert(item.0.clone()),
            format!("Duplicate reader annotation id '{}'", item.0),
            "INVALID_ARGUMENT",
        )?;
        normalized.push(item);
    }

    let mut db = open_rw(author_path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut existing: HashMap<String, (String, String, i64)> = HashMap::new();
    {
        let mut stmt = tx.prepare("SELECT id, origin, fingerprint, deleted FROM annotations")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            existing.insert(row.get(0)?, (row.get(1)?, row.get(2)?, row.get(3)?));
        }
    }

    let mut summary = SyncSummary::default();
    for (id, note, fp, component_id, pub_version, visibility, status, created_at) in &normalized {
        if let Some((orig, prev_fp, prev_deleted)) = existing.get(id) {
            if orig == "author" {
                continue;
            }
            if prev_fp == fp && *prev_deleted == 0 {
                summary.unchanged += 1;
                continue;
            }
        }
        let is_new = !existing.contains_key(id);
        let action = if is_new { "sync_create" } else { "sync_update" };
        let payload_str = canonical_json(note)?;
        tx.execute(
            "INSERT INTO annotations (id, origin, component_id, source_publication_version, visibility, status, payload, fingerprint, deleted, created_at, updated_at)
             VALUES (?1, 'reader', ?2, ?3, ?4, ?5, ?6, ?7, 0, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
               component_id = excluded.component_id,
               source_publication_version = excluded.source_publication_version,
               status = excluded.status,
               payload = excluded.payload,
               fingerprint = excluded.fingerprint,
               deleted = 0,
               updated_at = excluded.updated_at
             WHERE annotations.origin = 'reader'",
            params![
                id,
                component_id,
                pub_version,
                visibility,
                status,
                payload_str,
                fp,
                created_at,
                now
            ],
        )?;
        tx.execute(
            "INSERT INTO annotation_history (annotation_id, origin, action, publication_version, at, payload)
             VALUES (?1, 'reader', ?2, ?3, ?4, ?5)",
            params![id, action, pub_version, now, payload_str],
        )?;
        if is_new {
            summary.inserted += 1;
        } else {
            summary.updated += 1;
        }
    }

    let total_reader: i64 = tx.query_row(
        "SELECT count(*) FROM annotations WHERE origin = 'reader' AND deleted = 0",
        [],
        |r| r.get(0),
    )?;
    summary.total_reader = total_reader as usize;
    tx.execute(
        "INSERT INTO sync_meta(key, value) VALUES ('last_feedback_sync_at', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [&now],
    )?;
    tx.commit()?;
    Ok(summary)
}

/// Manage annotations on a published page while preserving their provenance.
pub fn manage_published_notes(
    path: &Path,
    expected_annotations: &[Value],
    next_annotations: Vec<Value>,
    publication_version: &str,
    components: &Value,
) -> Result<Vec<Value>> {
    let now = utcnow();
    let mut db = open_rw(path)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;

    let mut current_map: HashMap<String, (String, Option<String>, Value)> = HashMap::new();
    let mut current_list = Vec::new();
    {
        let mut stmt = tx.prepare(
            "SELECT id, origin, component_id, payload FROM annotations WHERE deleted = 0 ORDER BY created_at ASC, rowid ASC",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let origin: String = row.get(1)?;
            let component_id: Option<String> = row.get(2)?;
            let note: Value = serde_json::from_str(&row.get::<_, String>(3)?)?;
            current_map.insert(id, (origin, component_id, note.clone()));
            current_list.push(note);
        }
    }
    let expected_clean: Vec<Value> = expected_annotations.iter().map(strip_transient).collect();
    require(
        canonical_json(&Value::Array(current_list))?
            == canonical_json(&Value::Array(expected_clean))?,
        "Annotations changed; reload before updating",
        "REVISION_CONFLICT",
    )
    .map_err(|e| e.with_status(409))?;

    let mut seen = HashSet::new();
    for mut item in next_annotations {
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .ok_or_else(|| Error::new("INVALID_ARGUMENT", "Annotation requires id"))?
            .to_owned();
        require(
            seen.insert(id.clone()),
            "Duplicate annotation id",
            "INVALID_ARGUMENT",
        )?;
        let (origin, previous_component_id, original) = current_map.get(&id).ok_or_else(|| {
            Error::new(
                "INVALID_ARGUMENT",
                "Management update cannot create new annotations",
            )
        })?;
        // Lock immutable provenance fields.
        if let Some(obj) = item.as_object_mut() {
            obj.insert("origin".to_owned(), json!(origin));
            for locked in ["author", "createdAt", "view", "sourcePublicationVersion"] {
                if let Some(val) = original.get(locked) {
                    obj.insert(locked.to_owned(), val.clone());
                } else {
                    obj.remove(locked);
                }
            }
        }
        let (_, normalized, fp, component_id, pub_version, visibility, status, _) =
            normalize_note_object(item, origin, "public", None, &now)?;
        if let Some(target) = &component_id {
            require(
                Some(target) == previous_component_id.as_ref() || components.get(target).is_some(),
                "Unknown componentId on published page",
                "INVALID_ARGUMENT",
            )?;
        }
        let prev_fp = fingerprint(original)?;
        if prev_fp != fp {
            let payload_str = canonical_json(&normalized)?;
            tx.execute(
                "UPDATE annotations SET component_id = ?2, source_publication_version = ?3, visibility = ?4, status = ?5, payload = ?6, fingerprint = ?7, updated_at = ?8 WHERE id = ?1",
                params![id, component_id, pub_version, visibility, status, payload_str, fp, now],
            )?;
            tx.execute(
                "INSERT INTO annotation_history (annotation_id, origin, action, publication_version, at, payload)
                 VALUES (?1, ?2, 'manage_update', ?3, ?4, ?5)",
                params![id, origin, publication_version, now, payload_str],
            )?;
        }
    }

    for (id, (origin, _, _)) in &current_map {
        if !seen.contains(id) {
            tx.execute(
                "UPDATE annotations SET deleted = 1, updated_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
            tx.execute(
                "INSERT INTO annotation_history (annotation_id, origin, action, publication_version, at, payload)
                 VALUES (?1, ?2, 'delete', ?3, ?4, '{}')",
                params![id, origin, publication_version, now],
            )?;
        }
    }

    tx.commit()?;
    list(path, None, None)
}
