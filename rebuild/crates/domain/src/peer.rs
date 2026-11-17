//! Cross-release peer memory (offline skips, S4b non-sharer refusals). Written through `Decision.peer_signals`.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::values::{PeerName, Timestamp};

/// Peers to filter or deprioritize when ranking sources, read fresh for each `decide`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PeerFilters {
    /// Offline skips with time still to run (accrued only while the app runs).
    pub offline_skipped: HashSet<PeerName>,
    /// Peers that refuse non-sharers (S4b); ranked after every other source at the same tier.
    pub non_sharer: HashSet<PeerName>,
}

/// Side effects on peer rows, committed with the release decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PeerSignal {
    /// Start an offline skip window (R5: do not mark the release source rejected).
    OfflineSkip { peer: PeerName, window_ms: u64 },
    /// Remember a non-sharer refusal until this instant (30-day memory in production settings).
    NonSharerRefusal { peer: PeerName, until: Timestamp },
}
