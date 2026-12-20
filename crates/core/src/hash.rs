use sha2::{Digest, Sha256};

/// SHA-256 of the book's bytes, lowercase hex. Used to de-duplicate books and
/// to re-attach annotations when a book is re-imported.
pub fn content_hash(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hashes_empty_input() {
        assert_eq!(
            content_hash(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }

    #[test]
    fn same_bytes_same_hash() {
        assert_eq!(content_hash(b"book"), content_hash(b"book"));
        assert_ne!(content_hash(b"book"), content_hash(b"Book"));
    }
}
