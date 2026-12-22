use tauri::ipc::{InvokeBody, Request};

use crate::error::{CommandError, CommandResult};

/// The bytes of a command called as `invoke(cmd, uint8Array)`.
///
/// Desktop delivers them raw. Where the IPC falls back to JSON they arrive as
/// an array of numbers, so accept that too.
pub fn body_bytes(request: &Request<'_>) -> CommandResult<Vec<u8>> {
    match request.body() {
        InvokeBody::Raw(bytes) => Ok(bytes.clone()),
        InvokeBody::Json(serde_json::Value::Array(items)) => items
            .iter()
            .map(|v| {
                v.as_u64()
                    .and_then(|n| u8::try_from(n).ok())
                    .ok_or_else(|| CommandError::Invalid("body is not a byte array".into()))
            })
            .collect(),
        InvokeBody::Json(_) => Err(CommandError::Invalid("expected a binary body".into())),
    }
}

pub fn header<'r>(request: &'r Request<'_>, name: &str) -> CommandResult<&'r str> {
    request
        .headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| CommandError::Invalid(format!("missing `{name}` header")))
}
