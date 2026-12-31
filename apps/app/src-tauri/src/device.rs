//! This device's sync id, kept in `<app data>/device.json`: with folder
//! access, the only thing the app keeps of its own (ADR-0013). The library
//! itself lives in the library folder, where the id names this device's
//! folder in `.yuga-sync`. The webview makes the id; this only keeps it.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::error::{CommandError, CommandResult};

pub struct Device {
    path: PathBuf,
}

#[derive(Serialize, Deserialize)]
struct DeviceFile {
    id: String,
}

/// An id as `newNode` makes them, and as sync file names allow: base 36.
fn valid(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
}

impl Device {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }

    /// None before one is kept, or if the file is unreadable.
    pub fn get(&self) -> Option<String> {
        let text = fs::read_to_string(&self.path).ok()?;
        let file: DeviceFile = serde_json::from_str(&text).ok()?;
        valid(&file.id).then_some(file.id)
    }

    pub fn set(&self, id: &str) -> CommandResult<()> {
        if !valid(id) {
            return Err(CommandError::Invalid(format!("invalid device id `{id}`")));
        }
        let dir = self.path.parent().unwrap_or(Path::new("."));
        fs::create_dir_all(dir)?;
        let tmp = self.path.with_extension("partial");
        fs::write(
            &tmp,
            serde_json::to_vec(&DeviceFile { id: id.into() }).expect("serializes"),
        )?;
        crate::durable::persist(&tmp, &self.path)?;
        Ok(())
    }
}

#[tauri::command]
pub fn device_get(device: State<'_, Device>) -> Option<String> {
    device.get()
}

#[tauri::command]
pub fn device_set(device: State<'_, Device>, id: String) -> CommandResult<()> {
    device.set(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_id() {
        let dir = tempfile::tempdir().unwrap();
        let device = Device::new(dir.path().join("device.json"));
        assert_eq!(device.get(), None);
        device.set("k3x9a0b1c2d3e4f5").unwrap();
        assert_eq!(device.get().as_deref(), Some("k3x9a0b1c2d3e4f5"));
        let again = Device::new(dir.path().join("device.json"));
        assert_eq!(again.get().as_deref(), Some("k3x9a0b1c2d3e4f5"));
    }

    #[test]
    fn refuses_ids_that_could_not_name_a_folder() {
        let dir = tempfile::tempdir().unwrap();
        let device = Device::new(dir.path().join("device.json"));
        for bad in ["", "../x", "A1", "a/b", "a.b", &"a".repeat(65)] {
            assert!(device.set(bad).is_err(), "kept {bad}");
        }
        fs::write(dir.path().join("device.json"), r#"{"id":"../evil"}"#).unwrap();
        assert_eq!(device.get(), None);
    }
}
