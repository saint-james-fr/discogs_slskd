//! Port of `tag-patch.ts` fill-empty rules (`file-tags` traceability).

use dss_core::library::{genre_label, is_tag_empty};

#[test]
fn is_tag_empty_golden() {
    assert!(is_tag_empty(None));
    assert!(is_tag_empty(Some("")));
    assert!(is_tag_empty(Some("unknown")));
    assert!(is_tag_empty(Some("Untitled")));
    assert!(!is_tag_empty(Some("Paper Girl")));
}

#[test]
fn genre_label_joins_discogs_genres() {
    assert_eq!(
        genre_label(&["Electronic".into(), "Ambient".into()]),
        Some("Electronic; Ambient".into())
    );
    assert_eq!(genre_label(&[]), None);
}
