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

use crate::input::{FetchedRelease, FetchedTrack};
use crate::quality::QualityTier;
use crate::search::{
    Basis, FileCheck, Folder, MatchMode, MatchRules, PeerAnswer, RankRules, SourceCheck,
    SourceVerdict, base_name, best_match, check_file, check_source, cover_tracklist,
    expected_file_count, folders_of, is_incomplete, match_folder, normalize_for_match,
    strip_discogs_suffix, track_folders_of,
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

/// A Discogs release the user linked a manual search to (P6's optional link). It is the only thing that gives a
/// manual search a real tracklist: with it, a folder is judged on how much of that tracklist it holds, and the page
/// can show which tracks are there and which are missing. Without it the typed words are all there is.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogLink {
    pub release: FetchedRelease,
    /// What a folder is judged against: the catalog's artist and either its release title or the one track searched
    /// for. The typed words stay a second basis, because peers file things their own way (`best_match`).
    pub basis: Basis,
    /// The tracklist the page shows as "what the folder should hold": the whole release, or the single track.
    pub tracks: Vec<FetchedTrack>,
    /// The catalog track this search targets, when one track was asked for.
    pub track: Option<FetchedTrack>,
}

impl CatalogLink {
    /// A whole release: its tracklist is what a folder is judged against.
    #[must_use]
    pub fn release(release: FetchedRelease) -> Self {
        let basis = catalog_basis(&release, &release.catalog.title);
        let tracks = release.tracks.clone();
        Self {
            release,
            basis,
            tracks,
            track: None,
        }
    }

    /// One track of a release: the page only needs that track, and a match now means "this file is that track".
    /// A typed track the pressing does not list still keeps the artist and release judgement, so the search is not
    /// refused over a typo or a bonus track.
    #[must_use]
    pub fn track(release: FetchedRelease, typed: &str) -> Self {
        let wanted = normalize_for_match(typed);
        let found = release
            .tracks
            .iter()
            .find(|track| normalize_for_match(&track.title) == wanted)
            .or_else(|| {
                release.tracks.iter().find(|track| {
                    let title = normalize_for_match(&track.title);
                    !title.is_empty() && (title.contains(&wanted) || wanted.contains(&title))
                })
            })
            .cloned();
        match found {
            Some(track) => Self {
                basis: catalog_basis(&release, &track.title),
                tracks: vec![track.clone()],
                track: Some(track),
                release,
            },
            None => Self {
                basis: catalog_basis(&release, typed),
                tracks: Vec::new(),
                track: None,
                release,
            },
        }
    }
}

/// A folder is judged against the catalog's words, with Discogs' "(2)" disambiguation gone: peers never file it.
fn catalog_basis(release: &FetchedRelease, title: &str) -> Basis {
    Basis {
        artist: strip_discogs_suffix(&release.catalog.artist).to_owned(),
        title: title.to_owned(),
        catalog_number: release
            .catalog
            .catalog_number
            .as_deref()
            .map(normalize_for_match)
            .unwrap_or_default(),
    }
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
    /// With a linked catalog: how many of its tracks this folder holds.
    pub covered: Option<usize>,
    /// With a linked catalog: one entry per catalog track, in tracklist order, saying whether this folder holds it.
    pub coverage: Option<Vec<bool>>,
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
    /// How many peers answered, which is what tells "nobody answered" apart from "nobody matched".
    pub peers: u32,
    /// How many files those peers offered, for the empty state's one line.
    pub files: u32,
    /// The Discogs release the search was linked to, when it was. The link is what turns "how many files" into
    /// "which tracks", and it is what makes a pick carry a catalog.
    pub catalog: Option<CatalogLink>,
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
    catalog: Option<&CatalogLink>,
) -> Lookup {
    let Some(query) = lookup_query(words) else {
        return Lookup {
            query: String::new(),
            mode,
            suggestions: Vec::new(),
            hidden: 0,
            peers: 0,
            files: 0,
            catalog: catalog.cloned(),
        };
    };
    let typed = Basis::typed(&query);
    // The catalog names the release; the typed words still count, because a peer may file it differently. With no
    // catalog, free text is the only basis and it stays loose: anything the user typed is a valid search.
    let basis = catalog.map_or_else(|| typed.clone(), |link| link.basis.clone());
    let matching = if catalog.is_none() && basis.artist.is_empty() {
        MatchRules {
            mode: MatchMode::Loose,
            ..matching
        }
    } else {
        matching
    };
    let typed_basis = (catalog.is_some() && !typed.artist.is_empty()).then_some(&typed);
    let folders = match mode {
        LookupMode::Release => folders_of(answers),
        LookupMode::Track => track_folders_of(answers),
    };

    // Judged against the typed words, exactly as a typed query judges a release search's answers. Nothing is written
    // to any release: this is the step before a release exists.
    let mut kept: Vec<(Folder, u16, Option<Vec<bool>>)> = Vec::new();
    let mut hidden = 0_u32;
    for folder in folders {
        let coverage = catalog.and_then(|link| coverage_of(&folder, &link.tracks));
        let judged = best_match(
            &folder.folder_text,
            &folder.file_names_text,
            &basis,
            typed_basis,
            matching,
        );
        // A linked tracklist is itself evidence: a folder named "Broadcast" with the record's track names in it is
        // the release even when the folder name never says "Tender Buttons".
        let accepted = judged.passes
            || catalog.is_some_and(|link| {
                link.track.is_none()
                    && coverage_makes_it_the_release(&folder, link, coverage.as_deref())
            });
        if !accepted {
            continue;
        }
        let verdict = verdict_of(&folder);
        if verdict.check == SourceCheck::Suspect {
            hidden = hidden.saturating_add(1);
            continue;
        }
        kept.push((folder, judged.score, coverage));
    }

    // Completeness without a tracklist: what a folder of this shape usually holds, from the answers themselves.
    let counts: Vec<usize> = kept
        .iter()
        .map(|(folder, _, _)| folder.files.len())
        .collect();
    let expected = match mode {
        // A track is one file; a track suggestion is never "incomplete".
        LookupMode::Track => None,
        LookupMode::Release => expected_file_count(&counts, catalog.map(|link| link.tracks.len())),
    };

    let mut suggestions: Vec<Suggestion> = kept
        .into_iter()
        .map(|(folder, match_score, coverage)| {
            let verdict = verdict_of(&folder);
            let covered = coverage
                .as_ref()
                .map(|held| held.iter().filter(|held| **held).count());
            Suggestion {
                rank: 0,
                name: name_of(&folder, mode),
                incomplete: match catalog {
                    // With a tracklist, "complete" means every catalog track is in the folder, not a guess about
                    // how many files a folder of this shape usually holds.
                    Some(link) if !link.tracks.is_empty() => {
                        covered.is_some_and(|covered| covered < link.tracks.len())
                    }
                    _ => match mode {
                        LookupMode::Track => false,
                        LookupMode::Release => is_incomplete(folder.files.len(), expected),
                    },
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
                covered,
                coverage,
            }
        })
        .collect();

    // The order the rest of the app uses: the size check first, then completeness (coverage when a catalog named
    // the tracks, a folder's shape when nothing did), then tier in the user's order, then how well the words
    // matched, then the peer's willingness.
    suggestions.sort_by_key(|suggestion| {
        (
            suggestion.verdict.check,
            std::cmp::Reverse(suggestion.covered.unwrap_or_default()),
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
        peers: u32::try_from(answers.len()).unwrap_or(u32::MAX),
        files: u32::try_from(
            answers
                .iter()
                .map(|answer| answer.files.len())
                .sum::<usize>(),
        )
        .unwrap_or(u32::MAX),
        catalog: catalog.cloned(),
    }
}

/// Whether the track names alone make a folder the linked release: most of the catalog's tracks are in it, and the
/// artist is somewhere in the folder. Coverage is what a linked search buys; without this, a peer who files the
/// album under "Broadcast" and numbers the files would be invisible.
fn coverage_makes_it_the_release(
    folder: &Folder,
    link: &CatalogLink,
    coverage: Option<&[bool]>,
) -> bool {
    let Some(coverage) = coverage else {
        return false;
    };
    let total = coverage.len();
    if total == 0 {
        return false;
    }
    let covered = coverage.iter().filter(|held| **held).count();
    let enough = covered >= 2 || total <= 2;
    enough && covered * 10 >= total * 6 && artist_matches(folder, link)
}

/// The catalog's artist, loosely, in the folder. "Various" is not a gate: a compilation is named by its title.
fn artist_matches(folder: &Folder, link: &CatalogLink) -> bool {
    let artist = normalize_for_match(&link.basis.artist);
    if artist.is_empty() || artist == "various" {
        return true;
    }
    let basis = Basis {
        artist: link.basis.artist.clone(),
        title: String::new(),
        catalog_number: String::new(),
    };
    match_folder(
        &folder.folder_text,
        &folder.file_names_text,
        &basis,
        MatchRules {
            mode: MatchMode::Loose,
            catalog_signal: false,
        },
    )
    .passes
}

/// Which catalog tracks a folder holds, in tracklist order. `None` when the catalog lists no tracks: then there is
/// nothing to compare, and the page keeps saying "N files" rather than inventing a coverage.
fn coverage_of(folder: &Folder, tracks: &[FetchedTrack]) -> Option<Vec<bool>> {
    if tracks.is_empty() {
        return None;
    }
    let titles: Vec<&str> = tracks.iter().map(|track| track.title.as_str()).collect();
    let paths: Vec<&str> = folder
        .files
        .iter()
        .map(|file| file.file.path.as_str())
        .collect();
    Some(
        cover_tracklist(&titles, &paths)
            .into_iter()
            .map(|file| file.is_some())
            .collect(),
    )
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
    tracklist_with_repair(files).0
}

/// [`tracklist_of`], and whether the file names' own numbers repeated. Two files that read as the same track
/// ("01 Intro", "01 Outro" from two discs flattened into one folder) cannot both be that position, so the whole
/// folder is numbered by file order instead and the page says so: the user can still take the folder, which a
/// refusal ("tracklist has position 1 twice") did not allow.
#[must_use]
pub fn tracklist_with_repair(files: &[SourceFile]) -> (Vec<GuessTrack>, bool) {
    let mut tracks = tracklist_by_name(files);
    let mut seen = std::collections::HashSet::new();
    let repeated = !tracks
        .iter()
        .all(|track| seen.insert(track.position.clone()));
    if repeated {
        for (index, track) in tracks.iter_mut().enumerate() {
            track.position = (index + 1).to_string();
        }
    }
    (tracks, repeated)
}

fn tracklist_by_name(files: &[SourceFile]) -> Vec<GuessTrack> {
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

/// "01 - Title", "1. Title", "03 Title" → the number and the rest. "1-02 Title" is disc 1, track 2 and reads as
/// the position "1-2", the way Discogs writes it. Anything else is a title with no number.
fn split_track_number(stem: &str) -> (Option<String>, &str) {
    let trimmed = stem.trim_start();
    if let Some((position, rest)) = split_disc_and_track(trimmed) {
        return (Some(position), rest);
    }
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

/// "1-01 Title", "02-10 - Title" → ("1-1", "Title"), ("2-10", "Title"). A disc is one or two digits and a track
/// one to three, so a year ("2020-05-01") and a name that starts with a number and a dash ("2-Step") are not read
/// as a disc and track. Without this the disc number alone became the position, and every file of a disc shared it.
fn split_disc_and_track(text: &str) -> Option<(String, &str)> {
    let disc_len = text.bytes().take_while(u8::is_ascii_digit).count();
    if !(1..=2).contains(&disc_len) {
        return None;
    }
    let after_disc = text[disc_len..].strip_prefix('-')?;
    let track_len = after_disc.bytes().take_while(u8::is_ascii_digit).count();
    if !(1..=3).contains(&track_len) {
        return None;
    }
    let rest = after_disc[track_len..]
        .trim_start()
        .trim_start_matches(['.', '-', '_'])
        .trim_start();
    // The number is followed by a separator and a title, like the single-number form requires.
    let separated =
        after_disc[track_len..].starts_with(|c: char| c.is_whitespace() || matches!(c, '.' | '_'));
    if rest.is_empty() || !separated {
        return None;
    }
    let disc: u32 = text[..disc_len].parse().ok()?;
    let track: u32 = after_disc[..track_len].parse().ok()?;
    Some((format!("{disc}-{track}"), rest))
}

#[cfg(test)]
mod tests;
