//! What a search job asks Soulseek for, and how slskd's answers become sources. The job walks the rungs in order
//! and stops at the first one any peer answers; `decide` then size-checks and ranks what it reports.

use crate::input::SearchTarget;
use crate::release::Release;
use crate::search::{
    Basis, Folder, MatchRules, PeerAnswer, best_match, folders_of, release_queries,
    track_folders_of, track_queries,
};
use crate::source::{FoundBy, Source, SourceFile};

/// The queries to try, most promising first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchPlan {
    pub target: SearchTarget,
    pub rungs: Vec<Rung>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rung {
    pub query: String,
    /// The remembered query the user typed: answers are also judged against these words.
    pub typed: bool,
}

/// `None` when the search no longer answers a question: the hunt stopped, or the track is filed or unwanted.
pub fn plan_search(release: &Release, target: &SearchTarget) -> Option<SearchPlan> {
    if !release.is_hunting() {
        return None;
    }
    let artist = &release.catalog.artist;
    let (queries, memory) = match target {
        SearchTarget::Release => {
            let memory = release.query_memory.as_ref();
            let remembered = memory.map(|memory| memory.query.as_str());
            (
                release_queries(artist, &release.catalog.title, remembered),
                memory,
            )
        }
        SearchTarget::Track(position) => {
            let track = release
                .wanted_missing()
                .find(|track| &track.position == position)?;
            let memory = track.query_memory.as_ref();
            let remembered = memory.map(|memory| memory.query.as_str());
            (track_queries(artist, &track.title, remembered), memory)
        }
    };
    let rungs = queries
        .into_iter()
        .map(|query| Rung {
            typed: memory.is_some_and(|memory| memory.typed && memory.query.trim() == query),
            query,
        })
        .collect();
    Some(SearchPlan {
        target: target.clone(),
        rungs,
    })
}

/// The folders (a release search) or files (a track search) that match what was searched for. A track search
/// is judged against the artist and the track title, since its file may come from any release.
pub fn sources_from(
    release: &Release,
    target: &SearchTarget,
    rung: &Rung,
    answers: &[PeerAnswer],
    rules: MatchRules,
) -> Vec<Source> {
    let (basis, folders, found_by) = match target {
        SearchTarget::Release => (
            Basis {
                artist: release.catalog.artist.clone(),
                title: release.catalog.title.clone(),
                catalog_number: release.catalog.catalog_number.clone().unwrap_or_default(),
            },
            folders_of(answers),
            FoundBy::ReleaseSearch,
        ),
        SearchTarget::Track(position) => {
            let Some(track) = release.track(position) else {
                return Vec::new();
            };
            (
                Basis {
                    artist: release.catalog.artist.clone(),
                    title: track.title.clone(),
                    catalog_number: String::new(),
                },
                track_folders_of(answers),
                FoundBy::TrackSearch(position.clone()),
            )
        }
    };
    let typed = rung.typed.then(|| Basis::typed(&rung.query));
    folders
        .into_iter()
        .filter_map(|folder| {
            let judged = best_match(
                &folder.folder_text,
                &folder.file_names_text,
                &basis,
                typed.as_ref(),
                rules,
            );
            judged
                .passes
                .then(|| source_of(folder, judged.score, found_by.clone()))
        })
        .collect()
}

fn source_of(folder: Folder, match_score: u16, found_by: FoundBy) -> Source {
    Source {
        peer: folder.peer,
        directory: folder.directory,
        files: folder
            .files
            .into_iter()
            .map(|file| SourceFile {
                path: file.file.path,
                size: file.file.size,
                extension: file.file.extension,
                bit_rate: file.file.bit_rate,
                bit_depth: file.file.bit_depth,
                sample_rate: file.file.sample_rate,
                length_secs: file.file.length_secs,
            })
            .collect(),
        free_slot: folder.free_slot,
        upload_speed: folder.upload_speed,
        queue_length: folder.queue_length,
        match_score,
        found_by,
        rejected_at: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::builder::ReleaseBuilder;
    use crate::search::SharedFile;
    use crate::source::QueryMemory;
    use crate::values::{ReleaseId, Timestamp};

    fn release() -> Release {
        let mut release = ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["A1", "A2"])
            .hunting(Timestamp(0))
            .build()
            .unwrap_or_else(|error| panic!("{error}"));
        release.catalog.artist = "Alex Attias & Ed Motta".into();
        release.catalog.title = "Patinete / Sus 4 Jam".into();
        release.catalog.catalog_number = Some("BBE 123".into());
        release.tracks[0].title = "Patinete".into();
        release.tracks[1].title = "Sus 4 Jam".into();
        release
    }

    fn flac(path: &str) -> SharedFile {
        SharedFile {
            path: path.into(),
            size: 30_000_000,
            extension: String::new(),
            bit_rate: None,
            bit_depth: Some(16),
            sample_rate: Some(44_100),
            length_secs: Some(300),
            locked: false,
        }
    }

    fn answer(peer: &str, paths: &[&str]) -> PeerAnswer {
        PeerAnswer {
            peer: peer.into(),
            files: paths.iter().map(|path| flac(path)).collect(),
            free_slot: true,
            upload_speed: 1_000,
            queue_length: 0,
        }
    }

    fn rung(query: &str, typed: bool) -> Rung {
        Rung {
            query: query.into(),
            typed,
        }
    }

    #[test]
    fn a_release_search_tries_the_full_name_then_the_short_one() {
        let plan = plan_search(&release(), &SearchTarget::Release);

        assert_eq!(
            plan.map(|plan| plan.rungs),
            Some(vec![
                rung("alex attias ed motta patinete sus 4 jam", false),
                rung("alex attias patinete", false),
            ])
        );
    }

    #[test]
    fn a_remembered_typed_query_comes_first_and_is_marked_typed() {
        let mut release = release();
        release.query_memory = Some(QueryMemory {
            query: "attias patinete".into(),
            typed: true,
        });

        let rungs = plan_search(&release, &SearchTarget::Release).map(|plan| plan.rungs);

        assert_eq!(
            rungs.as_deref().and_then(<[Rung]>::first),
            Some(&rung("attias patinete", true))
        );
    }

    #[test]
    fn nothing_to_search_once_the_hunt_stopped_or_the_track_is_not_wanted() {
        let mut stopped = release();
        stopped.hunt = crate::release::HuntState::NotHunted;
        assert_eq!(plan_search(&stopped, &SearchTarget::Release), None);

        let mut unwanted = release();
        unwanted.tracks[1].wanted = false;
        assert_eq!(
            plan_search(&unwanted, &SearchTarget::Track("A2".into())),
            None
        );
        assert_eq!(
            plan_search(&unwanted, &SearchTarget::Track("Z9".into())),
            None
        );
    }

    #[test]
    fn a_track_search_asks_for_the_artist_and_the_track_title() {
        let plan = plan_search(&release(), &SearchTarget::Track("A2".into()));

        assert_eq!(
            plan.map(|plan| plan.rungs),
            Some(vec![rung("alex attias ed motta sus 4 jam", false)])
        );
    }

    #[test]
    fn a_release_search_keeps_the_folders_that_are_the_release() {
        let answers = [
            answer(
                "keeper",
                &[
                    "Music\\Alex Attias\\Patinete (BBE 123)\\01 Patinete.flac",
                    "Music\\Alex Attias\\Patinete (BBE 123)\\02 Sus 4 Jam.flac",
                    "Music\\Other Artist\\Album\\01 Song.flac",
                ],
            ),
            answer("stranger", &["Music\\Somebody\\Else\\01 Nothing.flac"]),
        ];

        let sources = sources_from(
            &release(),
            &SearchTarget::Release,
            &rung("alex attias patinete", false),
            &answers,
            MatchRules::default(),
        );

        assert_eq!(sources.len(), 1);
        let source = &sources[0];
        assert_eq!(source.peer.0, "keeper");
        assert_eq!(source.directory, "Music\\Alex Attias\\Patinete (BBE 123)");
        assert_eq!(source.files.len(), 2);
        assert_eq!(source.files[0].extension, "flac", "settled from the name");
        assert_eq!(source.match_score, 1250, "catalog number in the folder");
        assert_eq!(source.found_by, FoundBy::ReleaseSearch);
    }

    #[test]
    fn a_track_search_keeps_each_matching_file_from_any_release() {
        let answers = [answer(
            "p",
            &[
                "Music\\Alex Attias\\Best Of\\07 Sus 4 Jam.flac",
                "Music\\Alex Attias\\Best Of\\08 Patinete.flac",
            ],
        )];

        let sources = sources_from(
            &release(),
            &SearchTarget::Track("A2".into()),
            &rung("alex attias sus 4 jam", false),
            &answers,
            MatchRules::default(),
        );

        assert_eq!(sources.len(), 1);
        assert_eq!(
            sources[0].files[0].path,
            "Music\\Alex Attias\\Best Of\\07 Sus 4 Jam.flac"
        );
        assert_eq!(sources[0].found_by, FoundBy::TrackSearch("A2".into()));
    }

    #[test]
    fn a_typed_query_also_judges_the_answers() {
        let answers = [answer(
            "p",
            &["Music\\Kerri Chandler\\Bigga Mix\\01 Track.flac"],
        )];
        let typed = rung("Kerri Chandler - Bigga Mix", true);

        let as_typed = sources_from(
            &release(),
            &SearchTarget::Release,
            &typed,
            &answers,
            MatchRules::default(),
        );
        let as_suggested = sources_from(
            &release(),
            &SearchTarget::Release,
            &rung("Kerri Chandler - Bigga Mix", false),
            &answers,
            MatchRules::default(),
        );

        assert_eq!(as_typed.len(), 1);
        assert!(as_suggested.is_empty());
    }
}
