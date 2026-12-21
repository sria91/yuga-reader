//! The native `Database` (packages/db/src/database.ts): one rusqlite
//! connection behind a mutex. The SQL itself lives in the shared TypeScript
//! library code; these commands only execute it.

use std::path::Path;
use std::sync::Mutex;

use rusqlite::types::{Value as SqlValue, ValueRef};
use rusqlite::{Connection, params_from_iter};
use serde::Deserialize;
use serde_json::{Map, Number, Value};
use tauri::State;

use crate::error::{CommandError, CommandResult};

pub struct Db(Mutex<Connection>);

impl Db {
    pub fn open(path: &Path) -> rusqlite::Result<Self> {
        Self::from_connection(Connection::open(path)?)
    }

    pub fn from_connection(conn: Connection) -> rusqlite::Result<Self> {
        conn.pragma_update(None, "foreign_keys", true)?;
        // WAL is a no-op for in-memory databases, which is fine for tests.
        conn.pragma_update(None, "journal_mode", "wal")?;
        Ok(Self(Mutex::new(conn)))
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn db() -> Db {
        Db::from_connection(Connection::open_in_memory().unwrap()).unwrap()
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
