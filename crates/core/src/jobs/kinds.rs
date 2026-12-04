use domain::{JobPayload, ReleaseId};

/// Scheduling facts about a job, fixed at enqueue time and stored on its row so the claim query needs no
/// Rust callbacks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct JobMeta {
    /// One of `SLOT_GROUPS`: jobs in a group share its concurrent runs.
    pub(super) slot_group: &'static str,
    /// Jobs sharing a key never run at the same time: one release asks slskd for its files one at a time, and its
    /// tag writer and cover pass take the same release-files lock so neither rewrites a file under the other.
    pub(super) serial_key: Option<String>,
    /// Enqueuing work that is already queued or running is a no-op. Intent that changes while a copy runs is
    /// not lost: the job reports its result through `handle`, which decides against the state at that time.
    /// (A queued-only key would let a retried run collide with a newer queued copy.)
    pub(super) dedupe_key: Option<String>,
    pub(super) max_attempts: u32,
}

const DISCOGS: &str = "discogs";
const SEARCH: &str = "search";
const TRANSFER: &str = "transfer";
const FILE: &str = "file";

#[derive(Debug, Clone, Copy)]
pub(super) struct SlotGroup {
    pub(super) name: &'static str,
    /// Concurrent runs.
    pub(super) limit: u32,
    /// Waits while the engine is not ready, rather than failing against a slskd that isn't there.
    pub(super) needs_engine: bool,
    /// Non-user runs wait for the automation window (S11). Discogs work does not: a sync is housekeeping, not
    /// automation, and holding it would leave the library stale all day.
    pub(super) scheduled: bool,
}

/// Two searches run at once on slskd; Discogs allows 60 requests a minute, which one run at a time with the
/// client's pacing respects. Cover art does not need the engine, so it keeps running if slskd is down. Read by the
/// claim query, so a change here applies to rows already queued.
pub(super) const SLOT_GROUPS: [SlotGroup; 4] = [
    SlotGroup {
        name: DISCOGS,
        limit: 1,
        needs_engine: false,
        scheduled: false,
    },
    SlotGroup {
        name: SEARCH,
        limit: 2,
        needs_engine: true,
        scheduled: true,
    },
    SlotGroup {
        name: TRANSFER,
        limit: 4,
        needs_engine: true,
        scheduled: true,
    },
    SlotGroup {
        name: FILE,
        limit: 2,
        needs_engine: false,
        scheduled: false,
    },
];

/// The release whose search activity reads differently while this job waits or runs.
pub(super) fn shown_on(payload: &JobPayload) -> Option<ReleaseId> {
    match payload {
        JobPayload::ReleaseSearch { release }
        | JobPayload::TrackSearch { release, .. }
        | JobPayload::CancelTransfers { release, .. }
        | JobPayload::RequestTransfers { release, .. }
        | JobPayload::CoverArt { release }
        | JobPayload::FileTrack { release, .. } => Some(*release),
        JobPayload::FetchRelease { .. } | JobPayload::DiscogsSync { .. } => None,
    }
}

pub(super) fn meta(payload: &JobPayload) -> JobMeta {
    match payload {
        JobPayload::FetchRelease { release, .. } => JobMeta {
            slot_group: DISCOGS,
            serial_key: None,
            dedupe_key: Some(format!("fetch-release:{}", release.0)),
            max_attempts: 5,
        },
        JobPayload::ReleaseSearch { release } => JobMeta {
            slot_group: SEARCH,
            serial_key: None,
            dedupe_key: Some(format!("release-search:{}", release.0)),
            max_attempts: 5,
        },
        JobPayload::TrackSearch { release, track } => JobMeta {
            slot_group: SEARCH,
            serial_key: None,
            dedupe_key: Some(format!("track-search:{}:{}", release.0, track.0)),
            max_attempts: 5,
        },
        JobPayload::CancelTransfers { release, .. } => JobMeta {
            slot_group: TRANSFER,
            serial_key: Some(format!("transfers:{}", release.0)),
            dedupe_key: None,
            max_attempts: 5,
        },
        JobPayload::RequestTransfers {
            release,
            transfer,
            peer,
            ..
        } => JobMeta {
            slot_group: TRANSFER,
            // slskd rate-limits enqueue calls; one release's files ask for a batch one at a time instead of eight
            // at once, which otherwise comes back "slow down" and retries the whole set.
            serial_key: Some(format!("request-transfers:{}", release.0)),
            dedupe_key: Some(format!("request-transfer:{}:{}", transfer.0, peer.0)),
            max_attempts: 5,
        },
        JobPayload::CoverArt { release } => JobMeta {
            slot_group: FILE,
            // A folder pass reads and rewrites every file in the folder, so it shares the release's file lock
            // with `FileTrack`: a pass never lands on a file another job is still tagging.
            serial_key: Some(format!("release-files:{}", release.0)),
            dedupe_key: Some(format!("cover-art:{}", release.0)),
            max_attempts: 3,
        },
        JobPayload::FileTrack {
            release, transfer, ..
        } => JobMeta {
            slot_group: TRANSFER,
            // One release's files are tagged one at a time (the same lock the cover pass takes), so a cover pass
            // that runs between two filings cannot race the tag writer.
            serial_key: Some(format!("release-files:{}", release.0)),
            dedupe_key: Some(format!("file-track:{}", transfer.0)),
            max_attempts: 5,
        },
        // Separate keys: a full sync asked for while an incremental one is queued must not be swallowed by it.
        JobPayload::DiscogsSync { full } => JobMeta {
            slot_group: DISCOGS,
            serial_key: None,
            dedupe_key: Some(
                if *full {
                    "discogs-sync:full"
                } else {
                    "discogs-sync:incremental"
                }
                .to_owned(),
            ),
            max_attempts: 5,
        },
    }
}

#[cfg(test)]
mod tests {
    use domain::DiscogsId;

    use super::*;

    #[test]
    fn every_job_kind_belongs_to_a_slot_group() {
        let payloads = [
            JobPayload::FetchRelease {
                release: ReleaseId(1),
                discogs: DiscogsId(1),
            },
            JobPayload::ReleaseSearch {
                release: ReleaseId(1),
            },
            JobPayload::TrackSearch {
                release: ReleaseId(1),
                track: "A1".into(),
            },
            JobPayload::CancelTransfers {
                release: ReleaseId(1),
                transfers: Vec::new(),
            },
            JobPayload::RequestTransfers {
                release: ReleaseId(1),
                transfer: domain::TransferId("t1".into()),
                peer: domain::PeerName("peer".into()),
                remote_path: String::new(),
                size: 0,
            },
            JobPayload::FileTrack {
                release: ReleaseId(1),
                transfer: domain::TransferId("t1".into()),
                position: "1".into(),
                remote_path: String::new(),
            },
            JobPayload::CoverArt {
                release: ReleaseId(1),
            },
            JobPayload::DiscogsSync { full: true },
        ];
        for payload in &payloads {
            let group = meta(payload).slot_group;
            assert!(
                SLOT_GROUPS.iter().any(|slot| slot.name == group),
                "{payload:?} uses unknown slot group {group}"
            );
        }
    }

    #[test]
    fn the_cover_pass_and_filing_share_one_release_lock() {
        let file = JobPayload::FileTrack {
            release: ReleaseId(7),
            transfer: domain::TransferId("t1".into()),
            position: "1".into(),
            remote_path: String::new(),
        };
        let cover = JobPayload::CoverArt {
            release: ReleaseId(7),
        };
        assert_eq!(
            meta(&file).serial_key,
            Some("release-files:7".to_owned()),
            "a cover pass reads and rewrites every file: it must wait for the release's tag writer"
        );
        assert_eq!(meta(&file).serial_key, meta(&cover).serial_key);
        assert_ne!(
            meta(&cover).serial_key,
            meta(&JobPayload::CoverArt {
                release: ReleaseId(8)
            })
            .serial_key
        );
    }
}
