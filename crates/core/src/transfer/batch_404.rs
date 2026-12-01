//! slskd may 404 a batch briefly after a restart; fail only after three misses (Node: `batch-404-debounce`).

/// Matches today's `BATCH_404_FAIL_AFTER`.
pub(crate) const FAIL_AFTER: u8 = 3;

#[must_use]
pub(crate) fn should_fail_transfer(misses: u8) -> bool {
    misses >= FAIL_AFTER
}

#[must_use]
pub(crate) fn next_misses(misses: u8) -> u8 {
    misses.saturating_add(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lost_transfer_debounced() {
        assert!(!should_fail_transfer(next_misses(0)));
        assert!(!should_fail_transfer(next_misses(1)));
        assert!(should_fail_transfer(next_misses(2)));
    }
}
