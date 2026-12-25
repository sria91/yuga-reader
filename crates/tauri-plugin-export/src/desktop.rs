//! Desktop: a Save dialog (tauri-plugin-dialog's Rust API; the app registers
//! the plugin), then the file is written where it says.

use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::DialogExt;

use crate::{Error, Result};

pub struct Exporter<R: Runtime>(AppHandle<R>);

impl<R: Runtime> Clone for Exporter<R> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<R: Runtime> Exporter<R> {
    pub fn new(app: AppHandle<R>) -> Self {
        Self(app)
    }

    pub fn save(&self, name: &str, _mime: &str, bytes: &[u8]) -> Result<bool> {
        let mut dialog = self.0.dialog().file().set_file_name(name);
        if let Some((_, ext)) = name.rsplit_once('.') {
            dialog = dialog.add_filter(ext.to_uppercase(), &[ext]);
        }
        let Some(chosen) = dialog.blocking_save_file() else {
            return Ok(false);
        };
        let path = chosen
            .into_path()
            .map_err(|e| Error::Platform(e.to_string()))?;
        write(&path, bytes)?;
        Ok(true)
    }
}

/// Written beside the target, then moved over it: a failure leaves any old file whole.
fn write(path: &std::path::Path, bytes: &[u8]) -> Result<()> {
    let name = path
        .file_name()
        .ok_or_else(|| Error::Name(path.display().to_string()))?;
    let mut partial = name.to_os_string();
    partial.push(".partial");
    let partial = path.with_file_name(partial);
    std::fs::write(&partial, bytes)?;
    if let Err(e) = std::fs::rename(&partial, path) {
        let _ = std::fs::remove_file(&partial);
        return Err(e.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_the_file_whole_over_an_old_one() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Emma.md");
        std::fs::write(&path, "old").unwrap();
        write(&path, b"# Emma\n").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"# Emma\n");
        let names: Vec<_> = std::fs::read_dir(dir.path()).unwrap().collect();
        assert_eq!(names.len(), 1, "no partial file is left");
    }
}
