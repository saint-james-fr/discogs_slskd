//! What searches change: sources kept after the size check, the query memory, and the track searches a release
//! search leaves behind (P8).

use std::collections::{HashMap, HashSet};

use crate::decision::{Context, Decision, History, JobPayload};
use crate::input::{FinishedSearch, SearchTarget};
use crate::release::{HuntState, Release};
use crate::search::{is_suspect, rank_sources};
use crate::source::{FoundBy, LastSearch, QueryMemory, Source};
use crate::values::{PeerName, Position};

/// Release-search sources kept, one per peer; and track-search sources kept per track.
pub const MAX_SOURCES: usize = 20;
/// A file from another release stands in for a track when its length is this close to Discogs', in seconds…
const LENGTH_TOLERANCE_SECS: u32 = 5;
/// …or this close, in percent, for a long track.
const LENGTH_TOLERANCE_PERCENT: u32 = 3;

/// Every search job that can be queued for the release, to withdraw when the hunt ends.
pub(crate) fn search_jobs(release: &Release) -> Vec<JobPayload> {
    std::iter::once(JobPayload::ReleaseSearch {
        release: release.id,
    })
    .chain(release.tracks.iter().map(|track| JobPayload::TrackSearch {
        release: release.id,
        track: track.position.clone(),
    }))
    .collect()
}

pub(crate) fn stop_hunt(release: &Release) -> Decision {
    if !release.is_hunting() {
        return Decision::unchanged(release);
    }
    let mut next = release.clone();
    next.hunt = HuntState::NotHunted;
    Decision {
        release: next,
        jobs: Vec::new(),
        withdraw: search_jobs(release),
        peer_signals: Vec::new(),
        history: vec![History::HuntStopped],
    }
}

/// A result that arrives after the hunt stopped, or for a track that is no longer wanted and missing, changes
/// nothing: the search ran for a question nobody is asking any more.
pub(crate) fn search_finished(
    release: &Release,
    finished: &FinishedSearch,
    ctx: &Context,
) -> Decision {
    if !release.is_hunting() {
        return Decision::unchanged(release);
    }
    let found_by = match &finished.target {
        SearchTarget::Release => FoundBy::ReleaseSearch,
        SearchTarget::Track(position) => {
            let still_wanted = release
                .wanted_missing()
                .any(|track| &track.position == position);
            if !still_wanted {
                return Decision::unchanged(release);
            }
            FoundBy::TrackSearch(position.clone())
        }
    };

    let mut found = Vec::new();
    let mut hidden = 0_u32;
    for source in &finished.sources {
        let source = Source {
            found_by: found_by.clone(),
            ..source.clone()
        };
        if !fits_track(release, &source) {
            continue;
        }
        if is_suspect(release, &source) {
            hidden += 1;
        } else {
            found.push(source);
        }
    }

    let mut next = release.clone();
    match &found_by {
        FoundBy::ReleaseSearch => {
            next.sources
                .retain(|source| source.found_by != FoundBy::ReleaseSearch);
        }
        FoundBy::TrackSearch(_) => {
            let known = held_paths(&next);
            found.retain(|source| {
                source
                    .files
                    .iter()
                    .all(|file| !known.contains(&(source.peer.clone(), file.path.clone())))
            });
        }
    }
    let found_count = u32::try_from(found.len()).unwrap_or(u32::MAX);
    next.sources.extend(found);
    next.sources = keep_best(&next, ctx);

    if found_count > 0 {
        match &finished.target {
            SearchTarget::Release => {
                next.query_memory = QueryMemory::after_success(
                    release.query_memory.as_ref(),
                    &finished.query,
                    finished.typed,
                );
            }
            SearchTarget::Track(position) => {
                for track in next
                    .tracks
                    .iter_mut()
                    .filter(|track| &track.position == position)
                {
                    track.query_memory = QueryMemory::after_success(
                        track.query_memory.as_ref(),
                        &finished.query,
                        finished.typed,
                    );
                }
            }
        }
    }

    let (track, jobs) = match &finished.target {
        SearchTarget::Release => {
            next.last_search = Some(LastSearch {
                at: ctx.now,
                query: finished.query.clone(),
                found: found_count,
            });
            (None, uncovered_track_searches(&next, ctx))
        }
        SearchTarget::Track(position) => (Some(position.clone()), Vec::new()),
    };
    Decision {
        release: next,
        jobs,
        withdraw: Vec::new(),
        peer_signals: Vec::new(),
        history: vec![History::Searched {
            track,
            query: finished.query.clone(),
            found: found_count,
            hidden,
        }],
    }
}

/// A track search's file can come from any release; it stands in only when its length matches. A file without
/// a length, or a track Discogs gave none, is let through: the size check and the user decide.
fn fits_track(release: &Release, source: &Source) -> bool {
    let FoundBy::TrackSearch(position) = &source.found_by else {
        return true;
    };
    let Some(expected) = release
        .track(position)
        .and_then(|track| track.duration)
        .and_then(|duration| u32::try_from(duration.as_secs()).ok())
        .filter(|duration| *duration > 0)
    else {
        return true;
    };
    let tolerance = LENGTH_TOLERANCE_SECS.max(
        expected
            .saturating_mul(LENGTH_TOLERANCE_PERCENT)
            .saturating_div(100),
    );
    source.files.iter().all(|file| {
        file.length_secs
            .is_none_or(|length| length.abs_diff(expected) <= tolerance)
    })
}

fn held_paths(release: &Release) -> HashSet<(PeerName, String)> {
    release
        .sources
        .iter()
        .flat_map(|source| {
            source
                .files
                .iter()
                .map(|file| (source.peer.clone(), file.path.clone()))
        })
        .collect()
}

/// In acquisition-rank order: the best release-search folder of each peer, at most `MAX_SOURCES` of them, and
/// the best `MAX_SOURCES` track-search files of each track.
fn keep_best(release: &Release, ctx: &Context) -> Vec<Source> {
    let mut peers = HashSet::new();
    let mut per_track: HashMap<&Position, usize> = HashMap::new();
    let mut release_sources = 0;
    let mut kept = Vec::new();
    for ranked in rank_sources(release, ctx.ranking, &ctx.peers) {
        let keep = match &ranked.source.found_by {
            FoundBy::ReleaseSearch => {
                release_sources < MAX_SOURCES && peers.insert(&ranked.source.peer)
            }
            FoundBy::TrackSearch(position) => {
                let count = per_track.entry(position).or_default();
                *count += 1;
                *count <= MAX_SOURCES
            }
        };
        if keep {
            if ranked.source.found_by == FoundBy::ReleaseSearch {
                release_sources += 1;
            }
            kept.push(ranked.source.clone());
        }
    }
    kept
}

/// Right after a release search, every wanted missing track no source holds gets its own search, even when the
/// release search found nothing.
fn uncovered_track_searches(release: &Release, ctx: &Context) -> Vec<JobPayload> {
    let ranked = rank_sources(release, ctx.ranking, &ctx.peers);
    release
        .tracks
        .iter()
        .enumerate()
        .filter(|(_, track)| track.wanted && !track.outcome.is_filed())
        .filter(|(index, _)| {
            !ranked
                .iter()
                .any(|source| source.tracks.get(*index).is_some_and(Option::is_some))
        })
        .map(|(_, track)| JobPayload::TrackSearch {
            release: release.id,
            track: track.position.clone(),
        })
        .collect()
}

#[cfg(test)]
pub(crate) mod tests {
    use std::time::Duration;

    use super::*;
    use crate::builder::ReleaseBuilder;
    use crate::decide::decide;
    use crate::input::Input;
    use crate::source::SourceFile;
    use crate::values::{ReleaseId, Timestamp};

    fn now_ctx() -> Context {
        Context {
            now: Timestamp(5_000),
            ..Context::default()
        }
    }

    fn hunting(positions: &[&str]) -> ReleaseBuilder {
        ReleaseBuilder::new(ReleaseId(1))
            .tracks(positions)
            .hunting(Timestamp(1_000))
    }

    fn flac(directory: &str, title: &str) -> SourceFile {
        SourceFile {
            path: format!("{directory}\\{title}.flac"),
            size: 30_000_000,
            extension: "flac".into(),
            bit_rate: None,
            bit_depth: Some(16),
            sample_rate: Some(44_100),
            length_secs: Some(180),
        }
    }

    /// Claims 320 kbps in a tenth of the bytes that takes.
    fn fake_mp3(directory: &str, title: &str) -> SourceFile {
        SourceFile {
            path: format!("{directory}\\{title}.mp3"),
            size: 700_000,
            extension: "mp3".into(),
            bit_rate: Some(320),
            bit_depth: None,
            sample_rate: None,
            length_secs: Some(180),
        }
    }

    fn source(peer: &str, directory: &str, files: Vec<SourceFile>) -> Source {
        Source {
            peer: peer.into(),
            directory: directory.into(),
            files,
            free_slot: true,
            upload_speed: 1_000,
            queue_length: 0,
            match_score: 1000,
            found_by: FoundBy::ReleaseSearch,
            rejected_at: None,
        }
    }

    fn album(peer: &str, titles: &[&str]) -> Source {
        let directory = format!("Music\\{peer}\\Album");
        let files = titles.iter().map(|title| flac(&directory, title)).collect();
        source(peer, &directory, files)
    }

    fn finished(target: SearchTarget, query: &str, typed: bool, sources: Vec<Source>) -> Input {
        Input::SearchFinished(Box::new(FinishedSearch {
            target,
            query: query.into(),
            typed,
            sources,
        }))
    }

    fn peers(release: &Release) -> Vec<&str> {
        release
            .sources
            .iter()
            .map(|source| source.peer.0.as_str())
            .collect()
    }

    #[test]
    pub(crate) fn release_search_keeps_clean_sources_and_searches_uncovered_tracks() {
        let release = hunting(&["A1", "A2", "A3"]).build().unwrap();
        let fake = source(
            "fake",
            "Music\\fake",
            vec![
                fake_mp3("Music\\fake", "Track A1"),
                fake_mp3("Music\\fake", "Track A2"),
                fake_mp3("Music\\fake", "Track A3"),
            ],
        );
        let input = finished(
            SearchTarget::Release,
            "Artist Album",
            false,
            vec![album("good", &["Track A1", "Track A2"]), fake],
        );

        let d = decide(&release, input, &now_ctx()).unwrap();

        assert_eq!(peers(&d.release), ["good"]);
        assert_eq!(
            d.release.last_search,
            Some(LastSearch {
                at: now_ctx().now,
                query: "Artist Album".into(),
                found: 1
            })
        );
        assert_eq!(
            d.release.query_memory,
            Some(QueryMemory {
                query: "Artist Album".into(),
                typed: false
            })
        );
        assert_eq!(
            d.history,
            [History::Searched {
                track: None,
                query: "Artist Album".into(),
                found: 1,
                hidden: 1
            }]
        );
        assert_eq!(
            d.jobs,
            [JobPayload::TrackSearch {
                release: release.id,
                track: "A3".into()
            }]
        );
    }

    #[test]
    fn nothing_found_still_searches_every_missing_track_and_keeps_the_memory() {
        let release = hunting(&["A1", "A2"])
            .unwanted("A2")
            .query_memory("old words", false)
            .build()
            .unwrap();

        let d = decide(
            &release,
            finished(SearchTarget::Release, "new words", false, Vec::new()),
            &now_ctx(),
        )
        .unwrap();

        assert_eq!(d.release.query_memory, release.query_memory);
        assert_eq!(d.release.last_search.map(|search| search.found), Some(0));
        assert_eq!(
            d.jobs,
            [JobPayload::TrackSearch {
                release: release.id,
                track: "A1".into()
            }]
        );
    }

    #[test]
    fn a_typed_query_is_not_replaced_by_a_suggested_one() {
        let release = hunting(&["A1"])
            .query_memory("my words", true)
            .build()
            .unwrap();
        let input = finished(
            SearchTarget::Release,
            "suggested",
            false,
            vec![album("p", &["Track A1"])],
        );

        let d = decide(&release, input, &now_ctx()).unwrap();

        assert_eq!(d.release.query_memory, release.query_memory);
    }

    #[test]
    fn a_release_search_replaces_its_sources_one_folder_per_peer() {
        let release = hunting(&["A1", "A2"])
            .source("old", &["A1", "A2"])
            .build()
            .unwrap();
        let mut track_source = album("single", &["Track A2"]);
        track_source.found_by = FoundBy::TrackSearch("A2".into());
        let mut release = release;
        release.sources.push(track_source);
        let partial = album("p", &["Track A1"]);
        let full = Source {
            directory: "Music\\p\\Other".into(),
            ..album("p", &["Track A1", "Track A2"])
        };

        let d = decide(
            &release,
            finished(SearchTarget::Release, "q", false, vec![partial, full]),
            &now_ctx(),
        )
        .unwrap();

        assert_eq!(peers(&d.release), ["p", "single"]);
        assert_eq!(d.release.sources[0].directory, "Music\\p\\Other");
        assert!(d.jobs.is_empty(), "every track is held");
    }

    #[test]
    fn a_release_search_keeps_twenty_sources() {
        let release = hunting(&["A1"]).build().unwrap();
        let found: Vec<Source> = (0..30)
            .map(|peer| album(&format!("peer{peer:02}"), &["Track A1"]))
            .collect();

        let d = decide(
            &release,
            finished(SearchTarget::Release, "q", false, found),
            &now_ctx(),
        )
        .unwrap();

        assert_eq!(d.release.sources.len(), MAX_SOURCES);
        assert_eq!(d.release.last_search.map(|search| search.found), Some(30));
    }

    #[test]
    fn a_track_search_adds_files_whose_length_fits() {
        let mut release = hunting(&["A1", "A2"]).build().unwrap();
        release.tracks[1].duration = Some(Duration::from_mins(5));
        let with_length = |peer: &str, secs: u32| {
            let mut file = flac(&format!("Music\\{peer}"), "Track A2");
            file.length_secs = Some(secs);
            file.size = 60_000_000;
            source(peer, &format!("Music\\{peer}"), vec![file])
        };
        let input = finished(
            SearchTarget::Track("A2".into()),
            "Artist Track A2",
            true,
            vec![with_length("close", 308), with_length("far", 330)],
        );

        let d = decide(&release, input, &now_ctx()).unwrap();

        assert_eq!(peers(&d.release), ["close"]);
        assert_eq!(
            d.release.sources[0].found_by,
            FoundBy::TrackSearch("A2".into())
        );
        assert_eq!(
            d.release.tracks[1].query_memory,
            Some(QueryMemory {
                query: "Artist Track A2".into(),
                typed: true
            })
        );
        assert_eq!(
            d.release.last_search, None,
            "only release searches count as the last search"
        );
        assert!(d.jobs.is_empty());
    }

    #[test]
    fn a_track_search_does_not_add_a_file_twice() {
        let release = hunting(&["A1"]).build().unwrap();
        let input = || {
            finished(
                SearchTarget::Track("A1".into()),
                "q",
                false,
                vec![album("p", &["Track A1"])],
            )
        };

        let first = decide(&release, input(), &now_ctx()).unwrap().release;
        let second = decide(&first, input(), &now_ctx()).unwrap();

        assert_eq!(second.release.sources, first.sources);
    }

    #[test]
    fn late_results_change_nothing() {
        let stopped = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1"])
            .build()
            .unwrap();
        let release_search = finished(
            SearchTarget::Release,
            "q",
            false,
            vec![album("p", &["Track A1"])],
        );
        assert!(
            decide(&stopped, release_search, &now_ctx())
                .unwrap()
                .is_noop(&stopped)
        );

        let filed = hunting(&["A1", "A2"])
            .filed("A2", crate::values::FileId(9))
            .build()
            .unwrap();
        let track_search = finished(
            SearchTarget::Track("A2".into()),
            "q",
            false,
            vec![album("p", &["Track A2"])],
        );
        assert!(
            decide(&filed, track_search, &now_ctx())
                .unwrap()
                .is_noop(&filed)
        );

        let gone = finished(SearchTarget::Track("Z9".into()), "q", false, Vec::new());
        assert!(decide(&filed, gone, &now_ctx()).unwrap().is_noop(&filed));
    }

    #[test]
    pub(crate) fn stop_hunt_withdraws_queued_searches_and_keeps_sources() {
        let release = hunting(&["A1", "A2"]).source("p", &["A1"]).build().unwrap();

        let d = decide(&release, Input::StopHunt, &now_ctx()).unwrap();

        assert!(!d.release.is_hunting());
        assert_eq!(d.release.sources, release.sources);
        assert_eq!(d.history, [History::HuntStopped]);
        assert_eq!(d.withdraw, search_jobs(&release));
        assert!(
            decide(&d.release, Input::StopHunt, &now_ctx())
                .unwrap()
                .is_noop(&d.release)
        );
    }

    #[test]
    fn a_hunt_that_ends_withdraws_its_searches() {
        let release = hunting(&["A1"]).build().unwrap();
        let input = Input::SetTrackWanted {
            position: "A1".into(),
            wanted: false,
        };

        let d = decide(&release, input, &now_ctx()).unwrap();

        assert_eq!(d.withdraw, search_jobs(&release));
    }
}
