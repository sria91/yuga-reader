use std::io::{Cursor, Read};

/// The EPUB OCF spec requires a `mimetype` entry with exactly this content.
const EPUB_MIMETYPE: &str = "application/epub+zip";
/// Guard against zip bombs: the mimetype entry is 20 bytes; anything large is hostile.
const MAX_MIMETYPE_LEN: u64 = 64;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ContainerError {
    #[error("not a ZIP archive")]
    NotZip,
    #[error("unexpected mimetype `{0}`")]
    WrongMimetype(String),
    #[error("missing META-INF/container.xml")]
    MissingContainerXml,
}

const CONTAINER_XML: &str = "META-INF/container.xml";
/// How many candidate end records [`open_archive`] tries, from the end back.
const MAX_END_RECORDS: usize = 16;

/// Opens `bytes` as a ZIP. Some book files have bytes after the archive's end
/// record (a copy or sync that appended to the file): ZIP readers look for
/// that record only near the end, so when what they find holds no
/// `META-INF/container.xml`, the archive is cut back to the last end record
/// whose central directory ends right where the record starts, and that does.
pub fn open_archive(bytes: &[u8]) -> Result<zip::ZipArchive<Cursor<&[u8]>>, ContainerError> {
    let is_book = |a: &zip::ZipArchive<Cursor<&[u8]>>| a.index_for_name(CONTAINER_XML).is_some();
    let direct = zip::ZipArchive::new(Cursor::new(bytes));
    if let Ok(archive) = &direct
        && is_book(archive)
    {
        return direct.map_err(|_| ContainerError::NotZip);
    }
    let mut end = bytes.len();
    for _ in 0..MAX_END_RECORDS {
        let Some(at) = bytes[..end].windows(4).rposition(|w| w == b"PK\x05\x06") else {
            break;
        };
        end = at;
        let Some(record) = bytes.get(at..at + 22) else {
            continue;
        };
        let le32 = |i: usize| u32::from_le_bytes(record[i..i + 4].try_into().unwrap()) as usize;
        let (dir_size, dir_offset) = (le32(12), le32(16));
        let comment = u16::from_le_bytes([record[20], record[21]]) as usize;
        if dir_offset.checked_add(dir_size) != Some(at) || at + 22 + comment > bytes.len() {
            continue;
        }
        if let Ok(archive) = zip::ZipArchive::new(Cursor::new(&bytes[..at + 22 + comment]))
            && is_book(&archive)
        {
            return Ok(archive);
        }
    }
    direct.map_err(|_| ContainerError::NotZip)
}

/// Checks that `bytes` is an EPUB OCF container: a ZIP with
/// `META-INF/container.xml` and, if it has one (the spec requires it, but
/// books without one are common and other readers open them), the
/// `application/epub+zip` mimetype entry.
pub fn verify_epub_container(bytes: &[u8]) -> Result<(), ContainerError> {
    let mut archive = open_archive(bytes)?;

    if let Ok(entry) = archive.by_name("mimetype") {
        let mut mimetype = String::new();
        entry
            .take(MAX_MIMETYPE_LEN)
            .read_to_string(&mut mimetype)
            .map_err(|_| ContainerError::WrongMimetype(String::from("<unreadable>")))?;
        if mimetype.trim() != EPUB_MIMETYPE {
            return Err(ContainerError::WrongMimetype(mimetype));
        }
    }

    archive
        .by_name(CONTAINER_XML)
        .map(|_| ())
        .map_err(|_| ContainerError::MissingContainerXml)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::build_zip;

    #[test]
    fn accepts_minimal_epub() {
        let epub = build_zip(&[
            ("mimetype", EPUB_MIMETYPE.as_bytes()),
            ("META-INF/container.xml", b"<container/>"),
        ]);
        assert_eq!(verify_epub_container(&epub), Ok(()));
    }

    #[test]
    fn rejects_non_zip() {
        assert_eq!(
            verify_epub_container(b"%PDF-1.7"),
            Err(ContainerError::NotZip)
        );
    }

    #[test]
    fn rejects_wrong_mimetype() {
        let zip = build_zip(&[("mimetype", b"application/zip")]);
        assert!(matches!(
            verify_epub_container(&zip),
            Err(ContainerError::WrongMimetype(_))
        ));
    }

    #[test]
    fn accepts_a_book_without_a_mimetype_entry() {
        let epub = build_zip(&[("META-INF/container.xml", b"<container/>")]);
        assert_eq!(verify_epub_container(&epub), Ok(()));
    }

    #[test]
    fn opens_an_archive_with_bytes_after_its_end() {
        let mut epub = build_zip(&[
            ("mimetype", EPUB_MIMETYPE.as_bytes()),
            ("META-INF/container.xml", b"<container/>"),
        ]);
        // More than ZIP readers search back for the end record.
        epub.extend(std::iter::repeat_n(0x42, 200_000));
        assert!(zip::ZipArchive::new(Cursor::new(&epub[..])).is_err());
        assert_eq!(verify_epub_container(&epub), Ok(()));
        // An end record in the junk that doesn't fit is passed over.
        epub.extend(b"PK\x05\x06");
        epub.extend([0, 0, 0, 0, 1, 0, 1, 0, 9, 0, 0, 0, 5, 0, 0, 0, 0, 0]);
        assert_eq!(verify_epub_container(&epub), Ok(()));
    }

    #[test]
    fn rejects_missing_container_xml() {
        let zip = build_zip(&[("mimetype", EPUB_MIMETYPE.as_bytes())]);
        assert_eq!(
            verify_epub_container(&zip),
            Err(ContainerError::MissingContainerXml)
        );
    }
}
