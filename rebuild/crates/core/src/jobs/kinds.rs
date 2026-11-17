use domain::JobPayload;

/// Scheduling facts about a job, fixed at enqueue time and stored on its row so the claim query needs no
/// Rust callbacks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct JobMeta {
    pub(super) kind: &'static str,
    /// Jobs in one group share `slot_limit` concurrent runs (slskd allows two searches at once).
    pub(super) slot_group: &'static str,
    pub(super) slot_limit: u32,
    /// Jobs sharing a key never run at the same time. Order on slskd, never state correctness.
    pub(super) serial_key: Option<String>,
    /// Enqueuing work that is already queued or running is a no-op.
    pub(super) dedupe_key: Option<String>,
    pub(super) max_attempts: u32,
}

const SEARCH_SLOTS: u32 = 2;
const TRANSFER_SLOTS: u32 = 4;

pub(super) fn meta(payload: &JobPayload) -> JobMeta {
    match payload {
        JobPayload::ReleaseSearch { release } => JobMeta {
            kind: "release_search",
            slot_group: "search",
            slot_limit: SEARCH_SLOTS,
            serial_key: None,
            dedupe_key: Some(format!("release-search:{}", release.0)),
            max_attempts: 5,
        },
        JobPayload::CancelTransfers { release, .. } => JobMeta {
            kind: "cancel_transfers",
            slot_group: "transfer",
            slot_limit: TRANSFER_SLOTS,
            serial_key: Some(format!("transfers:{}", release.0)),
            dedupe_key: None,
            max_attempts: 5,
        },
    }
}
