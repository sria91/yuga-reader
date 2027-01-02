//! A book of either format: what the library reads of it, whichever it is.

use crate::epub::{BookMetadata, Cover, Epub, EpubError};
use crate::format::{BookFormat, detect_format};
use crate::pdf::read_pdf_metadata;

pub enum Book<'a> {
    Epub(Box<Epub<'a>>),
    /// A PDF's details; its cover is rendered by the app.
    Pdf(Box<BookMetadata>),
}

impl<'a> Book<'a> {
    /// Opens an EPUB or a PDF, told apart by their bytes.
    pub fn open(bytes: &'a [u8]) -> Result<Self, EpubError> {
        Ok(match detect_format(bytes) {
            BookFormat::Epub => Self::Epub(Box::new(Epub::open(bytes)?)),
            BookFormat::Pdf => Self::Pdf(Box::new(read_pdf_metadata(bytes)?)),
        })
    }

    pub fn metadata(&self) -> &BookMetadata {
        match self {
            Self::Epub(epub) => epub.metadata(),
            Self::Pdf(metadata) => metadata,
        }
    }

    pub fn into_metadata(self) -> BookMetadata {
        match self {
            Self::Epub(epub) => epub.into_metadata(),
            Self::Pdf(metadata) => *metadata,
        }
    }

    /// The cover an EPUB declares; never one for a PDF.
    pub fn cover(&mut self) -> Result<Option<Cover>, EpubError> {
        match self {
            Self::Epub(epub) => epub.cover(),
            Self::Pdf(_) => Ok(None),
        }
    }
}

/// Convenience: parse just the metadata, of an EPUB or a PDF.
pub fn read_metadata(bytes: &[u8]) -> Result<BookMetadata, EpubError> {
    Book::open(bytes).map(Book::into_metadata)
}
