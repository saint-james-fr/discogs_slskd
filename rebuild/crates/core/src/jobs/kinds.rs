use domain::JobPayload;

/// Scheduling facts about a job, fixed at enqueue time and stored on its row so the claim query needs no
/// Rust callbacks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct JobMeta {
    /// One of `SLOT_GROUPS`: jobs in a group share its concurrent runs.
    pub(super) slot_group: &'static str,
    /// Jobs sharing a key never run at the same time. Order on slskd, never state correctness.
    pub(super) serial_key: Option<String>,
    /// Enqueuing work that is already queued or running is a no-op. Intent that changes while a copy runs is
    /// not lost: the job reports its result through `handle`, which decides against the state at that time.
    /// (A queued-only key would let a retried run collide with a newer queued copy.)
    pub(super) dedupe_key: Option<String>,
    pub(super) max_attempts: u32,
}

const SEARCH: &str = "search";
const TRANSFER: &str = "transfer";

/// Concurrent runs per slot group (slskd allows two searches at once). Read by the claim query, so a change
/// here applies to rows already queued.
pub(super) const SLOT_GROUPS: [(&str, u32); 2] = [(SEARCH, 2), (TRANSFER, 4)];

pub(super) fn meta(payload: &JobPayload) -> JobMeta {
    match payload {
        JobPayload::ReleaseSearch { release } => JobMeta {
            slot_group: SEARCH,
            serial_key: None,
            dedupe_key: Some(format!("release-search:{}", release.0)),
            max_attempts: 5,
        },
        JobPayload::CancelTransfers { release, .. } => JobMeta {
            slot_group: TRANSFER,
            serial_key: Some(format!("transfers:{}", release.0)),
            dedupe_key: None,
            max_attempts: 5,
        },
    }
}

#[cfg(test)]
mod tests {
    use domain::ReleaseId;

    use super::*;

    #[test]
    fn every_job_kind_belongs_to_a_slot_group() {
        let payloads = [
            JobPayload::ReleaseSearch {
                release: ReleaseId(1),
            },
            JobPayload::CancelTransfers {
                release: ReleaseId(1),
                transfers: Vec::new(),
            },
        ];
        for payload in &payloads {
            let group = meta(payload).slot_group;
            assert!(
                SLOT_GROUPS.iter().any(|(name, _)| *name == group),
                "{payload:?} uses unknown slot group {group}"
            );
        }
    }
}
