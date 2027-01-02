//! PDF details for the library, from the document's Info dictionary, read without loading the
//! whole document. Book files are untrusted: `lopdf` parses them, and nothing here renders
//! them. The cover is made by the app, which renders page 1 (ADR-0015).

use crate::epub::{BookMetadata, Contributor, EpubError, Layout};
use crate::format::BookFormat;

/// Details of a PDF: its title, authors, description and page count, as far as it gives them.
/// An encrypted PDF that needs a password to open gives none of them, but is still a book.
pub fn read_pdf_metadata(bytes: &[u8]) -> Result<BookMetadata, EpubError> {
    let info =
        lopdf::Document::load_metadata_mem(bytes).map_err(|e| EpubError::Pdf(e.to_string()))?;
    Ok(BookMetadata {
        format: BookFormat::Pdf,
        epub_version: None,
        identifier: None,
        title: text(info.title).filter(|t| !is_placeholder_title(t)),
        authors: text(info.author).map(|a| authors(&a)).unwrap_or_default(),
        language: None,
        publisher: None,
        published_at: None,
        description: text(info.subject),
        series: None,
        layout: Layout::Fixed,
        cover: None,
        spine_len: usize::try_from(info.page_count).unwrap_or(usize::MAX),
    })
}

/// A trimmed value, if there is one left.
fn text(value: Option<String>) -> Option<String> {
    let value = value?;
    let trimmed = value.trim_matches(|c: char| c.is_whitespace() || c == '\0');
    (!trimmed.is_empty()).then(|| trimmed.to_owned())
}

/// Titles that producers write instead of the book's: the file name is better.
fn is_placeholder_title(title: &str) -> bool {
    let lower = title.to_lowercase();
    lower == "untitled"
        || lower.starts_with("microsoft word - ")
        || [".doc", ".docx", ".pdf", ".tex", ".dvi", ".indd", ".qxd"]
            .iter()
            .any(|ext| lower.ends_with(ext))
}

/// "A; B & C": the authors, in order. Commas stay: "Austen, Jane" is one author.
fn authors(field: &str) -> Vec<Contributor> {
    field
        .split([';', '&'])
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .map(|name| Contributor {
            name: name.to_owned(),
            sort_name: None,
            role: Some("aut".to_owned()),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_authors_but_not_sort_names() {
        let names: Vec<_> = authors("Austen, Jane; Brontë, Charlotte & Eliot ")
            .into_iter()
            .map(|c| c.name)
            .collect();
        assert_eq!(names, ["Austen, Jane", "Brontë, Charlotte", "Eliot"]);
        assert!(authors(" ; ").is_empty());
    }

    #[test]
    fn leaves_out_placeholder_titles() {
        assert!(is_placeholder_title("Microsoft Word - thesis.docx"));
        assert!(is_placeholder_title("chapter1.tex"));
        assert!(is_placeholder_title("Untitled"));
        assert!(!is_placeholder_title("The Synthetic Voyage"));
    }

    #[test]
    fn refuses_what_is_not_a_pdf() {
        assert!(matches!(
            read_pdf_metadata(b"%PDF-1.7 nothing else"),
            Err(EpubError::Pdf(_))
        ));
    }
}
