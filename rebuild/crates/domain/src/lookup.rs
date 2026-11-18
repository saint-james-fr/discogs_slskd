//! P6's manual search, done as the brainstorm decided it: the user's words go to **Soulseek**, and Discogs only
//! labels what comes back. Pure: peers' answers in, ranked suggestions out, so the page and the tests read the same
//! function.
//!
//! This is not a release search. A release search asks "does a peer have *this* record"; this asks "what does the
//! network have for *these words*", which means there is no tracklist to judge coverage against until a folder is
//! picked. What replaces it:
//!
//! - **Completeness without a tracklist** (`expected_file_count` / `is_incomplete`), already written for exactly this
//!   case: a folder holding two files where its siblings hold eleven is a partial, even with nothing to compare to.
//! - **The same S2 size check**, so a 1 MB "FLAC" is flagged here as it is anywhere else (P6: "ranked last or
//!   hidden").
//! - **The same tier order and floor**, so "quality" means what it means on every other screen.
//!
//! Picking a suggestion is `Input::ManualRelease`'s cousin: it creates an "Other" release whose tracklist is the
//! folder's own file list (P5's fallback), and from then on the release is handled like any other.

use crate::quality::QualityTier;
use crate::search::{
    Basis, FileCheck, Folder, MatchMode, MatchRules, PeerAnswer, RankRules, SourceCheck,
    SourceVerdict, base_name, best_match, check_file, check_source, expected_file_count,
    folders_of, is_incomplete, track_folders_of,
};
use crate::source::SourceFile;
use crate::values::PeerName;

/// How the user asked: whole folders (a release) or single files (a track). P6's two modes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LookupMode {
    /// Results grouped by folder, the way an album is shared.
    Release,
    /// Results per file, so a song can be found inside a folder of something else.
    Track,
}

/// One folder (or, in track mode, one file) the network offered for the typed words.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Suggestion {
    /// 1 is the one to take.
    pub rank: usize,
    pub peer: PeerName,
    pub directory: String,
    /// How the suggestion reads before it is a release: the folder's name, or the file's.
    pub name: String,
    pub tier: QualityTier,
    pub verdict: SourceVerdict,
    /// The files this suggestion holds, ready to become a tracklist.
    pub files: Vec<SourceFile>,
    /// Well short of what a folder of this shape usually holds. No tracklist means this is a guess, and the page
    /// says so rather than showing a count it cannot back.
    pub incomplete: bool,
    pub free_slot: bool,
    pub upload_speed: u64,
    pub queue_length: u32,
    /// How well the folder or file matched the typed words.
    pub match_score: u16,
}

/// What the page shows for one typed search: the words it actually used, and what came back, best first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Lookup {
    pub query: String,
    pub mode: LookupMode,
    pub suggestions: Vec<Suggestion>,
    /// Answers whose files were all rejected by the size check, and how many. P6 says these are hidden or ranked
    /// last; hiding them and saying how many keeps the "nothing found" answer honest.
    pub hidden: u32,
}

/// The words as a search should send them: trimmed, inner whitespace collapsed. Empty when there is nothing to ask.
#[must_use]
pub fn lookup_query(words: &str) -> Option<String> {
    let collapsed = words.split_whitespace().collect::<Vec<_>>().join(" ");
    (!collapsed.is_empty()).then_some(collapsed)
}

/// What the peers answered, as the page lists it.
#[must_use]
pub fn lookup(
    words: &str,
    mode: LookupMode,
    answers: &[PeerAnswer],
    rules: RankRules,
    matching: MatchRules,
) -> Lookup {
    let Some(query) = lookup_query(words) else {
        return Lookup {
            query: String::new(),
            mode,
            suggestions: Vec::new(),
            hidden: 0,
        };
    };
    let basis = Basis::typed(&query);
    // Free text is not "Artist - Title". When the user typed no separator there is no artist to require, so a folder
    // that holds the words apart from each other ("Broadcast … Best Of … 07 Paper Girl") is still a match. Strict
    // matching is for a release search, where Discogs told us which words are the artist and which the title.
    let matching = if basis.artist.is_empty() {
        MatchRules {
            mode: MatchMode::Loose,
            ..matching
        }
    } else {
        matching
    };
    let folders = match mode {
        LookupMode::Release => folders_of(answers),
        LookupMode::Track => track_folders_of(answers),
    };

    // Judged against the typed words, exactly as a typed query judges a release search's answers. Nothing is written
    // to any release: this is the step before a release exists.
    let mut kept: Vec<(Folder, u16)> = Vec::new();
    let mut hidden = 0_u32;
    for folder in folders {
        let judged = best_match(
            &folder.folder_text,
            &folder.file_names_text,
            &basis,
            None,
            matching,
        );
        if !judged.passes {
            continue;
        }
        let verdict = verdict_of(&folder);
        if verdict.check == SourceCheck::Suspect {
            hidden = hidden.saturating_add(1);
            continue;
        }
        kept.push((folder, judged.score));
    }

    // Completeness without a tracklist: what a folder of this shape usually holds, from the answers themselves.
    let counts: Vec<usize> = kept.iter().map(|(folder, _)| folder.files.len()).collect();
    let expected = match mode {
        // A track is one file; a track suggestion is never "incomplete".
        LookupMode::Track => None,
        LookupMode::Release => expected_file_count(&counts, None),
    };

    let mut suggestions: Vec<Suggestion> = kept
        .into_iter()
        .map(|(folder, match_score)| {
            let verdict = verdict_of(&folder);
            Suggestion {
                rank: 0,
                name: name_of(&folder, mode),
                incomplete: match mode {
                    LookupMode::Track => false,
                    LookupMode::Release => is_incomplete(folder.files.len(), expected),
                },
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
                tier: folder.tier,
                verdict,
                free_slot: folder.free_slot,
                upload_speed: folder.upload_speed,
                queue_length: folder.queue_length,
                peer: folder.peer,
                directory: folder.directory,
                match_score,
            }
        })
        .collect();

    // The order the rest of the app uses, minus what needs a tracklist: tier in the user's order, then the size
    // check, then a whole folder before a short one, then how well the words matched, then the peer's willingness.
    suggestions.sort_by_key(|suggestion| {
        (
            suggestion.verdict.check,
            rules.tier_order.rank(suggestion.tier),
            suggestion.incomplete,
            std::cmp::Reverse(suggestion.match_score),
            std::cmp::Reverse(suggestion.upload_speed),
            !suggestion.free_slot,
            suggestion.queue_length,
        )
    });
    for (index, suggestion) in suggestions.iter_mut().enumerate() {
        suggestion.rank = index + 1;
    }
    Lookup {
        query,
        mode,
        suggestions,
        hidden,
    }
}

/// The size check over a folder's files: the same one every other source gets.
fn verdict_of(folder: &Folder) -> SourceVerdict {
    let checks: Vec<FileCheck> = folder
        .files
        .iter()
        .map(|file| {
            let shared = &file.file;
            check_file(
                &SourceFile {
                    path: shared.path.clone(),
                    size: shared.size,
                    extension: shared.extension.clone(),
                    bit_rate: shared.bit_rate,
                    bit_depth: shared.bit_depth,
                    sample_rate: shared.sample_rate,
                    length_secs: shared.length_secs,
                },
                shared.length_secs,
            )
        })
        .collect();
    check_source(&checks)
}

/// What the suggestion is called before it becomes a release: the folder's last component, or the file's name
/// without its extension. Both are the peer's own words, since no catalog has named this yet.
fn name_of(folder: &Folder, mode: LookupMode) -> String {
    match mode {
        LookupMode::Release => {
            let last = folder
                .directory
                .rsplit(['\\', '/'])
                .find(|component| !component.is_empty())
                .unwrap_or(&folder.directory);
            last.trim().to_owned()
        }
        LookupMode::Track => {
            let name = base_name(folder.files.first().map_or("", |file| &file.file.path));
            name.rsplit_once('.')
                .map_or(name, |(stem, _)| stem)
                .trim()
                .to_owned()
        }
    }
}

/// The words a folder's own name suggests as "artist - title", for the release a pick creates. The peer's folder
/// name is the only credit there is until the user links a Discogs release, so it is read, not invented.
///
/// Two shapes people actually use: the last component carries the credit (`Broadcast - Tender Buttons`), or the
/// artist is the folder above and the title is the leaf (`Music\Broadcast\Tender Buttons`).
#[must_use]
pub fn guess_credit(directory: &str) -> (String, String) {
    let parts: Vec<&str> = directory
        .rsplit(['\\', '/'])
        .filter(|component| !component.trim().is_empty())
        .collect();
    let Some(last) = parts.first().copied() else {
        return (String::new(), String::new());
    };
    if let Some((artist, title)) = last.split_once(" - ")
        && !artist.trim().is_empty()
        && !title.trim().is_empty()
    {
        return (artist.trim().to_owned(), title.trim().to_owned());
    }
    // No credit in the leaf: the component above it is the artist, unless that is the share root ("Music").
    match parts.get(1).map(|parent| parent.trim()) {
        Some(parent) if !parent.is_empty() && !is_share_root(parent) => {
            (parent.to_owned(), last.trim().to_owned())
        }
        _ => (String::new(), last.trim().to_owned()),
    }
}

/// The folder a peer shares everything under. It is a place, not an artist.
fn is_share_root(component: &str) -> bool {
    matches!(
        component.to_ascii_lowercase().as_str(),
        "music" | "audio" | "mp3" | "flac" | "lossless" | "shared" | "shares" | "downloads"
    )
}

/// A folder's files as a tracklist, in the order the peer listed them. Positions are the file names' own numbers
/// when they have them ("01 Title.flac" → "1"), which is what makes a picked folder behave like a release.
#[must_use]
pub fn tracklist_of(files: &[SourceFile]) -> Vec<GuessTrack> {
    files
        .iter()
        .enumerate()
        .map(|(index, file)| {
            let stem = base_name(&file.path)
                .rsplit_once('.')
                .map_or(base_name(&file.path), |(stem, _)| stem);
            let (number, title) = split_track_number(stem);
            GuessTrack {
                position: number.unwrap_or_else(|| (index + 1).to_string()),
                title: if title.is_empty() {
                    stem.to_owned()
                } else {
                    title.to_owned()
                },
                duration_secs: file.length_secs,
            }
        })
        .collect()
}

/// One track read off a file name.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GuessTrack {
    pub position: String,
    pub title: String,
    pub duration_secs: Option<u32>,
}

/// "01 - Title", "1. Title", "03 Title" → the number and the rest. Anything else is a title with no number.
fn split_track_number(stem: &str) -> (Option<String>, &str) {
    let trimmed = stem.trim_start();
    let digits: String = trimmed.chars().take_while(char::is_ascii_digit).collect();
    if digits.is_empty() {
        return (None, trimmed);
    }
    // The separator comes after any space, so "02 - Microscopic" and "03 Title" both read the same way.
    let rest = trimmed[digits.len()..].trim_start();
    let rest = rest.trim_start_matches(['.', '-', '_']).trim_start();
    match digits.parse::<u32>() {
        Ok(number) if !rest.is_empty() => (Some(number.to_string()), rest),
        // Digits and nothing else is a title, not a track number.
        _ => (None, trimmed),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::search::MP3_GOOD_KBPS;
    use crate::search::SharedFile;

    fn flac(path: &str, length: u32) -> SharedFile {
        SharedFile {
            path: path.into(),
            // Half of uncompressed PCM: safely above the 30 % floor a real lossless encode clears.
            size: u64::from(length) * 44_100 * 2 * 2 / 2,
            extension: "flac".into(),
            bit_rate: None,
            bit_depth: Some(16),
            sample_rate: Some(44_100),
            length_secs: Some(length),
            locked: false,
        }
    }

    fn answer(peer: &str, files: Vec<SharedFile>) -> PeerAnswer {
        PeerAnswer {
            peer: peer.into(),
            files,
            free_slot: true,
            upload_speed: 2_000,
            queue_length: 0,
        }
    }

    fn rules() -> RankRules {
        RankRules::default()
    }

    fn run(words: &str, mode: LookupMode, answers: &[PeerAnswer]) -> Lookup {
        lookup(words, mode, answers, rules(), MatchRules::default())
    }

    #[test]
    fn the_query_is_the_words_collapsed_and_trimmed() {
        assert_eq!(
            lookup_query("  Broadcast   Tender \t Buttons "),
            Some("Broadcast Tender Buttons".to_owned())
        );
        assert_eq!(lookup_query("   "), None);
        assert_eq!(lookup_query(""), None);
    }

    #[test]
    fn an_empty_query_asks_nothing() {
        let found = run("  ", LookupMode::Release, &[]);
        assert!(found.suggestions.is_empty());
        assert_eq!(found.query, "");
    }

    #[test]
    fn release_mode_offers_whole_folders_best_first() {
        let answers = [
            answer(
                "lossy",
                vec!["Music\\Broadcast\\Tender Buttons\\01 Paper Girl.mp3".into()]
                    .into_iter()
                    .map(|path| SharedFile {
                        path,
                        size: 9_000_000,
                        extension: "mp3".into(),
                        bit_rate: Some(MP3_GOOD_KBPS),
                        bit_depth: None,
                        sample_rate: Some(44_100),
                        length_secs: Some(220),
                        locked: false,
                    })
                    .collect(),
            ),
            answer(
                "flac",
                vec![
                    flac("Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac", 220),
                    flac("Music\\Broadcast\\Tender Buttons\\02 Microscopic.flac", 200),
                ],
            ),
        ];

        let found = run("broadcast tender buttons", LookupMode::Release, &answers);

        assert_eq!(found.suggestions.len(), 2);
        assert_eq!(
            found.suggestions[0].peer.0, "flac",
            "FLAC ranks above MP3 under the default tier order"
        );
        assert_eq!(found.suggestions[0].rank, 1);
        assert_eq!(found.suggestions[0].name, "Tender Buttons");
        assert_eq!(found.suggestions[0].files.len(), 2);
        assert_eq!(found.suggestions[1].rank, 2);
    }

    #[test]
    fn track_mode_offers_single_files_even_from_an_album() {
        let answers = [answer(
            "peer",
            vec![
                flac("Music\\Broadcast\\Best Of\\07 Paper Girl.flac", 220),
                flac("Music\\Broadcast\\Best Of\\08 Microscopic.flac", 200),
            ],
        )];

        let found = run("broadcast paper girl", LookupMode::Track, &answers);

        // The point of track mode: the song is found inside a folder of something else, and only the file the words
        // name is offered — "Microscopic" is not an answer to a search for "paper girl".
        assert_eq!(found.suggestions.len(), 1, "{:?}", found.suggestions);
        assert_eq!(found.suggestions[0].name, "07 Paper Girl");
        assert_eq!(
            found.suggestions[0].files.len(),
            1,
            "a track suggestion holds exactly the file it names"
        );
        // The folder it came from is kept, so picking it can still say where the file lives.
        assert_eq!(found.suggestions[0].directory, "Music\\Broadcast\\Best Of");
    }

    #[test]
    fn a_folder_the_words_do_not_name_is_not_offered() {
        let answers = [answer(
            "peer",
            vec![flac(
                "Music\\Somebody Else\\Another Record\\01 Song.flac",
                200,
            )],
        )];

        let found = run("broadcast tender buttons", LookupMode::Release, &answers);

        assert!(
            found.suggestions.is_empty(),
            "the words decide what is offered, and these name nothing here"
        );
    }

    #[test]
    fn a_size_check_that_contradicts_itself_is_hidden_and_counted() {
        // An MP3 claiming 320 kbps that holds a tenth of the bytes 320 implies: S2's strong evidence, hidden.
        let lie = SharedFile {
            path: "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.mp3".into(),
            size: 900_000,
            extension: "mp3".into(),
            bit_rate: Some(320),
            bit_depth: None,
            sample_rate: Some(44_100),
            length_secs: Some(220),
            locked: false,
        };
        let answers = [answer("liar", vec![lie])];

        let found = run("broadcast tender buttons", LookupMode::Release, &answers);

        assert!(
            found.suggestions.is_empty(),
            "a contradicted file is not offered"
        );
        assert_eq!(found.hidden, 1, "and the page can say one was hidden");
    }

    #[test]
    fn a_lossless_file_too_small_to_be_real_is_ranked_last_but_shown() {
        // A "FLAC" a tenth of the size its sample rate implies: S2 calls this *inferred* — quiet music compresses —
        // so P6's "ranked last or hidden" means ranked last here, not hidden.
        let suspect = SharedFile {
            path: "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac".into(),
            size: 1_000_000,
            extension: "flac".into(),
            bit_rate: None,
            bit_depth: Some(16),
            sample_rate: Some(44_100),
            length_secs: Some(220),
            locked: false,
        };
        let answers = [
            answer("suspect", vec![suspect]),
            answer(
                "clean",
                vec![flac(
                    "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac",
                    220,
                )],
            ),
        ];

        let found = run("broadcast tender buttons", LookupMode::Release, &answers);

        assert_eq!(found.suggestions.len(), 2, "both are shown");
        assert_eq!(
            found.suggestions[0].peer.0, "clean",
            "the clean copy ranks first"
        );
        let flagging = &found.suggestions[1];
        assert_eq!(flagging.peer.0, "suspect");
        assert!(
            flagging.verdict.flagged_files > 0,
            "and the page can say why it is last"
        );
        assert_eq!(found.hidden, 0, "an inferred file is not hidden");
    }

    #[test]
    fn a_short_folder_is_flagged_against_its_siblings() {
        let full = |peer: &str| {
            answer(
                peer,
                (1..=10)
                    .map(|n| {
                        flac(
                            &format!("Music\\Broadcast\\Tender Buttons\\{n:02} Track.flac"),
                            200,
                        )
                    })
                    .collect(),
            )
        };
        let short = answer(
            "short",
            vec![flac(
                "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac",
                220,
            )],
        );
        let answers = [full("a"), full("b"), short];

        let found = run("broadcast tender buttons", LookupMode::Release, &answers);

        let by_peer = |peer: &str| {
            found
                .suggestions
                .iter()
                .find(|suggestion| suggestion.peer.0 == peer)
                .unwrap_or_else(|| panic!("no suggestion from {peer}"))
        };
        assert!(
            by_peer("short").incomplete,
            "one file where siblings hold ten"
        );
        assert!(!by_peer("a").incomplete, "a full folder is not flagged");
    }

    #[test]
    fn a_picked_folder_becomes_a_tracklist_from_its_file_names() {
        let files = vec![
            SourceFile {
                path: "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac".into(),
                size: 1,
                extension: "flac".into(),
                bit_rate: None,
                bit_depth: Some(16),
                sample_rate: Some(44_100),
                length_secs: Some(220),
            },
            SourceFile {
                path: "Music\\Broadcast\\Tender Buttons\\02 - Microscopic.flac".into(),
                size: 1,
                extension: "flac".into(),
                bit_rate: None,
                bit_depth: Some(16),
                sample_rate: Some(44_100),
                length_secs: Some(200),
            },
            SourceFile {
                path: "Music\\Broadcast\\Tender Buttons\\Black Cat.flac".into(),
                size: 1,
                extension: "flac".into(),
                bit_rate: None,
                bit_depth: Some(16),
                sample_rate: Some(44_100),
                length_secs: Some(180),
            },
        ];

        let tracks = tracklist_of(&files);

        assert_eq!(tracks.len(), 3);
        assert_eq!(tracks[0].position, "1");
        assert_eq!(tracks[0].title, "Paper Girl");
        assert_eq!(tracks[1].position, "2");
        assert_eq!(tracks[1].title, "Microscopic");
        // No number in the name: the file's own place in the folder is the position.
        assert_eq!(tracks[2].position, "3");
        assert_eq!(tracks[2].title, "Black Cat");
        assert_eq!(tracks[0].duration_secs, Some(220));
    }

    #[test]
    fn a_folder_named_the_way_people_name_them_gives_an_artist_and_a_title() {
        // The last component names the release; the one above it is the artist, when it is there at all.
        assert_eq!(
            guess_credit("Music\\Broadcast\\Tender Buttons"),
            ("Broadcast".to_owned(), "Tender Buttons".to_owned())
        );
        assert_eq!(
            guess_credit("Music\\Various\\Broadcast - Tender Buttons"),
            ("Broadcast".to_owned(), "Tender Buttons".to_owned())
        );
        // Nothing to split: the whole name is the title, and no artist is invented.
        assert_eq!(
            guess_credit("Music\\Tender Buttons"),
            (String::new(), "Tender Buttons".to_owned())
        );
    }

    #[test]
    fn the_words_are_free_text_and_nothing_else_gates_them() {
        // P6: the query is free text, so any non-empty words are a search — there is no shape to validate.
        assert_eq!(
            lookup_query("anything at all"),
            Some("anything at all".to_owned())
        );
        assert_eq!(lookup_query("!!! ???"), Some("!!! ???".to_owned()));
    }
}
