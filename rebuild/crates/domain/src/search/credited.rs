//! Whether two `library_stem` keys are one track with a performing-artist credit (today's `cleanup.ts` rule).

use std::collections::HashSet;
use std::sync::LazyLock;

const MAX_EXTRA_WORDS: usize = 4;

static GENERIC_TAILS: LazyLock<HashSet<&'static str>> = LazyLock::new(|| {
    HashSet::from([
        "intro",
        "outro",
        "interlude",
        "untitled",
        "bonus",
        "hidden track",
        "silence",
    ])
});

/// True when `left` and `right` are the same track title, and the longer key is the shorter plus a short credit
/// prefix (vinyl rip vs plain digital name).
pub fn is_credited_variant(left: &str, right: &str) -> bool {
    let (shorter, longer) = if left.len() <= right.len() {
        (left, right)
    } else {
        (right, left)
    };
    if shorter == longer {
        return false;
    }
    let tail = format!(" {shorter}");
    if !longer.ends_with(&tail) {
        return false;
    }
    if GENERIC_TAILS.contains(shorter) {
        return false;
    }
    let extra = longer[..longer.len() - tail.len()]
        .split_whitespace()
        .count();
    (1..=MAX_EXTRA_WORDS).contains(&extra)
}
