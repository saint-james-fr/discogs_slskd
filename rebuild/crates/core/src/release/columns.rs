//! Text columns for the domain enums. The strings match the `CHECK` lists in `0001_init.sql`.

use domain::{FailureReason, Scope, TransferState};

use crate::store::{StoreError, text_column};

text_column!(scope_to_sql, scope_from_sql, "releases.scope", Scope {
    Collection => "collection",
    Wantlist => "wantlist",
    Other => "other",
});

text_column!(failure_to_sql, failure_from_sql, "transfers.failure", FailureReason {
    PeerOffline => "peer_offline",
    PeerRefused => "peer_refused",
    PeerRefusedNonSharer => "peer_refused_non_sharer",
    QueueTimeout => "queue_timeout",
    Stalled => "stalled",
    TransferLost => "transfer_lost",
    SizeCheckFailed => "size_check_failed",
    LibraryWrite => "library_write",
    EngineUnreachable => "engine_unreachable",
});

pub(super) const fn transfer_state_name(state: &TransferState) -> &'static str {
    match state {
        TransferState::Requested => "requested",
        TransferState::QueuedAtPeer { .. } => "queued_at_peer",
        TransferState::InProgress { .. } => "in_progress",
        TransferState::Completed => "completed",
        TransferState::Failed(_) => "failed",
    }
}

/// The `state` values `TransferState::is_active` is true for, as an SQL list. The partial index in
/// `0001_init.sql` spells the same list; the schema snapshot pins it.
pub(super) const ACTIVE_TRANSFER_STATES: &str = "('requested', 'queued_at_peer', 'in_progress')";

pub(super) fn to_i64<T: TryInto<i64>>(value: T, column: &'static str) -> Result<i64, StoreError> {
    value
        .try_into()
        .map_err(|_| StoreError::OutOfRange { column })
}

pub(super) fn from_i64<T: TryFrom<i64>>(value: i64, column: &'static str) -> Result<T, StoreError> {
    T::try_from(value).map_err(|_| StoreError::Corrupt {
        column,
        value: value.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use domain::Timestamp;

    use super::*;

    #[test]
    fn the_active_state_list_matches_is_active() {
        let states = [
            TransferState::Requested,
            TransferState::QueuedAtPeer {
                since: Timestamp(0),
            },
            TransferState::InProgress { bytes: 0 },
            TransferState::Completed,
            TransferState::Failed(FailureReason::Stalled),
        ];
        for state in states {
            let listed =
                ACTIVE_TRANSFER_STATES.contains(&format!("'{}'", transfer_state_name(&state)));
            assert_eq!(listed, state.is_active(), "{state:?}");
        }
    }
}
