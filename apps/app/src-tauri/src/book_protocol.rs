//! `yuga-book://localhost/<ref>` (`http://yuga-book.localhost/<ref>` on
//! Windows and Android): a book of the library folder, for the reader to open.
//!
//! Commands return their results through Android's webview as JSON, every
//! byte a number, which takes seconds for a book. A URL scheme answers a GET
//! as it is, on every platform. It serves only what `read` would: files in
//! the library folder, by the refs a scan lists.

use percent_encoding::percent_decode_str;
use tauri::http::{Method, Response, StatusCode, header};
use tauri::{Manager, UriSchemeContext, UriSchemeResponder, Wry};
use tauri_plugin_library_folder::LibraryFolder;

pub const SCHEME: &str = "yuga-book";

pub fn handle(
    ctx: UriSchemeContext<'_, Wry>,
    request: tauri::http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let app = ctx.app_handle().clone();
    // Reading can wait on the platform (Android copies the file first).
    tauri::async_runtime::spawn_blocking(move || {
        let read = |file_ref: &str| {
            app.state::<LibraryFolder<Wry>>()
                .read(file_ref)
                .map_err(|e| e.to_string())
        };
        responder.respond(respond(request.method(), request.uri().path(), read));
    });
}

/// The response to a request for `path`, the ref percent-encoded after a `/`.
fn respond(
    method: &Method,
    path: &str,
    read: impl FnOnce(&str) -> Result<Vec<u8>, String>,
) -> Response<Vec<u8>> {
    if method != Method::GET {
        return text(
            StatusCode::METHOD_NOT_ALLOWED,
            "Books can only be read".into(),
        );
    }
    let encoded = path.strip_prefix('/').unwrap_or(path);
    let Ok(file_ref) = percent_decode_str(encoded).decode_utf8() else {
        return text(
            StatusCode::BAD_REQUEST,
            "Not a file in the library folder".into(),
        );
    };
    match read(&file_ref) {
        Ok(bytes) => with_access(Response::builder())
            .header(header::CONTENT_TYPE, media_type(&bytes))
            .body(bytes)
            .expect("valid response"),
        Err(message) => text(StatusCode::NOT_FOUND, message),
    }
}

/// From the bytes: a ref needn't end in the file's name (Android's cloud drives).
fn media_type(bytes: &[u8]) -> &'static str {
    match yuga_core::detect_format(bytes) {
        yuga_core::BookFormat::Epub => "application/epub+zip",
        yuga_core::BookFormat::Pdf => "application/pdf",
    }
}

fn text(status: StatusCode, message: String) -> Response<Vec<u8>> {
    with_access(Response::builder().status(status))
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(message.into_bytes())
        .expect("valid response")
}

/// The app's pages are another origin than the scheme's.
fn with_access(builder: tauri::http::response::Builder) -> tauri::http::response::Builder {
    builder.header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_the_book_at_its_decoded_ref() {
        let mut asked = String::new();
        let response = respond(&Method::GET, "/primary%3ABooks%2FCaf%C3%A9.epub", |r| {
            asked = r.to_owned();
            Ok(b"book".to_vec())
        });
        assert_eq!(asked, "primary:Books/Café.epub");
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers()[header::CONTENT_TYPE],
            "application/epub+zip"
        );
        assert_eq!(response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN], "*");
        assert_eq!(response.body(), b"book");
    }

    #[test]
    fn serves_a_pdf_as_one_whatever_its_ref() {
        let response = respond(&Method::GET, "/acc%3D1%3Bdoc%3D17", |_| {
            Ok(b"%PDF-1.7\n".to_vec())
        });
        assert_eq!(response.headers()[header::CONTENT_TYPE], "application/pdf");
    }

    #[test]
    fn reports_why_a_book_cannot_be_read() {
        let response = respond(&Method::GET, "/gone.epub", |_| Err("No such file".into()));
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
        assert_eq!(response.body(), b"No such file");
    }

    #[test]
    fn only_reads() {
        let response = respond(&Method::POST, "/a.epub", |_| panic!("must not read"));
        assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    }

    #[test]
    fn refuses_a_ref_that_is_not_text() {
        let response = respond(&Method::GET, "/%FF.epub", |_| panic!("must not read"));
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    }
}
