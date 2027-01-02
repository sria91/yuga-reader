//! Checks every book (EPUB or PDF) in packages/test-corpus/{core,i18n,hostile} against its
//! `*.expected.json` (docs/DEVELOPMENT_PLAN.md §6.6).

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::Value;

fn corpus_books(tier: &str) -> Vec<PathBuf> {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/test-corpus")
        .join(tier);
    let mut books: Vec<PathBuf> = fs::read_dir(&dir)
        .map(|entries| {
            entries
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| p.extension().is_some_and(|x| x == "epub" || x == "pdf"))
                .collect()
        })
        .unwrap_or_default();
    books.sort();
    books
}

fn check(book: &Path) -> Result<(), String> {
    let expected: Value = serde_json::from_str(
        &fs::read_to_string(book.with_extension("expected.json"))
            .map_err(|e| format!("missing expected.json: {e}"))?,
    )
    .map_err(|e| e.to_string())?;
    let bytes = fs::read(book).map_err(|e| e.to_string())?;
    let mut opened = yuga_core::Book::open(&bytes).map_err(|e| e.to_string())?;
    let m = opened.metadata().clone();

    let mut errors = Vec::new();
    // The format comes from the bytes; the corpus names it by extension.
    let named = book
        .extension()
        .and_then(|x| x.to_str())
        .unwrap_or_default();
    let format = serde_json::to_value(m.format).unwrap();
    if format != named {
        errors.push(format!("format: named .{named}, read as {format}"));
    }
    let mut expect = |field: &str, actual: Value| {
        if let Some(want) = expected.get(field)
            && *want != actual
        {
            errors.push(format!("{field}: expected {want}, got {actual}"));
        }
    };
    expect("title", m.title.clone().into());
    expect(
        "authors",
        m.authors
            .iter()
            .map(|a| a.name.clone())
            .collect::<Vec<_>>()
            .into(),
    );
    expect("language", m.language.clone().into());
    expect("layout", serde_json::to_value(m.layout).unwrap());
    expect("chapters", m.spine_len.into());
    let has_cover = opened.cover().map_err(|e| e.to_string())?.is_some();
    expect("hasCover", has_cover.into());

    if errors.is_empty() {
        Ok(())
    } else {
        Err(errors.join("; "))
    }
}

#[test]
fn corpus_books_match_expected_metadata() {
    let books: Vec<PathBuf> = ["core", "i18n", "hostile"]
        .iter()
        .flat_map(|t| corpus_books(t))
        .collect();
    assert!(!books.is_empty(), "no corpus books found");
    let failures: Vec<String> = books
        .iter()
        .filter_map(|b| check(b).err().map(|e| format!("{}: {e}", b.display())))
        .collect();
    assert!(failures.is_empty(), "\n{}", failures.join("\n"));
}
