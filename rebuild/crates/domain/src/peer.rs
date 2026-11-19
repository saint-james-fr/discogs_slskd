//! Cross-release peer memory (offline skips, S4b non-sharer refusals). Written through `Decision.peer_signals`.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

use crate::values::{PeerName, Timestamp};

/// Peers to filter or deprioritize when ranking sources, read fresh for each `decide`.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct PeerFilters {
    /// Offline skips with time still to run (accrued only while the app runs).
    pub offline_skipped: HashSet<PeerName>,
    /// Peers that refuse non-sharers (S4b); ranked after every other source at the same tier.
    pub non_sharer: HashSet<PeerName>,
    /// How many times each peer let a queued transfer expire (S7). A peer that burns its queue ranks below one that
    /// does not, so a reliable peer is offered first instead of the user waiting again for the same disappointment.
    pub queue_burns: HashMap<PeerName, u32>,
}

impl PeerFilters {
    /// The reputation tier a peer sits in: 0 for a peer with no record of burning a queue, then one tier per burn, up
    /// to three. A ladder rather than the raw count so one unlucky day does not bury a peer forever, and any record at
    /// all puts it behind a peer with none, which is the whole point (S7).
    #[must_use]
    pub fn reputation_tier(&self, peer: &PeerName) -> u32 {
        self.queue_burns.get(peer).copied().unwrap_or(0).min(3)
    }

    /// True when this peer has ever burned a queue, for the UI to explain the tone it gives the name.
    #[must_use]
    pub fn has_history(&self, peer: &PeerName) -> bool {
        self.queue_burns.get(peer).is_some_and(|burns| *burns > 0)
    }
}

/// Side effects on peer rows, committed with the release decision.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PeerSignal {
    /// Start an offline skip window (R5: do not mark the release source rejected).
    OfflineSkip { peer: PeerName, window_ms: u64 },
    /// Remember a non-sharer refusal until this instant (30-day memory in production settings).
    NonSharerRefusal { peer: PeerName, until: Timestamp },
    /// A transfer waited past the queue limit at this peer and moved on (S7, row 9.2). Counted, not timed: the record
    /// is what ranks the peer lower next time, and it does not expire.
    QueueExpired { peer: PeerName },
}
