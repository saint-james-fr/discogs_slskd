//! Server-side move-on deadlines (story 6.3): the UI counts down from these, not client timers.

use domain::{DEFAULT_QUEUE_WAIT_MS, Timestamp, moves_on_at};
use std::time::Duration;

#[test]
fn countdown_from_deadline() {
    let since = Timestamp(1_767_225_600_000);
    let deadline = moves_on_at(since, DEFAULT_QUEUE_WAIT_MS);
    assert_eq!(
        deadline,
        since.plus(Duration::from_millis(DEFAULT_QUEUE_WAIT_MS))
    );
}
