//! EPUB package parsing: `META-INF/container.xml` -> OPF -> metadata, cover.
//!
//! Book files are untrusted (docs/DEVELOPMENT_PLAN.md §6.7):
//! - every entry is read with a size cap, checked against the actual bytes
//!   read, not only the size the ZIP header claims;
//! - manifest paths are percent-decoded and normalised, and a path that
//!   leaves the archive root is rejected;
//! - XML with a DTD that declares anything is rejected, so entity-expansion
//!   attacks cannot run; a bare `<!DOCTYPE …>`, common in real books, is
//!   dropped before parsing.

use std::collections::HashMap;
use std::io::{Cursor, Read};

use roxmltree::{Document, Node, ParsingOptions};
use serde::Serialize;

use crate::container::{ContainerError, open_archive, verify_epub_container};
use crate::format::BookFormat;

const NS_CONTAINER: &str = "urn:oasis:names:tc:opendocument:xmlns:container";
const NS_OPF: &str = "http://www.idpf.org/2007/opf";
const NS_DC: &str = "http://purl.org/dc/elements/1.1/";

/// Cap for `container.xml` and the OPF. Real OPFs are rarely over 1 MiB.
const MAX_XML_BYTES: u64 = 8 * 1024 * 1024;
/// Cap for cover images.
const MAX_COVER_BYTES: u64 = 32 * 1024 * 1024;
/// Cap on XML nodes, so a flat but huge document cannot exhaust memory.
const MAX_XML_NODES: u32 = 200_000;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum EpubError {
    #[error(transparent)]
    Container(#[from] ContainerError),
    #[error("missing entry `{0}`")]
    MissingEntry(String),
    #[error("entry `{0}` exceeds the size limit")]
    EntryTooLarge(String),
    #[error("entry `{name}` is not valid XML: {reason}")]
    InvalidXml { name: String, reason: String },
    #[error("container.xml names no OPF rootfile")]
    NoRootfile,
    #[error("OPF has no <package> metadata")]
    InvalidPackage,
    #[error("path `{0}` points outside the book")]
    PathEscapesRoot(String),
    /// A PDF that can't be read; the message is the parser's.
    #[error("not a readable PDF: {0}")]
    Pdf(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Layout {
    Reflowable,
    Fixed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Contributor {
    pub name: String,
    /// "Austen, Jane": from `opf:file-as` (EPUB 2) or a `file-as` refinement (EPUB 3).
    pub sort_name: Option<String>,
    /// MARC relator code, e.g. `aut`, `edt`, `trl`.
    pub role: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Series {
    pub name: String,
    pub index: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverRef {
    /// Path of the image inside the archive.
    pub path: String,
    pub media_type: String,
}

/// What the library needs from a book's package document.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookMetadata {
    pub format: BookFormat,
    /// `version` attribute of `<package>`, e.g. "2.0" or "3.0"; `None` for a PDF.
    pub epub_version: Option<String>,
    pub identifier: Option<String>,
    pub title: Option<String>,
    /// `dc:creator` entries, in document order.
    pub authors: Vec<Contributor>,
    pub language: Option<String>,
    pub publisher: Option<String>,
    /// `dc:date` as written in the book (usually ISO 8601, sometimes just a year).
    pub published_at: Option<String>,
    pub description: Option<String>,
    pub series: Option<Series>,
    pub layout: Layout,
    pub cover: Option<CoverRef>,
    /// Number of `<itemref>` entries in the spine; a PDF's page count.
    pub spine_len: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cover {
    pub media_type: String,
    pub bytes: Vec<u8>,
}

/// An opened EPUB. Parse once with [`Epub::open`], then read what you need.
pub struct Epub<'a> {
    archive: zip::ZipArchive<Cursor<&'a [u8]>>,
    metadata: BookMetadata,
}

impl<'a> Epub<'a> {
    pub fn open(bytes: &'a [u8]) -> Result<Self, EpubError> {
        verify_epub_container(bytes)?;
        let mut archive = open_archive(bytes)?;

        let container_name = "META-INF/container.xml";
        let container_xml = read_entry(&mut archive, container_name, MAX_XML_BYTES)?;
        let opf_path = rootfile_path(&xml_text(container_name, &container_xml)?)?;

        let opf_bytes = read_entry(&mut archive, &opf_path, MAX_XML_BYTES)?;
        let metadata = parse_opf(&opf_path, &xml_text(&opf_path, &opf_bytes)?)?;

        Ok(Self { archive, metadata })
    }

    pub fn metadata(&self) -> &BookMetadata {
        &self.metadata
    }

    pub fn into_metadata(self) -> BookMetadata {
        self.metadata
    }

    /// Reads the cover image, if the book declares one that exists.
    pub fn cover(&mut self) -> Result<Option<Cover>, EpubError> {
        let Some(cover) = self.metadata.cover.clone() else {
            return Ok(None);
        };
        match read_entry(&mut self.archive, &cover.path, MAX_COVER_BYTES) {
            Ok(bytes) => Ok(Some(Cover {
                media_type: cover.media_type,
                bytes,
            })),
            // A manifest entry that points at nothing is common in the wild: no cover.
            Err(EpubError::MissingEntry(_)) => Ok(None),
            Err(e) => Err(e),
        }
    }
}

fn read_entry(
    archive: &mut zip::ZipArchive<Cursor<&[u8]>>,
    name: &str,
    limit: u64,
) -> Result<Vec<u8>, EpubError> {
    let entry = archive
        .by_name(name)
        .map_err(|_| EpubError::MissingEntry(name.to_owned()))?;
    if entry.size() > limit {
        return Err(EpubError::EntryTooLarge(name.to_owned()));
    }
    // The header size can lie; cap what we actually inflate.
    let mut buf = Vec::new();
    entry
        .take(limit + 1)
        .read_to_end(&mut buf)
        .map_err(|_| EpubError::MissingEntry(name.to_owned()))?;
    if buf.len() as u64 > limit {
        return Err(EpubError::EntryTooLarge(name.to_owned()));
    }
    Ok(buf)
}

fn xml_text(name: &str, bytes: &[u8]) -> Result<String, EpubError> {
    let text = std::str::from_utf8(bytes).map_err(|_| EpubError::InvalidXml {
        name: name.to_owned(),
        reason: "not UTF-8".to_owned(),
    })?;
    Ok(without_bare_doctype(
        text.strip_prefix('\u{feff}').unwrap_or(text),
    ))
}

/// `text` without its `<!DOCTYPE …>`, if that declares nothing (no internal
/// subset: `<!DOCTYPE package PUBLIC "…" "…">`). External DTDs are never
/// fetched, so dropping it changes nothing. One with an internal subset
/// (`[…]`, where entities are declared) is kept, for the parser to refuse.
fn without_bare_doctype(text: &str) -> String {
    let Some(start) = text.find("<!DOCTYPE") else {
        return text.to_owned();
    };
    let mut quote = None;
    for (i, c) in text[start..].char_indices() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => quote = Some(c),
            (None, '[') => break,
            (None, '>') => {
                let end = start + i + 1;
                return format!("{}{}", &text[..start], &text[end..]);
            }
            _ => {}
        }
    }
    text.to_owned()
}

fn parse_xml<'i>(name: &str, text: &'i str) -> Result<Document<'i>, EpubError> {
    let opts = ParsingOptions {
        allow_dtd: false,
        nodes_limit: MAX_XML_NODES,
        ..ParsingOptions::default()
    };
    Document::parse_with_options(text, opts).map_err(|e| EpubError::InvalidXml {
        name: name.to_owned(),
        reason: e.to_string(),
    })
}

fn rootfile_path(container_xml: &str) -> Result<String, EpubError> {
    let doc = parse_xml("META-INF/container.xml", container_xml)?;
    let rootfiles: Vec<Node> = doc
        .descendants()
        .filter(|n| n.has_tag_name((NS_CONTAINER, "rootfile")))
        .collect();
    // Prefer the OPF rendition when several are listed.
    let chosen = rootfiles
        .iter()
        .find(|n| n.attribute("media-type") == Some("application/oebps-package+xml"))
        .or(rootfiles.first())
        .and_then(|n| n.attribute("full-path"))
        .ok_or(EpubError::NoRootfile)?;
    resolve_path("", chosen)
}

fn parse_opf(opf_path: &str, opf: &str) -> Result<BookMetadata, EpubError> {
    let doc = parse_xml(opf_path, opf)?;
    let package = doc.root_element();
    if !package.has_tag_name((NS_OPF, "package")) {
        return Err(EpubError::InvalidPackage);
    }
    let metadata = child(package, NS_OPF, "metadata").ok_or(EpubError::InvalidPackage)?;
    let base_dir = opf_path.rsplit_once('/').map_or("", |(dir, _)| dir);

    // EPUB 3 refinements: <meta refines="#id" property="file-as">…</meta>
    let mut refinements: HashMap<&str, Vec<(&str, String)>> = HashMap::new();
    // Plain metas: EPUB 3 <meta property="…">…</meta> and EPUB 2 <meta name="…" content="…"/>.
    let mut metas: Vec<(&str, String)> = Vec::new();
    for meta in children(metadata, NS_OPF, "meta") {
        if let (Some(target), Some(prop)) = (meta.attribute("refines"), meta.attribute("property"))
        {
            refinements
                .entry(target.trim_start_matches('#'))
                .or_default()
                .push((prop, text_of(meta)));
        } else if let Some(prop) = meta.attribute("property") {
            metas.push((prop, text_of(meta)));
        } else if let (Some(name), Some(content)) =
            (meta.attribute("name"), meta.attribute("content"))
        {
            metas.push((name, content.trim().to_owned()));
        }
    }
    let refined = |node: Node, prop: &str| -> Option<String> {
        let id = node.attribute("id")?;
        refinements
            .get(id)?
            .iter()
            .find(|(p, _)| *p == prop)
            .map(|(_, v)| v.clone())
            .filter(|v| !v.is_empty())
    };
    let meta = |name: &str| -> Option<&str> {
        metas
            .iter()
            .find(|(n, _)| *n == name)
            .map(|(_, v)| v.as_str())
            .filter(|v| !v.is_empty())
    };

    let unique_id = package.attribute("unique-identifier");
    let identifiers: Vec<Node> = children(metadata, NS_DC, "identifier").collect();
    let identifier = identifiers
        .iter()
        .find(|n| unique_id.is_some() && n.attribute("id") == unique_id)
        .or(identifiers.first())
        .map(|n| text_of(*n))
        .filter(|s| !s.is_empty());

    let titles: Vec<Node> = children(metadata, NS_DC, "title").collect();
    let title = titles
        .iter()
        .find(|n| refined(**n, "title-type").as_deref() == Some("main"))
        .or(titles.first())
        .map(|n| text_of(*n))
        .filter(|s| !s.is_empty());

    let authors = children(metadata, NS_DC, "creator")
        .filter_map(|n| {
            let name = text_of(n);
            (!name.is_empty()).then(|| Contributor {
                sort_name: n
                    .attribute((NS_OPF, "file-as"))
                    .map(collapse_ws)
                    .filter(|s| !s.is_empty())
                    .or_else(|| refined(n, "file-as")),
                role: n
                    .attribute((NS_OPF, "role"))
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .or_else(|| refined(n, "role")),
                name,
            })
        })
        .collect();

    let first_dc = |name: &str| {
        children(metadata, NS_DC, name)
            .map(text_of)
            .find(|s| !s.is_empty())
    };

    let series = children(metadata, NS_OPF, "meta")
        .find(|n| {
            n.attribute("property") == Some("belongs-to-collection")
                && n.attribute("refines").is_none()
                && refined(*n, "collection-type").is_none_or(|t| t == "series")
        })
        .and_then(|n| {
            let name = text_of(n);
            (!name.is_empty()).then(|| Series {
                index: refined(n, "group-position").and_then(|s| s.parse().ok()),
                name,
            })
        })
        .or_else(|| {
            meta("calibre:series").map(|name| Series {
                name: name.to_owned(),
                index: meta("calibre:series_index").and_then(|s| s.parse().ok()),
            })
        });

    let layout = match meta("rendition:layout") {
        Some("pre-paginated") => Layout::Fixed,
        _ => Layout::Reflowable,
    };

    let manifest: Vec<Node> = child(package, NS_OPF, "manifest")
        .map(|m| children(m, NS_OPF, "item").collect())
        .unwrap_or_default();
    let cover = find_cover(&manifest, meta("cover"))
        .map(|item| -> Result<CoverRef, EpubError> {
            Ok(CoverRef {
                path: resolve_path(base_dir, item.attribute("href").unwrap_or_default())?,
                media_type: item.attribute("media-type").unwrap_or_default().to_owned(),
            })
        })
        .transpose()?;

    let spine_len =
        child(package, NS_OPF, "spine").map_or(0, |s| children(s, NS_OPF, "itemref").count());

    Ok(BookMetadata {
        format: BookFormat::Epub,
        epub_version: Some(package.attribute("version").unwrap_or_default().to_owned()),
        identifier,
        title,
        authors,
        language: first_dc("language"),
        publisher: first_dc("publisher"),
        published_at: first_dc("date"),
        description: first_dc("description"),
        series,
        layout,
        cover,
        spine_len,
    })
}

/// EPUB 3 `properties="cover-image"`, then EPUB 2 `<meta name="cover">`, then a
/// manifest image whose id or href says "cover".
fn find_cover<'a, 'i>(manifest: &[Node<'a, 'i>], cover_meta: Option<&str>) -> Option<Node<'a, 'i>> {
    let is_image = |n: &Node| {
        n.attribute("media-type")
            .is_some_and(|t| t.starts_with("image/"))
            && n.attribute("href").is_some()
    };
    manifest
        .iter()
        .find(|n| {
            n.attribute("properties")
                .is_some_and(|p| p.split_ascii_whitespace().any(|p| p == "cover-image"))
        })
        .or_else(|| {
            let id = cover_meta?;
            manifest.iter().find(|n| n.attribute("id") == Some(id))
        })
        .filter(|n| is_image(n))
        .or_else(|| {
            manifest.iter().find(|n| {
                is_image(n)
                    && (n
                        .attribute("id")
                        .is_some_and(|i| i.to_ascii_lowercase().contains("cover"))
                        || n.attribute("href")
                            .is_some_and(|h| h.to_ascii_lowercase().contains("cover")))
            })
        })
        .copied()
}

fn child<'a, 'i>(node: Node<'a, 'i>, ns: &str, name: &str) -> Option<Node<'a, 'i>> {
    node.children().find(|n| n.has_tag_name((ns, name)))
}

fn children<'a, 'i: 'a>(
    node: Node<'a, 'i>,
    ns: &'a str,
    name: &'a str,
) -> impl Iterator<Item = Node<'a, 'i>> + 'a {
    node.children().filter(move |n| n.has_tag_name((ns, name)))
}

fn text_of(node: Node) -> String {
    let raw: String = node
        .descendants()
        .filter(Node::is_text)
        .filter_map(|n| n.text())
        .collect();
    collapse_ws(&raw)
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Resolves a manifest `href` against the OPF's directory into an archive path.
fn resolve_path(base_dir: &str, href: &str) -> Result<String, EpubError> {
    let href = href.split(['#', '?']).next().unwrap_or_default();
    let decoded =
        percent_decode(href).ok_or_else(|| EpubError::PathEscapesRoot(href.to_owned()))?;
    // Reject absolute URLs (`http:`, `file:`) and absolute paths.
    let first_segment = decoded.split('/').next().unwrap_or_default();
    if first_segment.contains(':') || decoded.starts_with('/') || decoded.contains('\\') {
        return Err(EpubError::PathEscapesRoot(href.to_owned()));
    }

    let mut parts: Vec<&str> = base_dir.split('/').filter(|s| !s.is_empty()).collect();
    for segment in decoded.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if parts.pop().is_none() {
                    return Err(EpubError::PathEscapesRoot(href.to_owned()));
                }
            }
            s => parts.push(s),
        }
    }
    if parts.is_empty() {
        return Err(EpubError::PathEscapesRoot(href.to_owned()));
    }
    Ok(parts.join("/"))
}

fn percent_decode(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    let decoded = String::from_utf8(out).ok()?;
    // A NUL byte in a path is never legitimate.
    (!decoded.contains('\0')).then_some(decoded)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::read_metadata;
    use crate::test_support::build_zip;

    const CONTAINER: &str = r#"<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;

    const EPUB3_OPF: &str = r##"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="isbn">urn:isbn:9780000000000</dc:identifier>
    <dc:identifier id="uid">urn:uuid:1b4e28ba-2fa1-11d2-883f-0016d3cca427</dc:identifier>
    <dc:title id="sub">A Subtitle</dc:title>
    <meta refines="#sub" property="title-type">subtitle</meta>
    <dc:title id="main">  The   Main
       Title </dc:title>
    <meta refines="#main" property="title-type">main</meta>
    <dc:creator id="c1">Jane Austen</dc:creator>
    <meta refines="#c1" property="file-as">Austen, Jane</meta>
    <meta refines="#c1" property="role" scheme="marc:relators">aut</meta>
    <dc:creator id="c2">Some Editor</dc:creator>
    <meta refines="#c2" property="role" scheme="marc:relators">edt</meta>
    <dc:language>en-GB</dc:language>
    <dc:publisher>Standard Ebooks</dc:publisher>
    <dc:date>1813-01-28</dc:date>
    <dc:description>A &lt;i&gt;novel&lt;/i&gt;.</dc:description>
    <meta property="belongs-to-collection" id="s1">Novels of Manners</meta>
    <meta refines="#s1" property="collection-type">series</meta>
    <meta refines="#s1" property="group-position">2</meta>
    <meta property="dcterms:modified">2026-01-01T00:00:00Z</meta>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="img" href="images/cover%20art.jpg" media-type="image/jpeg" properties="cover-image"/>
    <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="ch2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine><itemref idref="ch1"/><itemref idref="ch2"/></spine>
</package>"##;

    const EPUB2_OPF: &str = r##"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="BookId">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
    <dc:title>Moby Dick</dc:title>
    <dc:creator opf:role="aut" opf:file-as="Melville, Herman">Herman Melville</dc:creator>
    <dc:identifier id="BookId">gutenberg-2701</dc:identifier>
    <dc:language>en</dc:language>
    <meta name="cover" content="cover-img"/>
    <meta name="calibre:series" content="Sea Stories"/>
    <meta name="calibre:series_index" content="1.5"/>
  </metadata>
  <manifest>
    <item id="cover-img" href="../Images/front.png" media-type="image/png"/>
    <item id="ch1" href="ch1.html" media-type="application/xhtml+xml"/>
  </manifest>
  <spine toc="ncx"><itemref idref="ch1"/></spine>
</package>"##;

    fn epub(opf: &str, extra: &[(&str, &[u8])]) -> Vec<u8> {
        let mut entries: Vec<(&str, &[u8])> = vec![
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER.as_bytes()),
            ("OEBPS/content.opf", opf.as_bytes()),
        ];
        entries.extend_from_slice(extra);
        build_zip(&entries)
    }

    #[test]
    fn reads_epub3_metadata() {
        let m = read_metadata(&epub(EPUB3_OPF, &[])).unwrap();
        assert_eq!(m.epub_version.as_deref(), Some("3.0"));
        assert_eq!(
            m.identifier.as_deref(),
            Some("urn:uuid:1b4e28ba-2fa1-11d2-883f-0016d3cca427")
        );
        assert_eq!(m.title.as_deref(), Some("The Main Title"));
        assert_eq!(
            m.authors,
            vec![
                Contributor {
                    name: "Jane Austen".into(),
                    sort_name: Some("Austen, Jane".into()),
                    role: Some("aut".into()),
                },
                Contributor {
                    name: "Some Editor".into(),
                    sort_name: None,
                    role: Some("edt".into()),
                },
            ]
        );
        assert_eq!(m.language.as_deref(), Some("en-GB"));
        assert_eq!(m.publisher.as_deref(), Some("Standard Ebooks"));
        assert_eq!(m.published_at.as_deref(), Some("1813-01-28"));
        assert_eq!(m.description.as_deref(), Some("A <i>novel</i>."));
        assert_eq!(
            m.series,
            Some(Series {
                name: "Novels of Manners".into(),
                index: Some(2.0)
            })
        );
        assert_eq!(m.layout, Layout::Reflowable);
        assert_eq!(
            m.cover,
            Some(CoverRef {
                path: "OEBPS/images/cover art.jpg".into(),
                media_type: "image/jpeg".into(),
            })
        );
        assert_eq!(m.spine_len, 2);
    }

    #[test]
    fn reads_epub2_metadata() {
        let m = read_metadata(&epub(EPUB2_OPF, &[])).unwrap();
        assert_eq!(m.epub_version.as_deref(), Some("2.0"));
        assert_eq!(m.identifier.as_deref(), Some("gutenberg-2701"));
        assert_eq!(m.title.as_deref(), Some("Moby Dick"));
        assert_eq!(m.authors[0].sort_name.as_deref(), Some("Melville, Herman"));
        assert_eq!(m.authors[0].role.as_deref(), Some("aut"));
        assert_eq!(
            m.series,
            Some(Series {
                name: "Sea Stories".into(),
                index: Some(1.5)
            })
        );
        assert_eq!(m.cover.map(|c| c.path), Some("Images/front.png".to_owned()));
    }

    #[test]
    fn detects_fixed_layout() {
        let opf = EPUB3_OPF.replace(
            "<meta property=\"dcterms:modified\">",
            "<meta property=\"rendition:layout\">pre-paginated</meta><meta property=\"dcterms:modified\">",
        );
        assert_eq!(
            read_metadata(&epub(&opf, &[])).unwrap().layout,
            Layout::Fixed
        );
    }

    #[test]
    fn tolerates_missing_metadata() {
        let opf = r#"<package xmlns="http://www.idpf.org/2007/opf" version="3.0">
            <metadata/><manifest/><spine/></package>"#;
        let m = read_metadata(&epub(opf, &[])).unwrap();
        assert_eq!(m.title, None);
        assert!(m.authors.is_empty());
        assert_eq!(m.cover, None);
        assert_eq!(m.spine_len, 0);
    }

    #[test]
    fn extracts_cover_bytes() {
        let bytes = epub(
            EPUB3_OPF,
            &[("OEBPS/images/cover art.jpg", b"\xff\xd8jpeg")],
        );
        let cover = Epub::open(&bytes).unwrap().cover().unwrap().unwrap();
        assert_eq!(cover.media_type, "image/jpeg");
        assert_eq!(cover.bytes, b"\xff\xd8jpeg");
    }

    #[test]
    fn missing_cover_file_is_no_cover() {
        let bytes = epub(EPUB3_OPF, &[]);
        assert_eq!(Epub::open(&bytes).unwrap().cover(), Ok(None));
    }

    #[test]
    fn falls_back_to_cover_named_image() {
        let opf = r#"<package xmlns="http://www.idpf.org/2007/opf" version="2.0"><metadata/>
            <manifest><item id="x" href="img/Cover.jpeg" media-type="image/jpeg"/></manifest>
            <spine/></package>"#;
        let m = read_metadata(&epub(opf, &[])).unwrap();
        assert_eq!(
            m.cover.map(|c| c.path),
            Some("OEBPS/img/Cover.jpeg".to_owned())
        );
    }

    #[test]
    fn rejects_cover_path_traversal() {
        let opf = EPUB3_OPF.replace("images/cover%20art.jpg", "../../etc/passwd");
        assert_eq!(
            read_metadata(&epub(&opf, &[])),
            Err(EpubError::PathEscapesRoot("../../etc/passwd".into()))
        );
        let opf = EPUB3_OPF.replace("images/cover%20art.jpg", "%2e%2e/%2e%2e/x.jpg");
        assert!(matches!(
            read_metadata(&epub(&opf, &[])),
            Err(EpubError::PathEscapesRoot(_))
        ));
    }

    #[test]
    fn rejects_absolute_and_external_paths() {
        for href in [
            "/etc/passwd",
            "file:///etc/passwd",
            "https://example.com/c.jpg",
            "a\\..\\..\\b",
        ] {
            assert!(
                matches!(
                    resolve_path("OEBPS", href),
                    Err(EpubError::PathEscapesRoot(_))
                ),
                "{href}"
            );
        }
        assert_eq!(
            resolve_path("OEBPS", "./a/../b.jpg#frag"),
            Ok("OEBPS/b.jpg".into())
        );
    }

    #[test]
    fn reads_xml_with_a_doctype_that_declares_nothing() {
        let opf = format!(
            "<?xml version=\"1.0\"?>\n<!DOCTYPE package PUBLIC \"+//ISBN 0-9673008-1-9//DTD OEB 1.2 Package//EN\" \"http://openebook.org/dtds/oeb-1.2/oebpkg12.dtd\">{}",
            EPUB3_OPF.trim_start_matches("<?xml version=\"1.0\" encoding=\"UTF-8\"?>")
        );
        assert!(read_metadata(&epub(&opf, &[])).is_ok());
        assert_eq!(
            without_bare_doctype("<!DOCTYPE container SYSTEM 'a>b.dtd'><container/>"),
            "<container/>"
        );
    }

    #[test]
    fn rejects_dtd_entity_expansion() {
        let opf = format!(
            "<?xml version=\"1.0\"?><!DOCTYPE package [<!ENTITY a \"aaaaaaaaaa\"><!ENTITY b \"&a;&a;&a;&a;&a;\">]>{}",
            EPUB3_OPF.trim_start_matches("<?xml version=\"1.0\" encoding=\"UTF-8\"?>")
        );
        assert!(matches!(
            read_metadata(&epub(&opf, &[])),
            Err(EpubError::InvalidXml { .. })
        ));
    }

    #[test]
    fn rejects_oversized_opf() {
        let huge = format!("{EPUB3_OPF}<!--{}-->", " ".repeat(MAX_XML_BYTES as usize));
        assert_eq!(
            read_metadata(&epub(&huge, &[])),
            Err(EpubError::EntryTooLarge("OEBPS/content.opf".into()))
        );
    }

    #[test]
    fn reports_missing_rootfile_and_opf() {
        let no_rootfile = build_zip(&[
            ("mimetype", b"application/epub+zip"),
            (
                "META-INF/container.xml",
                b"<container xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\"/>",
            ),
        ]);
        assert_eq!(read_metadata(&no_rootfile), Err(EpubError::NoRootfile));

        let no_opf = build_zip(&[
            ("mimetype", b"application/epub+zip"),
            ("META-INF/container.xml", CONTAINER.as_bytes()),
        ]);
        assert_eq!(
            read_metadata(&no_opf),
            Err(EpubError::MissingEntry("OEBPS/content.opf".into()))
        );
    }

    #[test]
    fn serializes_camel_case_for_the_frontend() {
        let json = serde_json::to_value(read_metadata(&epub(EPUB3_OPF, &[])).unwrap()).unwrap();
        assert_eq!(json["epubVersion"], "3.0");
        assert_eq!(json["authors"][0]["sortName"], "Austen, Jane");
        assert_eq!(json["layout"], "reflowable");
        assert_eq!(json["cover"]["mediaType"], "image/jpeg");
    }
}
