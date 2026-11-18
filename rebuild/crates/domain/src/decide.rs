use std::collections::HashSet;

use crate::acquire::{
    download_best, download_best_anyway, download_tracks, queue_mix, track_filed, transfer_observed,
};
use crate::decision::{Context, Decision, History, JobPayload, Rejected};
use crate::hunting::{
    retries_exhausted, search_finished, search_jobs, search_track_now, stop_hunt,
};
use crate::input::{FetchedRelease, Input, ListedRelease};
use crate::release::{HuntState, Release, Scope, Track, TrackOutcome};
use crate::source::FoundBy;
use crate::values::{DiscogsId, Position};

/// All acquisition rules. Pure: the same release, input and context always give the same decision.
pub fn decide(release: &Release, input: Input, ctx: &Context) -> Result<Decision, Rejected> {
    let decision = match input {
        Input::ReleaseListed(listed) => list(release, &listed),
        Input::ReleaseFetched(fetched) => fetch(release, &fetched),
        Input::SetTrackWanted { position, wanted } => set_track_wanted(release, &position, wanted),
        Input::HuntRelease => hunt(release, ctx),
        Input::StopHunt => Ok(stop_hunt(release)),
        Input::SearchFinished(finished) => Ok(search_finished(release, &finished, ctx)),
        Input::SearchTrackNow { position } => search_track_now(release, &position),
        Input::ManualRelease(fetched) => manual_release(release, &fetched),
        Input::RetriesExhausted { position } => retries_exhausted(release, &position),
        Input::DownloadBest => download_best(release, ctx),
        Input::DownloadBestAnyway => download_best_anyway(release, ctx),
        Input::DownloadTracks { positions } => download_tracks(release, &positions, ctx),
        Input::QueueMix { picks } => queue_mix(release, &picks, ctx),
        Input::TransferObserved { transfer, state } => {
            transfer_observed(release, &transfer, &state, ctx)
        }
        Input::TrackFiled {
            transfer,
            position,
            file,
            album_folder,
        } => track_filed(release, &transfer, &position, file, &album_folder),
    }?;
    let decision = end_hunt_when_nothing_is_missing(decision);
    debug_assert_eq!(decision.release.check_invariants(), Ok(()));
    Ok(decision)
}

impl Scope {
    /// Owning a release outranks wanting it; any Discogs scope replaces a manual "Other". A release never
    /// leaves the collection through sync: removals from Discogs are not tracked (S10 was dropped).
    fn merge(self, incoming: Self) -> Self {
        match (self, incoming) {
            (Self::Collection, _) | (_, Self::Collection) => Self::Collection,
            (Self::Wantlist, _) | (_, Self::Wantlist) => Self::Wantlist,
            (Self::Other, Self::Other) => Self::Other,
        }
    }
}

/// Hunting is only meaningful while a wanted track is missing; filing or unticking the last one ends it, so a
/// later re-tick or resync can start a new hunt.
fn end_hunt_when_nothing_is_missing(mut decision: Decision) -> Decision {
    if decision.release.is_hunting() && decision.release.wanted_missing().next().is_none() {
        decision.release.hunt = HuntState::NotHunted;
        decision.withdraw.extend(search_jobs(&decision.release));
        decision.history.push(History::HuntEnded);
    }
    decision
}

fn check_discogs(release: &Release, incoming: DiscogsId) -> Result<(), Rejected> {
    match release.discogs {
        Some(linked) if linked != incoming => Err(Rejected::DiscogsMismatch {
            expected: linked,
            got: incoming,
        }),
        Some(_) | None => Ok(()),
    }
}

fn check_tracklist(fetched: &FetchedRelease) -> Result<(), Rejected> {
    let mut seen = HashSet::new();
    for track in &fetched.tracks {
        if track.position.0.trim().is_empty() {
            return Err(Rejected::BlankPosition);
        }
        if !seen.insert(&track.position) {
            return Err(Rejected::DuplicatePosition(track.position.clone()));
        }
    }
    Ok(())
}

/// A collection or wantlist page names the release. Until its tracklist arrives, every listing asks for it again:
/// the queue keeps one copy, and launch queues again the fetches that ran out of attempts.
fn list(release: &Release, listed: &ListedRelease) -> Result<Decision, Rejected> {
    check_discogs(release, listed.discogs)?;

    let mut next = release.clone();
    next.discogs = Some(listed.discogs);
    // List pages and release pages describe the same release slightly differently (cover sizes, for one). Once
    // fetched, the release page wins; a full sync refetches it, which is how Discogs edits arrive.
    if !release.tracklist_fetched {
        next.catalog.clone_from(&listed.catalog);
    }
    next.scope = release.scope.merge(listed.scope);
    if next.scope == listed.scope && listed.added_at.is_some() {
        // A collection can hold several copies of one release, each with its own date: the newest wins, so a sync
        // doesn't flip between them.
        let same_list = release.discogs.is_some() && release.scope == listed.scope;
        next.added_at = if same_list {
            release.added_at.max(listed.added_at)
        } else {
            listed.added_at
        };
    }

    let mut history = Vec::new();
    if release.discogs.is_none() || next.scope != release.scope {
        history.push(History::Listed { scope: next.scope });
    } else if next.catalog != release.catalog || next.added_at != release.added_at {
        history.push(History::CatalogChanged);
    }
    let jobs = if next.tracklist_fetched {
        Vec::new()
    } else {
        vec![JobPayload::FetchRelease {
            release: release.id,
            discogs: listed.discogs,
        }]
    };
    Ok(Decision {
        release: next,
        jobs,
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history,
    })
}

/// Discogs is the source of truth for metadata and the tracklist. Intent and outcome of known tracks are kept;
/// a track Discogs dropped is removed unless it is filed or still transferring. On the first fetch every track is
/// new, so every track is wanted (P5).
fn fetch(release: &Release, fetched: &FetchedRelease) -> Result<Decision, Rejected> {
    check_discogs(release, fetched.discogs)?;
    check_tracklist(fetched)?;

    let mut next = release.clone();
    next.discogs = Some(fetched.discogs);
    next.catalog.clone_from(&fetched.catalog);
    next.tracklist_fetched = true;

    let mut added = Vec::new();
    let mut tracks = Vec::with_capacity(fetched.tracks.len());
    for incoming in &fetched.tracks {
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
                outcome: TrackOutcome::Missing,
                query_memory: None,
                hunt: None,
                retry: None,
            });
        }
    }

    let mut removed = Vec::new();
    for track in &release.tracks {
        if fetched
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
    next.sources.retain(|source| match &source.found_by {
        FoundBy::TrackSearch(position) => !removed.contains(position),
        FoundBy::ReleaseSearch => true,
    });

    let mut history = Vec::new();
    if !release.tracklist_fetched || next.tracks != release.tracks {
        history.push(History::TracklistFetched { added, removed });
    }
    if next.catalog != release.catalog {
        history.push(History::CatalogChanged);
    }
    Ok(Decision {
        release: next,
        jobs: Vec::new(),

        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history,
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
            // An unticked track is never searched, so it stops waiting too (P8).
            track.hunt = None;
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
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history: vec![History::TrackWantedChanged {
            position: position.clone(),
            wanted,
        }],
    })
}

/// Manual search picked a release (P6): it becomes an "Other" release with every track wanted and fetched. Listing
/// it through `list` first means a release the library already holds is recognised rather than duplicated, which is
/// how "Not the release you meant?" can also re-pick an existing one (story 13.3).
fn manual_release(release: &Release, fetched: &FetchedRelease) -> Result<Decision, Rejected> {
    // A brand-new release arrives as `Release::empty`, which is the scope `Other`. Anything else is a re-pick: it
    // keeps the scope it already had (an owned release stays owned).
    let mut next = release.clone();
    if release.discogs.is_none() && release.tracks.is_empty() {
        next.scope = Scope::Other;
    }

    check_tracklist(fetched)?;
    let mut added = Vec::new();
    let mut tracks = Vec::with_capacity(fetched.tracks.len());
    for incoming in &fetched.tracks {
        if let Some(existing) = next.track(&incoming.position) {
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
                outcome: TrackOutcome::Missing,
                query_memory: None,
                hunt: None,
                retry: None,
            });
        }
    }

    let mut history = Vec::new();
    let catalog_changed = next.catalog != fetched.catalog;
    next.discogs = Some(fetched.discogs);
    next.catalog.clone_from(&fetched.catalog);
    next.tracklist_fetched = true;
    next.tracks = tracks;
    if !added.is_empty() || !release.tracklist_fetched {
        history.push(History::TracklistFetched {
            added,
            removed: Vec::new(),
        });
    }
    if catalog_changed {
        history.push(History::CatalogChanged);
    }
    // The scope line belongs in the timeline: a manual release says how it arrived.
    if next.scope != release.scope {
        history.push(History::Listed { scope: next.scope });
    }
    Ok(Decision {
        release: next,
        jobs: Vec::new(),
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history,
    })
}

fn hunt(release: &Release, ctx: &Context) -> Result<Decision, Rejected> {
    if release.is_hunting() {
        return Ok(Decision::unchanged(release));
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
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history: vec![History::HuntStarted],
    })
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::builder::ReleaseBuilder;
    use crate::input::FetchedTrack;
    use crate::release::{Catalog, TransferState};
    use crate::values::{FileId, ReleaseId, Timestamp, TransferId};

    fn now_ctx() -> Context {
        Context {
            now: Timestamp(1_000),
            ..Context::default()
        }
    }

    fn catalog(title: &str) -> Catalog {
        Catalog {
            artist: "Artist".into(),
            title: title.into(),
            year: Some(1999),
            genres: vec!["Electronic".into()],
            ..Catalog::default()
        }
    }

    fn listed(scope: Scope) -> ListedRelease {
        ListedRelease {
            discogs: DiscogsId(42),
            scope,
            catalog: catalog("Album"),
            added_at: Some(Timestamp(500)),
        }
    }

    fn fetched(positions: &[&str]) -> FetchedRelease {
        FetchedRelease {
            discogs: DiscogsId(42),
            catalog: catalog("Album"),
            tracks: positions
                .iter()
                .map(|position| FetchedTrack {
                    position: (*position).into(),
                    title: format!("Track {position}"),
                    duration: Some(Duration::from_secs(200)),
                })
                .collect(),
        }
    }

    fn list_input(scope: Scope) -> Input {
        Input::ReleaseListed(Box::new(listed(scope)))
    }

    fn fetch_input(positions: &[&str]) -> Input {
        Input::ReleaseFetched(Box::new(fetched(positions)))
    }

    /// A release as the first listing and fetch leave it.
    fn synced(positions: &[&str]) -> Release {
        let listed = decide(
            &Release::empty(ReleaseId(1)),
            list_input(Scope::Collection),
            &now_ctx(),
        )
        .unwrap();
        decide(&listed.release, fetch_input(positions), &now_ctx())
            .unwrap()
            .release
    }

    /// Every `Input` variant points at the table test that covers it; a new variant doesn't compile until it does.
    fn table_test_for(input: &Input) -> fn() {
        match input {
            Input::ReleaseListed(_) => first_listing_creates_the_release_and_asks_for_its_tracklist,
            Input::ReleaseFetched(_) => {
                fetch_keeps_intent_adds_new_tracks_and_drops_unfiled_removed_ones
            }
            Input::SetTrackWanted { .. } => untick_cancels_the_tracks_active_transfer,
            Input::HuntRelease => hunt_starts_a_release_search,
            Input::StopHunt => crate::hunting::tests::stop_hunt_withdraws_queued_searches_and_keeps_sources,
            Input::SearchFinished(_) => {
                crate::hunting::tests::release_search_keeps_clean_sources_and_searches_uncovered_tracks
            }
            Input::SearchTrackNow { .. } => crate::hunting::tests::search_now_skips_the_wait,
            Input::ManualRelease(_) => manual_search_creates_an_other_release_with_every_track_wanted,
            Input::RetriesExhausted { .. } => crate::hunting::tests::exhausted_retries_search_again,
            Input::DownloadBest => crate::acquire::tests::download_best_queues_a_transfer_per_track,
            Input::DownloadBestAnyway => crate::acquire::tests::take_anyway_allows_a_below_floor_source,
            Input::DownloadTracks { .. } => {
                crate::acquire::tests::cherry_pick_queues_only_the_positions_asked
            }
            Input::QueueMix { .. } => crate::acquire::tests::mix_queues_tracks_from_two_peers,
            Input::TransferObserved { .. } => {
                crate::acquire::tests::a_completed_transfer_queues_filing
            }
            Input::TrackFiled { .. } => crate::acquire::tests::filing_marks_the_track,
        }
    }

    #[test]
    fn every_input_variant_has_a_table_test() {
        let inputs = [
            list_input(Scope::Collection),
            fetch_input(&["A1"]),
            Input::SetTrackWanted {
                position: "A1".into(),
                wanted: false,
            },
            Input::HuntRelease,
            Input::StopHunt,
            Input::SearchFinished(Box::new(crate::input::FinishedSearch {
                target: crate::input::SearchTarget::Release,
                query: String::new(),
                typed: false,
                sources: Vec::new(),
            })),
            Input::SearchTrackNow {
                position: "1".into(),
            },
            Input::ManualRelease(Box::new(fetched(&["A1"]))),
            Input::RetriesExhausted {
                position: "1".into(),
            },
            Input::DownloadBest,
            Input::DownloadBestAnyway,
            Input::DownloadTracks {
                positions: vec!["1".into()],
            },
            Input::QueueMix {
                picks: vec![crate::input::MixPick {
                    position: "1".into(),
                    peer: "keeper".into(),
                    remote_path: "Music\\Artist\\Album\\0 Track 1.flac".into(),
                }],
            },
            Input::TransferObserved {
                transfer: "1:1".into(),
                state: TransferState::Completed,
            },
            Input::TrackFiled {
                transfer: "1:1".into(),
                position: "1".into(),
                file: FileId(1),
                album_folder: "/music/library/Artist - Album".into(),
            },
        ];
        for input in &inputs {
            table_test_for(input)();
        }
    }

    #[test]
    fn manual_search_creates_an_other_release_with_every_track_wanted() {
        let d = decide(
            &Release::empty(ReleaseId(1)),
            Input::ManualRelease(Box::new(fetched(&["A1", "A2"]))),
            &now_ctx(),
        )
        .unwrap();

        assert_eq!(
            d.release.scope,
            Scope::Other,
            "a manual release is neither collection nor wantlist"
        );
        assert_eq!(d.release.discogs, Some(DiscogsId(42)));
        assert!(d.release.tracklist_fetched);
        assert_eq!(d.release.tracks.len(), 2, "every track arrives, wanted");
        assert!(
            d.release.tracks.iter().all(|track| track.wanted),
            "a manual release is wanted in full until the user unticks"
        );
        assert!(
            d.jobs.is_empty(),
            "the tracklist came with the pick, so nothing to fetch"
        );
        // The release arrives with its tracklist, so the timeline records the tracks and the catalog; it was never
        // listed (it starts as `Other`), which is why there is no `Listed` line here.
        assert_eq!(
            d.history,
            [
                History::TracklistFetched {
                    added: vec!["A1".into(), "A2".into()],
                    removed: Vec::new()
                },
                History::CatalogChanged
            ]
        );
    }

    #[test]
    fn a_manual_release_never_becomes_automatic() {
        let manual = decide(
            &Release::empty(ReleaseId(1)),
            Input::ManualRelease(Box::new(fetched(&["A1"]))),
            &now_ctx(),
        )
        .unwrap()
        .release;

        assert_eq!(manual.scope, Scope::Other);
        assert!(
            !matches!(manual.scope, Scope::Collection | Scope::Wantlist),
            "an Other release is outside every automatic scope"
        );
    }

    #[test]
    fn re_picking_a_release_keeps_what_is_already_filed() {
        let fetched_first = decide(
            &Release::empty(ReleaseId(1)),
            fetch_input(&["A1", "A2"]),
            &now_ctx(),
        )
        .unwrap()
        .release;
        let mut owned = fetched_first;
        owned.scope = Scope::Collection;
        owned.tracks[0].outcome = TrackOutcome::Filed { file: FileId(1) };

        let repicked = decide(
            &owned,
            Input::ManualRelease(Box::new(fetched(&["A1", "A2", "A3"]))),
            &now_ctx(),
        )
        .unwrap()
        .release;

        assert_eq!(
            repicked.scope,
            Scope::Collection,
            "an owned release stays owned when it is picked again"
        );
        assert!(
            repicked.tracks[0].outcome.is_filed(),
            "re-picking never unfiles a track"
        );
        assert_eq!(repicked.tracks.len(), 3, "the new pressing's third track");
        assert!(repicked.tracks[2].wanted);
    }

    #[test]
    fn first_listing_creates_the_release_and_asks_for_its_tracklist() {
        let d = decide(
            &Release::empty(ReleaseId(1)),
            list_input(Scope::Wantlist),
            &now_ctx(),
        )
        .unwrap();
        assert_eq!(d.release.discogs, Some(DiscogsId(42)));
        assert_eq!(d.release.catalog, catalog("Album"));
        assert_eq!(d.release.scope, Scope::Wantlist);
        assert_eq!(d.release.added_at, Some(Timestamp(500)));
        assert!(!d.release.tracklist_fetched);
        assert_eq!(
            d.history,
            [History::Listed {
                scope: Scope::Wantlist
            }]
        );
        assert_eq!(
            d.jobs,
            [JobPayload::FetchRelease {
                release: ReleaseId(1),
                discogs: DiscogsId(42),
            }]
        );
    }

    #[test]
    fn listing_again_before_the_fetch_asks_again_without_a_change() {
        let first = decide(
            &Release::empty(ReleaseId(1)),
            list_input(Scope::Collection),
            &now_ctx(),
        )
        .unwrap();
        let again = decide(&first.release, list_input(Scope::Collection), &now_ctx()).unwrap();
        assert_eq!(again.release, first.release);
        assert!(again.history.is_empty());
        assert_eq!(again.jobs, first.jobs);
    }

    #[test]
    fn listing_a_fetched_release_with_nothing_new_is_a_noop() {
        let release = synced(&["A1"]);
        let d = decide(&release, list_input(Scope::Collection), &now_ctx()).unwrap();
        assert!(d.is_noop(&release));
    }

    #[test]
    fn listing_before_the_fetch_takes_new_metadata() {
        let first = decide(
            &Release::empty(ReleaseId(1)),
            list_input(Scope::Collection),
            &now_ctx(),
        )
        .unwrap();
        let mut renamed = listed(Scope::Collection);
        renamed.catalog = catalog("Album (Remastered)");
        let d = decide(
            &first.release,
            Input::ReleaseListed(Box::new(renamed)),
            &now_ctx(),
        )
        .unwrap();
        assert_eq!(d.release.catalog.title, "Album (Remastered)");
        assert_eq!(d.history, [History::CatalogChanged]);
    }

    #[test]
    fn listing_after_the_fetch_keeps_the_fetched_metadata() {
        let release = synced(&["A1"]);
        let mut renamed = listed(Scope::Collection);
        renamed.catalog = catalog("Album (Remastered)");
        let d = decide(
            &release,
            Input::ReleaseListed(Box::new(renamed)),
            &now_ctx(),
        )
        .unwrap();
        assert!(d.is_noop(&release));
    }

    #[test]
    fn a_new_date_added_is_recorded() {
        let release = synced(&["A1"]);
        let mut readded = listed(Scope::Collection);
        readded.added_at = Some(Timestamp(800));
        let d = decide(
            &release,
            Input::ReleaseListed(Box::new(readded)),
            &now_ctx(),
        )
        .unwrap();
        assert_eq!(d.release.added_at, Some(Timestamp(800)));
        assert_eq!(d.history, [History::CatalogChanged]);
        assert!(d.jobs.is_empty());
    }

    #[test]
    fn the_wantlist_never_downgrades_a_collection_release_or_its_date() {
        let release = synced(&["A1"]);
        let mut wanted = listed(Scope::Wantlist);
        wanted.added_at = Some(Timestamp(900));
        let d = decide(&release, Input::ReleaseListed(Box::new(wanted)), &now_ctx()).unwrap();
        assert_eq!(d.release.scope, Scope::Collection);
        assert_eq!(d.release.added_at, Some(Timestamp(500)));
        assert!(d.is_noop(&release));
    }

    #[test]
    fn buying_a_wanted_release_moves_it_to_the_collection() {
        let wanted = decide(
            &Release::empty(ReleaseId(1)),
            list_input(Scope::Wantlist),
            &now_ctx(),
        )
        .unwrap()
        .release;
        let mut bought = listed(Scope::Collection);
        bought.added_at = Some(Timestamp(800));
        let d = decide(&wanted, Input::ReleaseListed(Box::new(bought)), &now_ctx()).unwrap();
        assert_eq!(d.release.scope, Scope::Collection);
        assert_eq!(d.release.added_at, Some(Timestamp(800)));
        assert_eq!(
            d.history,
            [History::Listed {
                scope: Scope::Collection
            }]
        );
    }

    #[test]
    fn first_fetch_wants_every_track() {
        let listed = decide(
            &Release::empty(ReleaseId(1)),
            list_input(Scope::Collection),
            &now_ctx(),
        )
        .unwrap()
        .release;
        let d = decide(&listed, fetch_input(&["A1", "A2", "B1"]), &now_ctx()).unwrap();
        assert!(d.release.tracklist_fetched);
        assert!(d.release.tracks.iter().all(|track| track.wanted));
        assert_eq!(d.release.wanted_missing().count(), 3);
        assert_eq!(d.release.hunt, HuntState::NotHunted);
        assert_eq!(
            d.history,
            [History::TracklistFetched {
                added: vec!["A1".into(), "A2".into(), "B1".into()],
                removed: Vec::new(),
            }]
        );
        assert!(d.jobs.is_empty());
    }

    #[test]
    fn a_release_discogs_lists_no_tracks_for_is_still_fetched() {
        let listed = decide(
            &Release::empty(ReleaseId(1)),
            list_input(Scope::Collection),
            &now_ctx(),
        )
        .unwrap()
        .release;
        let d = decide(&listed, fetch_input(&[]), &now_ctx()).unwrap();
        assert!(d.release.tracklist_fetched);
        assert_eq!(
            d.history,
            [History::TracklistFetched {
                added: Vec::new(),
                removed: Vec::new(),
            }]
        );
        let relisted = decide(&d.release, list_input(Scope::Collection), &now_ctx()).unwrap();
        assert!(relisted.is_noop(&d.release));
    }

    #[test]
    fn fetch_keeps_intent_adds_new_tracks_and_drops_unfiled_removed_ones() {
        let release = ReleaseBuilder::new(ReleaseId(1))
            .discogs(DiscogsId(42))
            .tracks(&["A1", "A2", "A3", "A4"])
            .unwanted("A1")
            .filed("A3", FileId(7))
            .build()
            .unwrap();

        let d = decide(&release, fetch_input(&["A1", "A2", "B1"]), &now_ctx()).unwrap();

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
            [
                History::TracklistFetched {
                    added: vec!["B1".into()],
                    removed: vec!["A4".into()],
                },
                History::CatalogChanged,
            ]
        );
        assert!(d.jobs.is_empty());
    }

    #[test]
    fn identical_fetch_is_a_noop() {
        let release = synced(&["A1", "A2"]);
        let d = decide(&release, fetch_input(&["A1", "A2"]), &now_ctx()).unwrap();
        assert!(d.is_noop(&release));
    }

    #[test]
    fn input_from_another_discogs_release_is_rejected() {
        let release = synced(&["A1"]);
        let mismatch = Err(Rejected::DiscogsMismatch {
            expected: DiscogsId(42),
            got: DiscogsId(99),
        });
        let mut other_listing = listed(Scope::Collection);
        other_listing.discogs = DiscogsId(99);
        assert_eq!(
            decide(
                &release,
                Input::ReleaseListed(Box::new(other_listing)),
                &now_ctx()
            ),
            mismatch
        );
        let mut other_fetch = fetched(&["A1"]);
        other_fetch.discogs = DiscogsId(99);
        assert_eq!(
            decide(
                &release,
                Input::ReleaseFetched(Box::new(other_fetch)),
                &now_ctx()
            ),
            mismatch
        );
    }

    #[test]
    fn tracklists_with_duplicate_or_blank_positions_are_rejected() {
        let release = synced(&[]);
        let cases = [
            (&["A1", "A1"][..], Rejected::DuplicatePosition("A1".into())),
            (&["A1", ""][..], Rejected::BlankPosition),
            (&["A1", "  "][..], Rejected::BlankPosition),
        ];
        for (positions, expected) in cases {
            assert_eq!(
                decide(&release, fetch_input(positions), &now_ctx()),
                Err(expected)
            );
        }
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
            &now_ctx(),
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
            &now_ctx(),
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
                &now_ctx(),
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
        let d = decide(&release, Input::HuntRelease, &now_ctx()).unwrap();
        assert_eq!(
            d.release.hunt,
            HuntState::Hunting {
                since: now_ctx().now
            }
        );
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
        let d = decide(&release, Input::HuntRelease, &now_ctx()).unwrap();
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
            decide(&release, Input::HuntRelease, &now_ctx()),
            Err(Rejected::NothingToHunt)
        );
    }

    #[test]
    fn unticking_the_last_missing_track_ends_the_hunt_and_a_retick_can_hunt_again() {
        let release = ReleaseBuilder::new(ReleaseId(3))
            .tracks(&["A1", "A2"])
            .filed("A1", FileId(1))
            .hunting(Timestamp(5))
            .build()
            .unwrap();
        let untick = |wanted| Input::SetTrackWanted {
            position: "A2".into(),
            wanted,
        };

        let ended = decide(&release, untick(false), &now_ctx()).unwrap();
        assert_eq!(ended.release.hunt, HuntState::NotHunted);
        assert_eq!(ended.history.last(), Some(&History::HuntEnded));

        let reticked = decide(&ended.release, untick(true), &now_ctx()).unwrap();
        let hunted = decide(&reticked.release, Input::HuntRelease, &now_ctx()).unwrap();
        assert_eq!(
            hunted.jobs,
            [JobPayload::ReleaseSearch {
                release: ReleaseId(3)
            }]
        );
    }
}
