//! The native `Database` (packages/db/src/database.ts): one rusqlite
//! connection behind a mutex. The SQL itself lives in the shared TypeScript
//! library code; these commands only execute it.
//!
//! The library lives in the library folder (ADR-0013): the database is in
//! memory, made afresh each time the app opens it (`db_open`) and filled
//! from the folder. An older Yuga kept it in `<app data>/yuga.db`, with
//! covers in `<app data>/library/`: while those are there, `db_open` opens
//! that file instead, for the app to move it into the folder, and
//! `db_drop_legacy` then deletes them.

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{Connection, params_from_iter};
use serde::Deserialize;
use serde_json::{Map, Number, Value};
use tauri::State;

use crate::error::{CommandError, CommandResult};

pub struct Db(Mutex<Connection>);

fn prepared(conn: Connection) -> rusqlite::Result<Connection> {
    conn.pragma_update(None, "foreign_keys", true)?;
    // WAL is a no-op for in-memory databases.
    conn.pragma_update(None, "journal_mode", "wal")?;
    Ok(conn)
}

impl Db {
    pub fn memory() -> rusqlite::Result<Self> {
        Self::from_connection(Connection::open_in_memory()?)
    }

    pub fn from_connection(conn: Connection) -> rusqlite::Result<Self> {
        Ok(Self(Mutex::new(prepared(conn)?)))
    }

    /// Swaps the connection: the old one closes once the lock is released.
    fn replace(&self, conn: Connection) -> rusqlite::Result<()> {
        *self.conn() = prepared(conn)?;
        Ok(())
    }

    fn conn(&self) -> std::sync::MutexGuard<'_, Connection> {
        // A panic while holding the lock cannot leave SQLite inconsistent: keep going.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn select(&self, sql: &str, params: &[Value]) -> CommandResult<Vec<Map<String, Value>>> {
        let conn = self.conn();
        let mut stmt = conn.prepare(sql)?;
        let names: Vec<String> = stmt.column_names().map(str::to_owned).collect();
        let mut rows = stmt.query(params_from_iter(to_sql(params)?))?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let mut obj = Map::with_capacity(names.len());
            for (i, name) in names.iter().enumerate() {
                obj.insert(name.clone(), to_json(row.get_ref(i)?)?);
            }
            out.push(obj);
        }
        Ok(out)
    }

    pub fn execute(&self, sql: &str, params: &[Value]) -> CommandResult<usize> {
        Ok(self
            .conn()
            .execute(sql, params_from_iter(to_sql(params)?))?)
    }

    pub fn batch(&self, statements: &[BatchStatement]) -> CommandResult<()> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        for s in statements {
            if s.params.is_empty() {
                tx.execute_batch(&s.sql)?;
            } else {
                tx.execute(&s.sql, params_from_iter(to_sql(&s.params)?))?;
            }
        }
        // Dropping `tx` without commit rolls back, so any `?` above undoes the batch.
        tx.commit()?;
        Ok(())
    }
}

#[derive(Debug, Deserialize)]
pub struct BatchStatement {
    sql: String,
    #[serde(default)]
    params: Vec<Value>,
}

fn to_sql(params: &[Value]) -> CommandResult<Vec<SqlValue>> {
    params
        .iter()
        .map(|v| match v {
            Value::Null => Ok(SqlValue::Null),
            Value::Bool(b) => Ok(SqlValue::Integer(i64::from(*b))),
            Value::Number(n) => Ok(n
                .as_i64()
                .map(SqlValue::Integer)
                .unwrap_or_else(|| SqlValue::Real(n.as_f64().unwrap_or(f64::NAN)))),
            Value::String(s) => Ok(SqlValue::Text(s.clone())),
            _ => Err(CommandError::Invalid(
                "SQL parameters must be strings, numbers or null".into(),
            )),
        })
        .collect()
}

fn to_json(v: ValueRef<'_>) -> CommandResult<Value> {
    Ok(match v {
        ValueRef::Null => Value::Null,
        ValueRef::Integer(i) => Value::Number(i.into()),
        ValueRef::Real(f) => Number::from_f64(f).map_or(Value::Null, Value::Number),
        ValueRef::Text(t) => Value::String(String::from_utf8_lossy(t).into_owned()),
        ValueRef::Blob(_) => {
            return Err(CommandError::Invalid(
                "blob columns are not supported over IPC".into(),
            ));
        }
    })
}

#[tauri::command]
pub fn db_select(
    db: State<'_, Db>,
    sql: String,
    params: Vec<Value>,
) -> CommandResult<Vec<Map<String, Value>>> {
    db.select(&sql, &params)
}

#[tauri::command]
pub fn db_execute(db: State<'_, Db>, sql: String, params: Vec<Value>) -> CommandResult<usize> {
    db.execute(&sql, &params)
}

#[tauri::command]
pub fn db_batch(db: State<'_, Db>, statements: Vec<BatchStatement>) -> CommandResult<()> {
    db.batch(&statements)
}

/// Where an older Yuga kept the library in the app.
pub struct Legacy {
    pub db: PathBuf,
    /// Its cover thumbnails (`covers/`), read by `storage_read` to move them.
    pub library: PathBuf,
}

impl Legacy {
    fn files(&self) -> [PathBuf; 3] {
        let with = |suffix: &str| {
            let mut name = self.db.clone().into_os_string();
            name.push(suffix);
            PathBuf::from(name)
        };
        [self.db.clone(), with("-wal"), with("-shm")]
    }
}

#[derive(Debug, serde::Serialize, PartialEq, Eq)]
pub struct Opened {
    /// The old database from app data, to move into the library folder.
    legacy: bool,
}

impl Db {
    /// A fresh, empty database in memory; or the old one, while it is there.
    pub fn open_library(&self, legacy: &Legacy) -> CommandResult<Opened> {
        let old = legacy.db.is_file();
        self.replace(if old {
            Connection::open(&legacy.db)?
        } else {
            Connection::open_in_memory()?
        })?;
        Ok(Opened { legacy: old })
    }

    /// Deletes the old database and covers, once moved; the database is then empty, in memory.
    pub fn drop_legacy(&self, legacy: &Legacy) -> CommandResult<()> {
        self.replace(Connection::open_in_memory()?)?;
        for file in legacy.files() {
            match fs::remove_file(&file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
        match fs::remove_dir_all(&legacy.library) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }
}

/// Opens the library's database for this page load: see the module comment.
#[tauri::command]
pub fn db_open(db: State<'_, Db>, legacy: State<'_, Legacy>) -> CommandResult<Opened> {
    db.open_library(&legacy)
}

#[tauri::command]
pub fn db_drop_legacy(db: State<'_, Db>, legacy: State<'_, Legacy>) -> CommandResult<()> {
    db.drop_legacy(&legacy)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn opens_the_old_database_until_it_is_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = Legacy {
            db: dir.path().join("yuga.db"),
            library: dir.path().join("library"),
        };
        let db = Db::memory().unwrap();
        assert_eq!(db.open_library(&legacy).unwrap(), Opened { legacy: false });
        db.execute("CREATE TABLE t (x)", &[]).unwrap();
        // Opened again: empty again.
        db.open_library(&legacy).unwrap();
        assert!(db.execute("INSERT INTO t VALUES (1)", &[]).is_err());

        {
            let old = Connection::open(&legacy.db).unwrap();
            old.execute_batch("CREATE TABLE t (x); INSERT INTO t VALUES (7);")
                .unwrap();
        }
        fs::create_dir_all(legacy.library.join("covers")).unwrap();
        fs::write(legacy.library.join("covers/b.jpg"), b"jpg").unwrap();
        assert_eq!(db.open_library(&legacy).unwrap(), Opened { legacy: true });
        assert_eq!(db.select("SELECT x FROM t", &[]).unwrap().len(), 1);

        db.drop_legacy(&legacy).unwrap();
        assert!(!legacy.db.exists());
        assert!(!legacy.library.exists());
        assert!(fs::read_dir(dir.path()).unwrap().next().is_none());
        assert_eq!(db.open_library(&legacy).unwrap(), Opened { legacy: false });
        // Dropping again is fine.
        db.drop_legacy(&legacy).unwrap();
    }

    fn db() -> Db {
        Db::memory().unwrap()
    }

    fn stmt(sql: &str, params: Vec<Value>) -> BatchStatement {
        BatchStatement {
            sql: sql.into(),
            params,
        }
    }

    #[test]
    fn round_trips_values() {
        let db = db();
        db.execute("CREATE TABLE t (s TEXT, i INTEGER, r REAL, n TEXT)", &[])
            .unwrap();
        let n = db
            .execute(
                "INSERT INTO t VALUES (?, ?, ?, ?)",
                &[json!("héllo"), json!(42), json!(1.5), Value::Null],
            )
            .unwrap();
        assert_eq!(n, 1);
        let rows = db.select("SELECT * FROM t", &[]).unwrap();
        assert_eq!(
            Value::Object(rows[0].clone()),
            json!({"s": "héllo", "i": 42, "r": 1.5, "n": null})
        );
    }

    #[test]
    fn failed_batch_rolls_back() {
        let db = db();
        db.execute("CREATE TABLE t (x INTEGER PRIMARY KEY)", &[])
            .unwrap();
        let err = db.batch(&[
            stmt("INSERT INTO t VALUES (?)", vec![json!(1)]),
            stmt("INSERT INTO t VALUES (?)", vec![json!(1)]),
        ]);
        assert!(err.is_err());
        assert!(db.select("SELECT * FROM t", &[]).unwrap().is_empty());
    }

    #[test]
    fn runs_parameterless_scripts_and_fts5() {
        let db = db();
        db.batch(&[stmt(
            "CREATE VIRTUAL TABLE f USING fts5 (a, tokenize = 'unicode61 remove_diacritics 2');
             INSERT INTO f VALUES ('Café');",
            vec![],
        )])
        .unwrap();
        let rows = db
            .select("SELECT a FROM f WHERE f MATCH ?", &[json!("cafe")])
            .unwrap();
        assert_eq!(rows.len(), 1);
    }

    #[test]
    fn enforces_foreign_keys() {
        let db = db();
        db.batch(&[stmt(
            "CREATE TABLE p (id TEXT PRIMARY KEY); CREATE TABLE c (p TEXT REFERENCES p (id));",
            vec![],
        )])
        .unwrap();
        assert!(
            db.execute("INSERT INTO c VALUES (?)", &[json!("missing")])
                .is_err()
        );
    }

    #[test]
    fn rejects_object_params() {
        let db = db();
        assert!(matches!(
            db.select("SELECT ?", &[json!({"a": 1})]),
            Err(CommandError::Invalid(_))
        ));
    }
}
