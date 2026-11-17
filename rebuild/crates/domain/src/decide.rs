use crate::decision::{Context, Decision, History, JobPayload, Rejected};
use crate::input::{Input, SyncedRelease};
use crate::release::{HuntState, Release, Scope, Track, TrackOutcome};
use crate::values::{Position, ReleaseId};

/// All acquisition rules. Pure: the same release, input and context always give the same decision.
pub fn decide(release: &Release, input: Input, ctx: &Context) -> Result<Decision, Rejected> {
    match input {
        Input::ReleaseSynced(synced) => sync(release, &synced),
        Input::SetTrackWanted { position, wanted } => set_track_wanted(release, &position, wanted),
        Input::HuntRelease => hunt(release, ctx),
    }
}

impl Release {
    /// A release seen for the first time: every track wanted (P5), nothing hunted yet.
    pub fn from_sync(id: ReleaseId, synced: &SyncedRelease) -> Self {
        Self {
            id,
            discogs: Some(synced.discogs),
            artist: synced.artist.clone(),
            title: synced.title.clone(),
            scope: synced.scope,
            hunt: HuntState::NotHunted,
            tracks: synced
                .tracks
                .iter()
                .map(|track| Track {
                    position: track.position.clone(),
                    title: track.title.clone(),
                    duration: track.duration,
                    wanted: true,
                    outcome: TrackOutcome::missing(),
                })
                .collect(),
            transfers: Vec::new(),
        }
    }
}

impl Scope {
    /// Owning a release outranks wanting it; any Discogs scope replaces a manual "Other".
    fn merge(self, incoming: Self) -> Self {
        match (self, incoming) {
            (Self::Collection, _) | (_, Self::Collection) => Self::Collection,
            (Self::Wantlist, _) | (_, Self::Wantlist) => Self::Wantlist,
            (Self::Other, Self::Other) => Self::Other,
        }
    }
}

/// Discogs is the source of truth for metadata and the tracklist. Intent and outcome of known tracks are kept;
/// a track Discogs dropped is removed unless it is filed or still transferring.
fn sync(release: &Release, synced: &SyncedRelease) -> Result<Decision, Rejected> {
    if release
        .discogs
        .is_some_and(|linked| linked != synced.discogs)
    {
        return Err(Rejected::DiscogsMismatch {
            expected: release.discogs,
            got: synced.discogs,
        });
    }

    let mut next = release.clone();
    next.discogs = Some(synced.discogs);
    next.artist.clone_from(&synced.artist);
    next.title.clone_from(&synced.title);
    next.scope = release.scope.merge(synced.scope);

    let mut added = Vec::new();
    let mut tracks = Vec::with_capacity(synced.tracks.len());
    for incoming in &synced.tracks {
        if let Some(existing) = release.track(&incoming.position) {
            tracks.push(Track {
                title: incoming.title.clone(),
                duration: incoming.duration,
                ..existing.clone()
            });
        } else {
            added.push(incoming.position.clone());
            tracks.push(Track {
                position: incoming.position.clone(),
                title: incoming.title.clone(),
                duration: incoming.duration,
                wanted: true,
                outcome: TrackOutcome::missing(),
            });
        }
    }

    let mut removed = Vec::new();
    for track in &release.tracks {
        if synced
            .tracks
            .iter()
            .any(|incoming| incoming.position == track.position)
        {
            continue;
        }
        let transferring = release
            .active_transfers_for(&track.position)
            .next()
            .is_some();
        if track.outcome.is_filed() || transferring {
            tracks.push(track.clone());
        } else {
            removed.push(track.position.clone());
        }
    }
    next.tracks = tracks;
    next.transfers
        .retain(|transfer| !removed.contains(&transfer.track));

    if next == *release {
        return Ok(Decision::unchanged(release));
    }
    Ok(Decision {
        release: next,
        jobs: Vec::new(),
        history: vec![History::Synced { added, removed }],
    })
}

fn set_track_wanted(
    release: &Release,
    position: &Position,
    wanted: bool,
) -> Result<Decision, Rejected> {
    let Some(track) = release.track(position) else {
        return Err(Rejected::UnknownTrack(position.clone()));
    };
    if track.wanted == wanted {
        return Ok(Decision::unchanged(release));
    }

    let mut next = release.clone();
    for track in &mut next.tracks {
        if &track.position == position {
            track.wanted = wanted;
        }
    }

    let mut jobs = Vec::new();
    if !wanted {
        let active: Vec<_> = release
            .active_transfers_for(position)
            .map(|transfer| transfer.id.clone())
            .collect();
        if !active.is_empty() {
            jobs.push(JobPayload::CancelTransfers {
                release: release.id,
                transfers: active,
            });
        }
    }

    Ok(Decision {
        release: next,
        jobs,
        history: vec![History::TrackWantedChanged {
            position: position.clone(),
            wanted,
        }],
    })
}

fn hunt(release: &Release, ctx: &Context) -> Result<Decision, Rejected> {
    match release.hunt {
        HuntState::Hunting { .. } => return Ok(Decision::unchanged(release)),
        HuntState::NotHunted => {}
    }
    if release.wanted_missing().next().is_none() {
        return Err(Rejected::NothingToHunt);
    }

    let mut next = release.clone();
    next.hunt = HuntState::Hunting { since: ctx.now };
    Ok(Decision {
        release: next,
        jobs: vec![JobPayload::ReleaseSearch {
            release: release.id,
        }],
        history: vec![History::HuntStarted],
    })
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::builder::ReleaseBuilder;
    use crate::input::SyncedTrack;
    use crate::release::TransferState;
    use crate::values::{DiscogsId, FileId, Timestamp, TransferId};

    const NOW: Context = Context {
        now: Timestamp(1_000),
    };

    fn synced(positions: &[&str]) -> SyncedRelease {
        SyncedRelease {
            discogs: DiscogsId(42),
            artist: "Artist".into(),
            title: "Album".into(),
            scope: Scope::Collection,
            tracks: positions
                .iter()
                .map(|position| SyncedTrack {
                    position: (*position).into(),
                    title: format!("Track {position}"),
                    duration: Some(Duration::from_secs(200)),
                })
                .collect(),
        }
    }

    /// Every `Input` variant points at the table test that covers it; a new variant doesn't compile until it does.
    fn table_test_for(input: &Input) -> fn() {
        match input {
            Input::ReleaseSynced(_) => {
                sync_keeps_intent_adds_new_tracks_and_drops_unfiled_removed_ones
            }
            Input::SetTrackWanted { .. } => untick_cancels_the_tracks_active_transfer,
            Input::HuntRelease => hunt_starts_a_release_search,
        }
    }

    #[test]
    fn every_input_variant_has_a_table_test() {
        let inputs = [
            Input::ReleaseSynced(Box::new(synced(&["A1"]))),
            Input::SetTrackWanted {
                position: "A1".into(),
                wanted: false,
            },
            Input::HuntRelease,
        ];
        for input in &inputs {
            table_test_for(input)();
        }
    }

    #[test]
    fn first_sync_wants_every_track() {
        let release = Release::from_sync(ReleaseId(1), &synced(&["A1", "A2", "B1"]));
        assert!(release.tracks.iter().all(|track| track.wanted));
        assert_eq!(release.wanted_missing().count(), 3);
        assert_eq!(release.hunt, HuntState::NotHunted);
    }

    #[test]
    fn sync_keeps_intent_adds_new_tracks_and_drops_unfiled_removed_ones() {
        let release = ReleaseBuilder::new(ReleaseId(1))
            .discogs(DiscogsId(42))
            .tracks(&["A1", "A2", "A3", "A4"])
            .unwanted("A1")
            .filed("A3", FileId(7))
            .build()
            .unwrap();

        let d = decide(
            &release,
            Input::ReleaseSynced(Box::new(synced(&["A1", "A2", "B1"]))),
            &NOW,
        )
        .unwrap();

        let positions: Vec<_> = d
            .release
            .tracks
            .iter()
            .map(|t| t.position.0.as_str())
            .collect();
        assert_eq!(positions, ["A1", "A2", "B1", "A3"]);
        assert!(!d.release.track(&"A1".into()).unwrap().wanted);
        assert!(d.release.track(&"B1".into()).unwrap().wanted);
        assert_eq!(
            d.history,
            [History::Synced {
                added: vec!["B1".into()],
                removed: vec!["A4".into()],
            }]
        );
        assert!(d.jobs.is_empty());
    }

    #[test]
    fn identical_sync_is_a_noop() {
        let release = Release::from_sync(ReleaseId(1), &synced(&["A1", "A2"]));
        let d = decide(
            &release,
            Input::ReleaseSynced(Box::new(synced(&["A1", "A2"]))),
            &NOW,
        )
        .unwrap();
        assert!(d.is_noop(&release));
    }

    #[test]
    fn sync_from_another_discogs_release_is_rejected() {
        let release = Release::from_sync(ReleaseId(1), &synced(&["A1"]));
        let mut other = synced(&["A1"]);
        other.discogs = DiscogsId(99);
        assert!(matches!(
            decide(&release, Input::ReleaseSynced(Box::new(other)), &NOW),
            Err(Rejected::DiscogsMismatch { .. })
        ));
    }

    #[test]
    fn wantlist_sync_never_downgrades_a_collection_release() {
        let release = Release::from_sync(ReleaseId(1), &synced(&["A1"]));
        let mut wanted = synced(&["A1"]);
        wanted.scope = Scope::Wantlist;
        let d = decide(&release, Input::ReleaseSynced(Box::new(wanted)), &NOW).unwrap();
        assert_eq!(d.release.scope, Scope::Collection);
    }

    #[test]
    fn untick_cancels_the_tracks_active_transfer() {
        let release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1", "A2"])
            .transfer("t1", "A1", "alice", TransferState::InProgress { bytes: 10 })
            .build()
            .unwrap();

        let d = decide(
            &release,
            Input::SetTrackWanted {
                position: "A1".into(),
                wanted: false,
            },
            &NOW,
        )
        .unwrap();

        assert!(!d.release.track(&"A1".into()).unwrap().wanted);
        assert_eq!(
            d.jobs,
            [JobPayload::CancelTransfers {
                release: ReleaseId(1),
                transfers: vec![TransferId::from("t1")],
            }]
        );
    }

    #[test]
    fn retick_is_recorded_without_jobs() {
        let release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .unwanted("A1")
            .build()
            .unwrap();
        let d = decide(
            &release,
            Input::SetTrackWanted {
                position: "A1".into(),
                wanted: true,
            },
            &NOW,
        )
        .unwrap();
        assert!(d.jobs.is_empty());
        assert_eq!(d.history.len(), 1);
    }

    #[test]
    fn untick_of_unknown_track_is_rejected() {
        let release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .build()
            .unwrap();
        assert_eq!(
            decide(
                &release,
                Input::SetTrackWanted {
                    position: "Z9".into(),
                    wanted: false,
                },
                &NOW,
            ),
            Err(Rejected::UnknownTrack("Z9".into()))
        );
    }

    #[test]
    fn hunt_starts_a_release_search() {
        let release = ReleaseBuilder::new(ReleaseId(3))
            .tracks(&["A1"])
            .build()
            .unwrap();
        let d = decide(&release, Input::HuntRelease, &NOW).unwrap();
        assert_eq!(d.release.hunt, HuntState::Hunting { since: NOW.now });
        assert_eq!(
            d.jobs,
            [JobPayload::ReleaseSearch {
                release: ReleaseId(3)
            }]
        );
        assert_eq!(d.history, [History::HuntStarted]);
    }

    #[test]
    fn hunting_twice_changes_nothing() {
        let release = ReleaseBuilder::new(ReleaseId(3))
            .tracks(&["A1"])
            .hunting(Timestamp(5))
            .build()
            .unwrap();
        let d = decide(&release, Input::HuntRelease, &NOW).unwrap();
        assert!(d.is_noop(&release));
    }

    #[test]
    fn hunt_with_everything_filed_is_rejected() {
        let release = ReleaseBuilder::new(ReleaseId(3))
            .tracks(&["A1"])
            .filed("A1", FileId(1))
            .build()
            .unwrap();
        assert_eq!(
            decide(&release, Input::HuntRelease, &NOW),
            Err(Rejected::NothingToHunt)
        );
    }
}
