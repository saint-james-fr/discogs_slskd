//! Acquisition rank and what the release page derives from it: which source to take, which ones fall below the
//! floor, and when quality and completeness disagree enough to ask (contested, 8.3). Computed on read.

use std::cmp::Reverse;
use std::collections::HashMap;

use super::check::{FileCheck, SourceCheck, SourceVerdict, check_file, check_source};
use super::folders::classify;
use super::tracks::cover_tracklist;
use crate::peer::PeerFilters;
use crate::quality::QualityTier;
use crate::release::{Release, Track};
use crate::source::{FoundBy, Source};

/// A folder holding under this share of the fullest folder in its tier is a partial copy, in percent.
const PARTIAL_COPY_PERCENT: usize = 80;
/// Files a folder may lack before it counts as incomplete, as a share of the expected count, in percent.
const INCOMPLETE_PERCENT: usize = 80;
/// Below this, one missing file is a rounding error, not a missing track.
const MIN_EXPECTED_FILES: usize = 3;
/// Another tier holding this share of the top source's files (or more) makes the choice the user's, in percent.
const CONTESTED_MARGIN_PERCENT: usize = 120;
/// Tiers best first. Settings can put WAV and FLAC (or any tiers) in another order.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TierOrder([QualityTier; 6]);

impl Default for TierOrder {
    fn default() -> Self {
        Self::DEFAULT
    }
}

impl TierOrder {
    pub const DEFAULT: Self = Self(QualityTier::ALL);

    /// `None` unless every tier appears exactly once.
    pub fn new(order: [QualityTier; 6]) -> Option<Self> {
        QualityTier::ALL
            .iter()
            .all(|tier| order.iter().filter(|t| *t == tier).count() == 1)
            .then_some(Self(order))
    }

    pub fn tiers(&self) -> [QualityTier; 6] {
        self.0
    }

    pub fn rank(&self, tier: QualityTier) -> usize {
        self.0
            .iter()
            .position(|t| *t == tier)
            .unwrap_or(self.0.len())
    }

    /// Whether `tier` is at or above `floor` in this order. No floor admits anything.
    pub fn clears(&self, tier: QualityTier, floor: Option<QualityTier>) -> bool {
        floor.is_none_or(|floor| self.rank(tier) <= self.rank(floor))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RankRules {
    pub tier_order: TierOrder,
    pub floor: Option<QualityTier>,
}

impl Default for RankRules {
    fn default() -> Self {
        Self::DEFAULT
    }
}

impl RankRules {
    pub const DEFAULT: Self = Self {
        tier_order: TierOrder::DEFAULT,
        floor: None,
    };
}

/// A source's file with what is derived from it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AssessedFile {
    /// `None` for a file that is not audio (sources hold audio only, so only stored rows from an older rule).
    pub tier: Option<QualityTier>,
    pub check: FileCheck,
    /// Index into the release's tracks of the track this file holds.
    pub track: Option<usize>,
}

/// A source with its rank and everything the release page shows about it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RankedSource<'a> {
    pub source: &'a Source,
    /// 1 for the source to take.
    pub rank: usize,
    pub tier: QualityTier,
    pub verdict: SourceVerdict,
    pub files: Vec<AssessedFile>,
    /// For each of the release's tracks, the index of the file holding it. Empty without a tracklist.
    pub tracks: Vec<Option<usize>>,
    pub below_floor: bool,
    /// Well short of the fullest folder in the same tier.
    pub partial: bool,
}

impl RankedSource<'_> {
    /// Tracks this source holds; `None` without a tracklist.
    pub fn covered(&self) -> Option<usize> {
        (!self.tracks.is_empty()).then(|| self.tracks.iter().flatten().count())
    }

    /// Wanted tracks still missing from the library that this source holds.
    pub fn covers_wanted(&self, tracks: &[Track]) -> usize {
        if self.tracks.is_empty() {
            return 0;
        }
        tracks
            .iter()
            .enumerate()
            .filter(|(_, track)| track.wanted && !track.outcome.is_filed())
            .filter(|(index, _)| self.tracks.get(*index).is_some_and(Option::is_some))
            .count()
    }

    /// The rank that decides which source to take **for one track**. Folder coverage and fullness answer "which
    /// folder", not "which file": a partial FLAC can supply one track while the rest comes from a complete MP3.
    /// Everything else keeps the order `rank_sources` uses, including suspect last.
    pub(crate) fn track_order(&self, rules: RankRules, peers: &PeerFilters) -> TrackOrder {
        TrackOrder {
            non_sharer: peers.non_sharer.contains(&self.source.peer),
            suspect: self.verdict.check == SourceCheck::Suspect,
            tier: rules.tier_order.rank(self.tier),
            check: self.verdict.check,
            reputation: peers.reputation_tier(&self.source.peer),
            match_score: Reverse(self.source.match_score),
            upload_speed: Reverse(self.source.upload_speed),
            no_free_slot: !self.source.free_slot,
            queue_length: self.source.queue_length,
        }
    }
}

/// The Comparable part of [`RankedSource::track_order`], one field per rule in priority order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct TrackOrder {
    non_sharer: bool,
    suspect: bool,
    tier: usize,
    check: SourceCheck,
    reputation: u32,
    match_score: Reverse<u16>,
    upload_speed: Reverse<u64>,
    no_free_slot: bool,
    queue_length: u32,
}

/// Every source of the release, best first. A folder that holds none of the tracks is not a source at all and
/// never appears here (`holds_a_track`). Order: below the floor last, then suspect sources (none are kept
/// when found, but a tracklist edit can change the length a file is checked against); then tracks covered (with a
/// tracklist); tier in the user's order; size check (clean before unverified); a partial copy after the fuller
/// folder of the same tier; match score; peer speed, free slot, shortest queue.
pub fn rank_sources<'a>(
    release: &'a Release,
    rules: RankRules,
    peers: &PeerFilters,
) -> Vec<RankedSource<'a>> {
    let mut assessed: Vec<RankedSource<'a>> = release
        .sources
        .iter()
        .filter(|source| source.rejected_at.is_none())
        .filter(|source| !peers.offline_skipped.contains(&source.peer))
        .map(|source| assess(release, source, rules))
        // `assess` already mapped the folder onto the tracklist: a folder that carries none of the tracks is not a
        // source of this release (a search on a common name also returns other albums called that).
        .filter(|ranked| holds_a_track_in(release, &ranked.tracks))
        .collect();

    let mut fullest: HashMap<QualityTier, usize> = HashMap::new();
    for source in &assessed {
        let entry = fullest.entry(source.tier).or_default();
        *entry = (*entry).max(source.source.files.len());
    }
    for source in &mut assessed {
        let fullest = fullest.get(&source.tier).copied().unwrap_or_default();
        source.partial = source.source.files.len() * 100 < fullest * PARTIAL_COPY_PERCENT;
    }

    assessed.sort_by_key(|ranked| {
        (
            peers.non_sharer.contains(&ranked.source.peer),
            ranked.below_floor,
            ranked.verdict.check == SourceCheck::Suspect,
            Reverse(ranked.covers_wanted(&release.tracks)),
            rules.tier_order.rank(ranked.tier),
            ranked.verdict.check,
            ranked.partial,
            // S7: a peer that burned its queue ranks below one with a clean record — but only *after* everything that
            // says the source is better. Reputation is a tie-break, not an override: a burned FLAC still beats a clean
            // MP3, and a burned peer holding the whole album still beats a clean peer holding one track.
            peers.reputation_tier(&ranked.source.peer),
            Reverse(ranked.source.match_score),
            Reverse(ranked.source.upload_speed),
            !ranked.source.free_slot,
            ranked.source.queue_length,
        )
    });
    for (index, ranked) in assessed.iter_mut().enumerate() {
        ranked.rank = index + 1;
    }
    assessed
}

/// How many files a complete copy holds: the release's own track count when Discogs sent one (no peer can
/// inflate it with a longer edition), otherwise the lower median of the folders holding more than one file.
/// `None` for what looks like a single.
pub fn expected_file_count(file_counts: &[usize], track_count: Option<usize>) -> Option<usize> {
    if let Some(tracks) = track_count.filter(|tracks| *tracks > 0) {
        return Some(tracks);
    }
    let mut sizes: Vec<usize> = file_counts
        .iter()
        .copied()
        .filter(|count| *count >= 2)
        .collect();
    sizes.sort_unstable();
    sizes.get(sizes.len().checked_sub(1)? / 2).copied()
}

/// Well short of the expected count. A single or an EP has no expected count to fall short of.
pub fn is_incomplete(file_count: usize, expected: Option<usize>) -> bool {
    expected.is_some_and(|expected| {
        expected >= MIN_EXPECTED_FILES && file_count * 100 < expected * INCOMPLETE_PERCENT
    })
}

/// The top source is missing tracks a complete copy holds, and a source in another tier holds clearly more:
/// better quality against more tracks is the user's trade-off. Both halves are needed: more versions on another
/// edition is not a missing track, and a full-looking folder can still lack the B side.
pub fn is_contested(ranked: &[RankedSource<'_>], tracks: &[Track]) -> bool {
    let Some(top) = ranked.first() else {
        return false;
    };
    let track_count = (!tracks.is_empty()).then_some(tracks.len());
    let counts: Vec<usize> = ranked
        .iter()
        .map(|source| source.source.files.len())
        .collect();
    let top_files = top.source.files.len();
    if !is_incomplete(top_files, expected_file_count(&counts, track_count)) {
        return false;
    }
    ranked.iter().skip(1).any(|other| {
        if other.tier == top.tier {
            return false;
        }
        if track_count.is_some() {
            let top_covers = top.covers_wanted(tracks);
            let other_covers = other.covers_wanted(tracks);
            if other_covers > top_covers {
                return true;
            }
            other_covers == top_covers
                && other.source.files.len() * 100 >= top_files * CONTESTED_MARGIN_PERCENT
        } else {
            other.source.files.len() * 100 >= top_files * CONTESTED_MARGIN_PERCENT
        }
    })
}

fn assess<'a>(release: &Release, source: &'a Source, rules: RankRules) -> RankedSource<'a> {
    let tracks = tracks_held(&release.tracks, source);
    let mut file_tracks: Vec<Option<usize>> = vec![None; source.files.len()];
    for (track, file) in tracks.iter().enumerate() {
        if let Some(file) = file {
            file_tracks[*file] = Some(track);
        }
    }
    let files: Vec<AssessedFile> = source
        .files
        .iter()
        .zip(&file_tracks)
        .map(|(file, track)| {
            let discogs_length = track
                .and_then(|track| release.tracks[track].duration)
                .and_then(|duration| u32::try_from(duration.as_secs()).ok())
                .filter(|length| *length > 0);
            let peer_length = file.length_secs.filter(|length| *length > 0);
            let check = match (peer_length, discogs_length) {
                (Some(length), _) => check_file(file, Some(length)),
                (None, Some(length)) => {
                    let verdict = check_file(file, Some(length));
                    if verdict == FileCheck::Contradicted {
                        FileCheck::Inferred
                    } else {
                        verdict
                    }
                }
                (None, None) => check_file(file, None),
            };
            AssessedFile {
                tier: classify(&file.path, &file.extension, file.bit_rate),
                check,
                track: *track,
            }
        })
        .collect();
    let checks: Vec<FileCheck> = files.iter().map(|file| file.check).collect();
    let tier = dominant_tier(&files);
    RankedSource {
        source,
        rank: 0,
        tier,
        verdict: check_source(&checks),
        below_floor: !rules.tier_order.clears(tier, rules.floor),
        files,
        tracks,
        partial: false,
    }
}

/// Whether this source carries at least one of the release's tracks, mapping its files now. See
/// [`holds_a_track_in`].
pub(crate) fn holds_a_track(release: &Release, source: &Source) -> bool {
    holds_a_track_in(release, &tracks_held(&release.tracks, source))
}

/// Whether a source holding the files at these track indices carries at least one track of the release. A search
/// on a common name ("April") also returns every other album called April: a folder holding none of the tracks is
/// not a source of this release, so no report, plan or source limit counts it. Without a tracklist there is
/// nothing to check a folder against, and every search result stays a source until Discogs says what the release is.
fn holds_a_track_in(release: &Release, held: &[Option<usize>]) -> bool {
    release.tracks.is_empty() || held.iter().any(Option::is_some)
}

/// A release search's folder is mapped by title; a track search's file is the track it was searched for.
fn tracks_held(tracks: &[Track], source: &Source) -> Vec<Option<usize>> {
    if tracks.is_empty() {
        return Vec::new();
    }
    match &source.found_by {
        FoundBy::ReleaseSearch => {
            let titles: Vec<&str> = tracks.iter().map(|track| track.title.as_str()).collect();
            let paths: Vec<&str> = source.files.iter().map(|file| file.path.as_str()).collect();
            cover_tracklist(&titles, &paths)
        }
        FoundBy::TrackSearch(position) => tracks
            .iter()
            .map(|track| (&track.position == position && !source.files.is_empty()).then_some(0))
            .collect(),
    }
}

/// The tier most files share; ties go to the better tier (in the fixed order, as when the source was found).
fn dominant_tier(files: &[AssessedFile]) -> QualityTier {
    let mut counts: HashMap<QualityTier, usize> = HashMap::new();
    for tier in files.iter().filter_map(|file| file.tier) {
        *counts.entry(tier).or_default() += 1;
    }
    counts
        .into_iter()
        .max_by(|(tier_a, count_a), (tier_b, count_b)| {
            count_a.cmp(count_b).then(tier_b.cmp(tier_a))
        })
        .map_or(QualityTier::Other, |(tier, _)| tier)
}

/// Whether a source holds a size-contradicted file: S2 hides it.
pub(crate) fn is_suspect(release: &Release, source: &Source) -> bool {
    assess(release, source, RankRules::DEFAULT).verdict.check == SourceCheck::Suspect
}
