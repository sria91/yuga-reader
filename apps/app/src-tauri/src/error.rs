use serde::{Serialize, Serializer};

/// Errors returned to the frontend. They reach JS as the rejection message.
#[derive(Debug, thiserror::Error)]
pub enum CommandError {
    #[error("database: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("storage: {0}")]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Epub(#[from] yuga_core::EpubError),
    #[error(transparent)]
    Thumbnail(#[from] yuga_core::ThumbnailError),
    #[error("{0}")]
    Invalid(String),
}

impl Serialize for CommandError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type CommandResult<T> = Result<T, CommandError>;
