//! Search, before any I/O: what to ask Soulseek for, how answers are grouped and classified, whether a folder is
//! the release, and which tracks its files are.

mod check;
mod credited;
mod folders;
mod matching;
mod query;
mod rank;
mod text;
mod tracks;

pub use check::{FileCheck, SourceCheck, SourceVerdict, check_file, check_source};
pub use credited::is_credited_variant;
pub use folders::{
    Folder, FolderFile, MP3_GOOD_KBPS, PeerAnswer, SharedFile, base_name, classify, directory_of,
    extension_of, folders_of, track_folders_of,
};
pub use matching::{
    CATALOG_BONUS, FULL_MATCH, FolderMatch, MatchMode, MatchRules, best_match, match_folder,
};
pub use query::{
    Basis, artist_variants, release_queries, search_text, search_text_variants, split_artist_title,
    title_variants, track_queries,
};
pub(crate) use rank::is_suspect;
pub use rank::{
    AssessedFile, RankRules, RankedSource, TierOrder, comparison_columns, expected_file_count,
    is_contested, is_incomplete, rank_sources,
};
pub use text::{fold, normalize_for_match, strip_discogs_suffix, without_discogs_numbers};
pub use tracks::{cover_tracklist, exact_track_title, library_stem, loose_track_key, track_key};
