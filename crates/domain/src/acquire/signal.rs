//! How a failed transfer marks its peer for the next ranking.

use std::time::Duration;

use crate::decision::Context;
use crate::peer::PeerSignal;
use crate::release::FailureReason;
use crate::values::PeerName;

pub(super) fn marks_source_rejected(reason: FailureReason) -> bool {
    reason.should_failover()
        && !matches!(
            reason,
            FailureReason::PeerOffline | FailureReason::PeerRefusedNonSharer
        )
}

pub(super) fn peer_signals_for_failure(
    reason: FailureReason,
    peer: &PeerName,
    ctx: &Context,
) -> Vec<PeerSignal> {
    match reason {
        FailureReason::PeerOffline => vec![PeerSignal::OfflineSkip {
            peer: peer.clone(),
            window_ms: ctx.offline_skip_window_ms,
        }],
        FailureReason::PeerRefusedNonSharer => vec![PeerSignal::NonSharerRefusal {
            peer: peer.clone(),
            until: ctx
                .now
                .plus(Duration::from_millis(ctx.non_sharer_memory_ms)),
        }],
        // S7: the peer let the queue wait run out. Remembered so it ranks lower next time (row 9.2's ladder feeds it).
        FailureReason::QueueTimeout => vec![PeerSignal::QueueExpired { peer: peer.clone() }],
        FailureReason::PeerRefused
        | FailureReason::Stalled
        | FailureReason::TransferLost
        | FailureReason::SizeCheckFailed
        | FailureReason::LibraryWrite
        | FailureReason::EngineUnreachable
        | FailureReason::FileUnusable => Vec::new(),
    }
}
