//! slskd download flag strings → domain `TransferState` (traceability: `library-and-transfer-state`).

use domain::{FailureReason, Timestamp, TransferState};

const FAILURE_FLAGS: &[&str] = &[
    "Errored",
    "TimedOut",
    "Rejected",
    "Aborted",
    "Cancelled",
    "Completed",
];

/// Maps one slskd transfer row. `bytes_transferred` is used for `InProgress`.
pub(crate) fn map_slskd_transfer(state: &str, bytes_transferred: u64) -> TransferState {
    let flags: Vec<&str> = state.split(',').map(str::trim).collect();
    if flags.contains(&"Succeeded") {
        return TransferState::Completed;
    }
    if let Some(ended) = flags
        .iter()
        .find(|flag| FAILURE_FLAGS.contains(flag) && **flag != "Completed")
        .or_else(|| flags.iter().find(|flag| FAILURE_FLAGS.contains(flag)))
    {
        return TransferState::Failed(failure_from_flag(ended));
    }
    if flags
        .iter()
        .any(|flag| *flag == "InProgress" || *flag == "Initializing")
    {
        return TransferState::InProgress {
            bytes: bytes_transferred,
        };
    }
    TransferState::QueuedAtPeer {
        since: Timestamp(0),
    }
}

fn failure_from_flag(flag: &str) -> FailureReason {
    match flag {
        "TimedOut" => FailureReason::QueueTimeout,
        "Rejected" => FailureReason::PeerRefused,
        _ => FailureReason::Stalled,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn succeeded_means_completed() {
        assert_eq!(
            map_slskd_transfer("Completed, Succeeded", 0),
            TransferState::Completed
        );
    }

    #[test]
    fn in_progress_carries_bytes() {
        assert_eq!(
            map_slskd_transfer("InProgress", 42),
            TransferState::InProgress { bytes: 42 }
        );
    }

    #[test]
    fn completed_without_succeeded_is_stalled() {
        assert_eq!(
            map_slskd_transfer("Completed, Errored", 0),
            TransferState::Failed(FailureReason::Stalled)
        );
    }
}
