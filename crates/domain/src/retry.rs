//! Download retries (stories 10.1–10.5): a transfer that failed is tried again on a growing wait, and after the
//! budget runs out the release is searched once more. The wait lives on the track, so a restart keeps it.

use serde::{Deserialize, Serialize};

use crate::values::Timestamp;

/// A failed download's second chance: how many automatic tries have run, and when the next one is due.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TrackRetry {
    /// Automatic tries already spent on this track.
    pub attempts: u32,
    /// The earliest instant the next try may run. `None` once the budget is spent: the track is not retried
    /// automatically any more, and the release was searched again instead (10.4).
    pub next_try_at: Option<Timestamp>,
}

impl TrackRetry {
    /// Waits after each automatic try, in minutes: 30, 60, 120, 240, then daily. Today's app's ladder.
    const LADDER_MINUTES: [i64; 5] = [30, 60, 120, 240, 24 * 60];

    /// Automatic tries before the release is searched again instead (10.4).
    pub const MAX_ATTEMPTS: u32 = 5;

    /// The state after a failed try, whether automatic or the user's.
    #[must_use]
    pub fn after_failure(previous: Option<Self>, now: Timestamp) -> Self {
        let attempts = previous.map_or(1, |retry| retry.attempts.saturating_add(1));
        Self {
            attempts,
            next_try_at: (attempts < Self::MAX_ATTEMPTS).then(|| now.plus(Self::gap(attempts))),
        }
    }

    /// How long the `attempts`-th wait lasts.
    #[must_use]
    pub fn gap(attempts: u32) -> std::time::Duration {
        let rung = usize::try_from(attempts.saturating_sub(1)).unwrap_or(usize::MAX);
        let minutes = Self::LADDER_MINUTES[rung.min(Self::LADDER_MINUTES.len() - 1)];
        std::time::Duration::from_mins(u64::try_from(minutes).unwrap_or(u64::MAX))
    }

    /// No automatic tries left.
    #[must_use]
    pub const fn exhausted(&self) -> bool {
        self.next_try_at.is_none() || self.attempts >= Self::MAX_ATTEMPTS
    }
}

/// The ladder as a table, so the goldens and the code can't drift apart.
#[must_use]
pub fn ladder() -> [(u32, std::time::Duration); 5] {
    let mut table = [(0, std::time::Duration::ZERO); 5];
    for attempt in 1..=5 {
        table[usize::try_from(attempt - 1).unwrap_or(0)] = (attempt, TrackRetry::gap(attempt));
    }
    table
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn the_ladder_doubles_then_caps_at_a_day() {
        assert_eq!(
            ladder(),
            [
                (1, Duration::from_mins(30)),
                (2, Duration::from_hours(1)),
                (3, Duration::from_hours(2)),
                (4, Duration::from_hours(4)),
                (5, Duration::from_hours(24)),
            ]
        );
        assert_eq!(
            TrackRetry::gap(9),
            Duration::from_hours(24),
            "past the last rung the wait stays daily"
        );
    }

    #[test]
    fn each_failure_moves_to_the_next_rung() {
        let now = Timestamp(1_000);
        let first = TrackRetry::after_failure(None, now);
        assert_eq!(first.attempts, 1);
        assert_eq!(first.next_try_at, Some(now.plus(Duration::from_mins(30))));

        let second = TrackRetry::after_failure(Some(first), now);
        assert_eq!(second.attempts, 2);
        assert_eq!(second.next_try_at, Some(now.plus(Duration::from_hours(1))));
        assert!(!second.exhausted());
    }

    #[test]
    fn the_budget_runs_out_after_five_tries() {
        let now = Timestamp(0);
        let mut retry = TrackRetry::after_failure(None, now);
        for _ in 1..TrackRetry::MAX_ATTEMPTS {
            assert!(!retry.exhausted());
            retry = TrackRetry::after_failure(Some(retry), now);
        }
        assert_eq!(retry.attempts, 5);
        assert!(retry.exhausted(), "the fifth try is the last automatic one");
        assert_eq!(
            retry.next_try_at, None,
            "no wait is left, so nothing retries it again"
        );
    }
}
