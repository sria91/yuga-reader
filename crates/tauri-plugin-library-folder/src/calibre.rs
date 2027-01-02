//! Calibre libraries inside the library folder (desktop).
//!
//! A Calibre library is a folder with a `metadata.db` (SQLite) beside the
//! `Author/Title (id)/` folders that hold its books. Yuga reads the books in
//! place like any others; this reads Calibre's details for them, so the app
//! can import them once (ADR-0006). The database is opened read-only and never
//! changed.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};

use crate::{CalibreBook, CalibreSeries, Error, Result};
use rusqlite::{Connection, OpenFlags};

/// How deep under the library folder to look for a `metadata.db`: the folder
/// itself, and libraries kept one or two folders down ("Books/Calibre Library").
const MAX_DEPTH: usize = 2;

/// The folders under `root` (relative, `/`-separated; "" for `root` itself)
/// that hold a Calibre library. Hidden folders and symlinks are skipped, and
/// a library's own folders aren't searched for others.
pub fn find_libraries(root: &Path) -> Vec<String> {
    let mut found = Vec::new();
    let mut pending: VecDeque<(PathBuf, String, usize)> =
        VecDeque::from([(root.to_path_buf(), String::new(), 0)]);
    while let Some((dir, rel, depth)) = pending.pop_front() {
        if is_library(&dir) {
            found.push(rel);
            continue;
        }
        if depth == MAX_DEPTH {
            continue;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.') || !entry.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            let path = if rel.is_empty() {
                name
            } else {
                format!("{rel}/{name}")
            };
            pending.push_back((entry.path(), path, depth + 1));
        }
    }
    found.sort();
    found
}

fn is_library(dir: &Path) -> bool {
    // symlink_metadata: a linked metadata.db could point anywhere.
    fs::symlink_metadata(dir.join("metadata.db")).is_ok_and(|m| m.is_file())
}

/// Every EPUB in the Calibre libraries under `root`.
pub fn read_books(root: &Path) -> Result<Vec<CalibreBook>> {
    let mut books = Vec::new();
    for library in find_libraries(root) {
        let dir = if library.is_empty() {
            root.to_path_buf()
        } else {
            root.join(&library)
        };
        let shown = if library.is_empty() { "." } else { &library };
        let mut found = read_library(&dir.join("metadata.db"), &library).map_err(|e| {
            Error::Platform(format!(
                "Could not read the Calibre library in “{shown}”: {e}"
            ))
        })?;
        books.append(&mut found);
    }
    Ok(books)
}

/// Calibre's details for the EPUBs in one library; `prefix` is the library's
/// folder relative to the library folder.
pub fn read_library(db: &Path, prefix: &str) -> rusqlite::Result<Vec<CalibreBook>> {
    let conn = Connection::open_with_flags(
        db,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    // Calibre may be writing: wait for it rather than fail at once.
    conn.busy_timeout(std::time::Duration::from_secs(5))?;
    let tx = conn.unchecked_transaction()?; // One consistent snapshot.

    let names = |sql: &str| -> rusqlite::Result<HashMap<i64, Vec<String>>> {
        let mut map: HashMap<i64, Vec<String>> = HashMap::new();
        let mut stmt = tx.prepare(sql)?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?;
        for row in rows {
            let (book, name) = row?;
            let name = name.trim().to_string();
            if !name.is_empty() {
                map.entry(book).or_default().push(name);
            }
        }
        Ok(map)
    };
    // Calibre writes commas in author names as "|": they separate authors elsewhere.
    let authors = names(
        "SELECT l.book, replace(a.name, '|', ',') FROM books_authors_link l
         JOIN authors a ON a.id = l.author ORDER BY l.book, l.id",
    )?;
    let tags = names(
        "SELECT l.book, t.name FROM books_tags_link l JOIN tags t ON t.id = l.tag
         ORDER BY l.book, t.name COLLATE NOCASE",
    )?;
    let series =
        names("SELECT l.book, s.name FROM books_series_link l JOIN series s ON s.id = l.series")?;
    let publishers = names(
        "SELECT l.book, p.name FROM books_publishers_link l JOIN publishers p ON p.id = l.publisher",
    )?;
    let comments = names("SELECT book, text FROM comments")?;
    let languages = names(
        "SELECT l.book, g.lang_code FROM books_languages_link l JOIN languages g ON g.id = l.lang_code
         ORDER BY l.book, l.item_order",
    )?;

    let mut stmt = tx.prepare(
        "SELECT b.id, b.title, b.path, b.has_cover, b.series_index, d.name, b.uuid, upper(d.format)
         FROM books b JOIN data d ON d.book = b.id
         WHERE upper(d.format) IN ('EPUB', 'PDF') ORDER BY b.id, upper(d.format)",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok((
            r.get::<_, i64>(0)?,
            r.get::<_, Option<String>>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, Option<bool>>(3)?.unwrap_or(false),
            r.get::<_, Option<f64>>(4)?,
            r.get::<_, String>(5)?,
            r.get::<_, Option<String>>(6)?,
            r.get::<_, String>(7)?,
        ))
    })?;

    let first =
        |map: &HashMap<i64, Vec<String>>, id: i64| map.get(&id).and_then(|v| v.first()).cloned();
    let mut books = Vec::new();
    for row in rows {
        let (id, title, path, has_cover, index, name, uuid, format) = row?;
        // Calibre's own placeholders aren't details worth keeping.
        let title = title
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty() && t != "Unknown");
        let authors: Vec<String> = authors
            .get(&id)
            .into_iter()
            .flatten()
            .filter(|a| a.as_str() != "Unknown")
            .cloned()
            .collect();
        let folder = if prefix.is_empty() {
            path.trim_matches('/').to_string()
        } else {
            format!("{prefix}/{}", path.trim_matches('/'))
        };
        // Calibre always sets a uuid; without one, the book's id in this library will do.
        let key = uuid
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| format!("{prefix}#{id}"));
        // Each format a book of its own (ADR-0015); the EPUB keeps the plain key.
        let (key, extension) = if format == "PDF" {
            (format!("{key}:pdf"), "pdf")
        } else {
            (key, "epub")
        };
        books.push(CalibreBook {
            key,
            file: format!("{folder}/{name}.{extension}"),
            cover: has_cover.then(|| format!("{folder}/cover.jpg")),
            title,
            authors,
            series: first(&series, id).map(|name| CalibreSeries {
                name,
                index: index.filter(|i| i.is_finite() && *i >= 0.0),
            }),
            tags: tags.get(&id).cloned().unwrap_or_default(),
            description: first(&comments, id)
                .map(|html| plain_text(&html))
                .filter(|t| !t.is_empty()),
            publisher: first(&publishers, id),
            language: first(&languages, id),
        });
    }
    Ok(books)
}

/// Calibre's HTML comments as plain text: paragraphs are separated by a blank
/// line, `<br>` ends a line, other tags are dropped and character references
/// decoded.
pub fn plain_text(html: &str) -> String {
    let mut text = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(start) = rest.find('<') {
        text.push_str(&decode(&rest[..start]));
        let Some(end) = rest[start..].find('>') else {
            rest = "";
            break;
        };
        let tag = rest[start + 1..start + end]
            .trim_start_matches('/')
            .split(|c: char| c.is_whitespace() || c == '/')
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        // Inline tags ("<i>Emma</i>.") add nothing; blocks end lines.
        if matches!(
            tag.as_str(),
            "br" | "p" | "div" | "li" | "h1" | "h2" | "h3" | "h4" | "tr"
        ) {
            text.push('\n');
        }
        rest = &rest[start + end + 1..];
    }
    text.push_str(&decode(rest));

    // Tidy whitespace: single spaces within lines, at most one blank line.
    let mut out = String::new();
    let mut blank = false;
    for line in text.lines() {
        let line = line.split_whitespace().collect::<Vec<_>>().join(" ");
        if line.is_empty() {
            blank = !out.is_empty();
            continue;
        }
        if !out.is_empty() {
            out.push_str(if blank { "\n\n" } else { "\n" });
        }
        blank = false;
        out.push_str(&line);
    }
    out
}

fn decode(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        rest = &rest[amp..];
        let decoded = rest.find(';').filter(|&end| end <= 10).and_then(|end| {
            let name = &rest[1..end];
            let c = match name {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ => {
                    let code =
                        if let Some(hex) = name.strip_prefix("#x").or(name.strip_prefix("#X")) {
                            u32::from_str_radix(hex, 16).ok()
                        } else {
                            name.strip_prefix('#').and_then(|d| d.parse().ok())
                        };
                    code.and_then(char::from_u32)
                }
            };
            c.map(|c| (c, end))
        });
        match decoded {
            Some((c, end)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The parts of Calibre's schema read here, as Calibre creates them.
    const SCHEMA: &str = "
        CREATE TABLE books (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL DEFAULT 'Unknown',
          sort TEXT, timestamp TIMESTAMP, pubdate TIMESTAMP, series_index REAL NOT NULL DEFAULT 1.0,
          author_sort TEXT, isbn TEXT DEFAULT '', lccn TEXT DEFAULT '', path TEXT NOT NULL DEFAULT '',
          flags INTEGER NOT NULL DEFAULT 1, uuid TEXT, has_cover BOOL DEFAULT 0, last_modified TIMESTAMP);
        CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT COLLATE NOCASE,
          link TEXT NOT NULL DEFAULT '', UNIQUE(name));
        CREATE TABLE books_authors_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, author INTEGER NOT NULL,
          UNIQUE(book, author));
        CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, UNIQUE (name));
        CREATE TABLE books_tags_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, tag INTEGER NOT NULL,
          UNIQUE(book, tag));
        CREATE TABLE series (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT COLLATE NOCASE,
          UNIQUE (name));
        CREATE TABLE books_series_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, series INTEGER NOT NULL,
          UNIQUE(book));
        CREATE TABLE publishers (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE, sort TEXT COLLATE NOCASE,
          UNIQUE(name));
        CREATE TABLE books_publishers_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL,
          publisher INTEGER NOT NULL, UNIQUE(book));
        CREATE TABLE comments (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, text TEXT NOT NULL COLLATE NOCASE,
          UNIQUE(book));
        CREATE TABLE languages (id INTEGER PRIMARY KEY, lang_code TEXT NOT NULL COLLATE NOCASE,
          UNIQUE(lang_code));
        CREATE TABLE books_languages_link (id INTEGER PRIMARY KEY, book INTEGER NOT NULL,
          lang_code INTEGER NOT NULL, item_order INTEGER NOT NULL DEFAULT 0, UNIQUE(book, lang_code));
        CREATE TABLE data (id INTEGER PRIMARY KEY, book INTEGER NOT NULL, format TEXT NOT NULL COLLATE NOCASE,
          uncompressed_size INTEGER NOT NULL, name TEXT NOT NULL, UNIQUE(book, format));
    ";

    fn library(dir: &Path) -> Connection {
        fs::create_dir_all(dir).unwrap();
        let conn = Connection::open(dir.join("metadata.db")).unwrap();
        conn.execute_batch(SCHEMA).unwrap();
        conn
    }

    fn sample(conn: &Connection) {
        conn.execute_batch(
            "INSERT INTO books (id, title, path, has_cover, series_index) VALUES
               (1, 'Emma', 'Jane Austen/Emma (1)', 1, 1.0),
               (2, 'Good Omens', 'Terry Pratchett/Good Omens (2)', 0, 1.0),
               (3, 'Unknown', 'Unknown/Unknown (3)', 0, 1.0),
               (4, 'Only a PDF', 'Someone/Only a PDF (4)', 0, 1.0);
             INSERT INTO authors (id, name, sort) VALUES (1, 'Jane Austen', 'Austen, Jane'),
               (2, 'Terry Pratchett', 'Pratchett, Terry'), (3, 'Neil Gaiman', 'Gaiman, Neil'),
               (4, 'Unknown', 'Unknown'), (5, 'Smith| John', 'Smith, John');
             INSERT INTO books_authors_link (id, book, author) VALUES (1, 1, 1), (2, 2, 3), (3, 2, 2),
               (4, 3, 4), (5, 4, 5);
             UPDATE books_authors_link SET id = 10 WHERE id = 2; -- Gaiman after Pratchett, by link order
             INSERT INTO tags (id, name) VALUES (1, 'Fiction'), (2, 'classic');
             INSERT INTO books_tags_link (book, tag) VALUES (1, 1), (1, 2), (2, 1);
             INSERT INTO series (id, name) VALUES (1, 'Austen Novels');
             INSERT INTO books_series_link (book, series) VALUES (1, 1);
             UPDATE books SET series_index = 4.5 WHERE id = 1;
             INSERT INTO publishers (id, name) VALUES (1, 'Gollancz');
             INSERT INTO books_publishers_link (book, publisher) VALUES (2, 1);
             INSERT INTO comments (book, text) VALUES (1, '<div><p>Emma Woodhouse, handsome &amp; clever.</p><p>Rich.</p></div>');
             UPDATE books SET uuid = 'uuid-' || id WHERE id != 2;
             INSERT INTO languages (id, lang_code) VALUES (1, 'eng'), (2, 'fra');
             INSERT INTO books_languages_link (book, lang_code, item_order) VALUES (1, 2, 1), (1, 1, 0);
             INSERT INTO data (book, format, uncompressed_size, name) VALUES
               (1, 'EPUB', 10, 'Emma - Jane Austen'), (1, 'MOBI', 10, 'Emma - Jane Austen'),
               (1, 'PDF', 10, 'Emma - Jane Austen'),
               (2, 'EPUB', 10, 'Good Omens - Terry Pratchett'), (3, 'EPUB', 10, 'Unknown - Unknown'),
               (4, 'PDF', 10, 'Only a PDF - Smith, John');",
        )
        .unwrap();
    }

    #[test]
    fn reads_calibres_details_for_each_epub_and_pdf() {
        let dir = tempfile::tempdir().unwrap();
        sample(&library(dir.path()));
        let books = read_books(dir.path()).unwrap();
        assert_eq!(books.len(), 5, "each EPUB and PDF; not the MOBI");

        assert_eq!(
            books[0],
            CalibreBook {
                key: "uuid-1".into(),
                file: "Jane Austen/Emma (1)/Emma - Jane Austen.epub".into(),
                cover: Some("Jane Austen/Emma (1)/cover.jpg".into()),
                title: Some("Emma".into()),
                authors: vec!["Jane Austen".into()],
                series: Some(CalibreSeries {
                    name: "Austen Novels".into(),
                    index: Some(4.5)
                }),
                tags: vec!["classic".into(), "Fiction".into()],
                description: Some("Emma Woodhouse, handsome & clever.\n\nRich.".into()),
                publisher: None,
                language: Some("eng".into()),
            }
        );
        // Emma's PDF: a book of its own, with the same details and cover.
        let emma_pdf = &books[1];
        assert_eq!(emma_pdf.key, "uuid-1:pdf");
        assert_eq!(emma_pdf.file, "Jane Austen/Emma (1)/Emma - Jane Austen.pdf");
        assert_eq!(
            CalibreBook {
                key: books[0].key.clone(),
                file: books[0].file.clone(),
                ..emma_pdf.clone()
            },
            books[0]
        );
        let omens = &books[2];
        assert_eq!(omens.authors, ["Terry Pratchett", "Neil Gaiman"]);
        assert_eq!(omens.cover, None);
        assert_eq!(omens.series, None);
        assert_eq!(omens.publisher.as_deref(), Some("Gollancz"));
        assert_eq!(omens.key, "#2", "no uuid: the id in the library");
        assert_eq!(omens.language, None);
        let unknown = &books[3];
        assert_eq!((unknown.title.as_deref(), unknown.authors.len()), (None, 0));
        let only_pdf = &books[4];
        assert_eq!(only_pdf.key, "uuid-4:pdf");
        assert_eq!(
            only_pdf.file,
            "Someone/Only a PDF (4)/Only a PDF - Smith, John.pdf"
        );
    }

    #[test]
    fn finds_libraries_in_the_folder_and_below_it() {
        let dir = tempfile::tempdir().unwrap();
        library(dir.path());
        assert_eq!(find_libraries(dir.path()), [""]);

        let dir = tempfile::tempdir().unwrap();
        sample(&library(&dir.path().join("Calibre Library")));
        library(&dir.path().join("Shelves/Work"));
        library(&dir.path().join("a/b/c")); // Too deep.
        library(&dir.path().join(".hidden"));
        library(&dir.path().join("Calibre Library/Jane Austen")); // Inside a library.
        assert_eq!(
            find_libraries(dir.path()),
            ["Calibre Library", "Shelves/Work"]
        );
        let books = read_books(dir.path()).unwrap();
        assert_eq!(
            books[0].file,
            "Calibre Library/Jane Austen/Emma (1)/Emma - Jane Austen.epub"
        );
        assert_eq!(
            books[0].cover.as_deref(),
            Some("Calibre Library/Jane Austen/Emma (1)/cover.jpg")
        );
    }

    #[test]
    fn no_library_is_no_books() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("book.epub"), b"x").unwrap();
        assert!(find_libraries(dir.path()).is_empty());
        assert!(read_books(dir.path()).unwrap().is_empty());
    }

    #[test]
    fn reports_a_database_it_cannot_read() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("metadata.db"), b"not a database").unwrap();
        let err = read_books(dir.path()).unwrap_err().to_string();
        assert!(
            err.starts_with("Could not read the Calibre library in “.”"),
            "{err}"
        );
    }

    #[test]
    fn never_changes_the_database() {
        let dir = tempfile::tempdir().unwrap();
        sample(&library(dir.path()));
        let db = dir.path().join("metadata.db");
        let before = fs::read(&db).unwrap();
        read_books(dir.path()).unwrap();
        assert_eq!(fs::read(&db).unwrap(), before);
        let names: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(
            names,
            ["metadata.db"],
            "no journal or WAL files left behind"
        );
    }

    #[test]
    fn html_becomes_plain_text() {
        assert_eq!(plain_text("Plain"), "Plain");
        assert_eq!(
            plain_text("<p>One<br/>two</p>\n\n<p>  Three &lt;3 &#233;&#x20AC; &bogus; & </p>"),
            "One\ntwo\n\nThree <3 é€ &bogus; &"
        );
        assert_eq!(plain_text("<i>Emma</i>, <b>bold</b>."), "Emma, bold.");
        assert_eq!(plain_text("<p>a</p><p></p><p></p><p>b</p>"), "a\n\nb");
        assert_eq!(plain_text("unclosed <b"), "unclosed");
    }
}
