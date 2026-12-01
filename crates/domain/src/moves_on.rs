//! When a queued transfer will move to the next source (story 6.3). Hedge is dropped in the rebuild.

use std::time::Duration;

use crate::values::Timestamp;

/// Default queue wait before failover, matching today's five-minute limit.
pub const DEFAULT_QUEUE_WAIT_MS: u64 = 300_000;

/// The instant a file queued at `since` will move on if nothing else happens first.
#[must_use]
pub fn moves_on_at(since: Timestamp, queue_wait_ms: u64) -> Timestamp {
    since.plus(Duration::from_millis(queue_wait_ms))
}
