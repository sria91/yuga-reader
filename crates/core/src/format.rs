//! Which kind of book a file is, from its first bytes (never from its name).

use serde::Serialize;

/// How far into the file a PDF header may start: readers accept a little junk before it.
const PDF_HEADER_WINDOW: usize = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BookFormat {
    Epub,
    Pdf,
}

/// A PDF if `%PDF-` starts within the first KiB; otherwise taken for an EPUB, which the EPUB
/// reader then checks properly.
pub fn detect_format(bytes: &[u8]) -> BookFormat {
    let head = &bytes[..bytes.len().min(PDF_HEADER_WINDOW)];
    if head.windows(5).any(|w| w == b"%PDF-") {
        BookFormat::Pdf
    } else {
        BookFormat::Epub
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_pdfs_from_epubs() {
        assert_eq!(detect_format(b"%PDF-1.7\n..."), BookFormat::Pdf);
        assert_eq!(detect_format(b"\xef\xbb\xbf\n%PDF-1.4"), BookFormat::Pdf);
        assert_eq!(
            detect_format(b"PK\x03\x04mimetypeapplication/epub+zip"),
            BookFormat::Epub
        );
        assert_eq!(detect_format(b""), BookFormat::Epub);
        let mut late = vec![b' '; PDF_HEADER_WINDOW];
        late.extend_from_slice(b"%PDF-1.7");
        assert_eq!(detect_format(&late), BookFormat::Epub, "too far in");
    }
}
