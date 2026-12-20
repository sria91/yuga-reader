use std::io::{Cursor, Read};

/// The EPUB OCF spec requires a `mimetype` entry with exactly this content.
const EPUB_MIMETYPE: &str = "application/epub+zip";
/// Guard against zip bombs: the mimetype entry is 20 bytes; anything large is hostile.
const MAX_MIMETYPE_LEN: u64 = 64;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ContainerError {
    #[error("not a ZIP archive")]
    NotZip,
    #[error("missing `mimetype` entry")]
    MissingMimetype,
    #[error("unexpected mimetype `{0}`")]
    WrongMimetype(String),
    #[error("missing META-INF/container.xml")]
    MissingContainerXml,
}

/// Checks that `bytes` is an EPUB OCF container: a ZIP with the
/// `application/epub+zip` mimetype entry and `META-INF/container.xml`.
pub fn verify_epub_container(bytes: &[u8]) -> Result<(), ContainerError> {
    let mut archive =
        zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| ContainerError::NotZip)?;

    let mimetype = {
        let entry = archive
            .by_name("mimetype")
            .map_err(|_| ContainerError::MissingMimetype)?;
        let mut s = String::new();
        entry
            .take(MAX_MIMETYPE_LEN)
            .read_to_string(&mut s)
            .map_err(|_| ContainerError::WrongMimetype(String::from("<unreadable>")))?;
        s
    };
    if mimetype.trim() != EPUB_MIMETYPE {
        return Err(ContainerError::WrongMimetype(mimetype));
    }

    archive
        .by_name("META-INF/container.xml")
        .map(|_| ())
        .map_err(|_| ContainerError::MissingContainerXml)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn build_zip(entries: &[(&str, &str)]) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut w = zip::ZipWriter::new(&mut buf);
            let opts =
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
            for (name, body) in entries {
                w.start_file(*name, opts).unwrap();
                w.write_all(body.as_bytes()).unwrap();
            }
            w.finish().unwrap();
        }
        buf.into_inner()
    }

    #[test]
    fn accepts_minimal_epub() {
        let epub = build_zip(&[
            ("mimetype", EPUB_MIMETYPE),
            ("META-INF/container.xml", "<container/>"),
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
        let zip = build_zip(&[("mimetype", "application/zip")]);
        assert!(matches!(
            verify_epub_container(&zip),
            Err(ContainerError::WrongMimetype(_))
        ));
    }

    #[test]
    fn rejects_missing_container_xml() {
        let zip = build_zip(&[("mimetype", EPUB_MIMETYPE)]);
        assert_eq!(
            verify_epub_container(&zip),
            Err(ContainerError::MissingContainerXml)
        );
    }
}
