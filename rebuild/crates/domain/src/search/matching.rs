//! Whether a peer's folder is the release that was searched for, and how well it matches.

use std::collections::HashSet;

use super::query::{Basis, artist_variants, title_variants};
use super::text::{fold, has_phrase, normalize_for_match};

/// A full match scores this much; the catalog number adds [`CATALOG_BONUS`].
pub const FULL_MATCH: u16 = 1000;
pub const CATALOG_BONUS: u16 = 250;
/// Loose mode passes a folder holding this share of the wanted words (bonus included).
const LOOSE_THRESHOLD: u16 = 800;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum MatchMode {
    /// Artist and title must both appear as whole phrases.
    #[default]
    Strict,
    /// Most of the artist and title words must appear.
    Loose,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MatchRules {
    pub mode: MatchMode,
    /// A catalog number in the folder path adds to the score; it never replaces artist and title.
    pub catalog_signal: bool,
}

impl Default for MatchRules {
    fn default() -> Self {
        Self {
            mode: MatchMode::Strict,
            catalog_signal: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FolderMatch {
    pub passes: bool,
    /// In thousandths: [`FULL_MATCH`] for a full match, plus [`CATALOG_BONUS`] when the catalog number is there.
    pub score: u16,
    pub mode: MatchMode,
    pub catalog_hit: bool,
}

/// Judges one folder against what was searched for. The artist must be in the folder path; the title may be in
/// the path or in the file names, as any side of an "A / B" title. A basis with no artist (a typed query without
/// a dash) or a "Various" compilation only needs the title.
pub fn match_folder(
    folder_text: &str,
    file_names_text: &str,
    basis: &Basis,
    rules: MatchRules,
) -> FolderMatch {
    let artist = normalize_for_match(&basis.artist);
    let title = normalize_for_match(&basis.title);
    let is_various = artist == "various";
    let has_artist = !is_various && !artist.is_empty();
    let catalog_hit = rules.catalog_signal && has_phrase(folder_text, &fold(&basis.catalog_number));
    let bonus = if catalog_hit { CATALOG_BONUS } else { 0 };

    let (passes, score) = match rules.mode {
        MatchMode::Strict => {
            let artist_hit = !has_artist
                || artist_variants(&basis.artist)
                    .iter()
                    .any(|variant| has_phrase(folder_text, variant));
            let titles = title_variants(&basis.title);
            let title_hit = titles.iter().any(|variant| {
                has_phrase(folder_text, variant) || has_phrase(file_names_text, variant)
            });
            let passes = artist_hit && title_hit;
            (passes, if passes { FULL_MATCH } else { 0 } + bonus)
        }
        MatchMode::Loose => {
            let wanted_text = if is_various {
                title
            } else {
                let artist = artist_variants(&basis.artist).swap_remove(0);
                format!("{artist} {title}")
            };
            let wanted: Vec<&str> = wanted_text.split_whitespace().collect();
            let present: HashSet<&str> = folder_text
                .split_whitespace()
                .chain(file_names_text.split_whitespace())
                .collect();
            let found = wanted.iter().filter(|word| present.contains(*word)).count();
            let share = share_in_thousandths(found, wanted.len());
            (share + bonus >= LOOSE_THRESHOLD, share + bonus)
        }
    };
    FolderMatch {
        passes,
        score,
        mode: rules.mode,
        catalog_hit,
    }
}

/// A manual search is judged against the typed words too, since Soulseek was asked for exactly those; the
/// better of the two matches counts. Discogs may name a white label nothing like the way peers file it.
pub fn best_match(
    folder_text: &str,
    file_names_text: &str,
    release: &Basis,
    typed: Option<&Basis>,
    rules: MatchRules,
) -> FolderMatch {
    let primary = match_folder(folder_text, file_names_text, release, rules);
    match typed {
        Some(typed) => {
            let other = match_folder(folder_text, file_names_text, typed, rules);
            if other.score > primary.score {
                other
            } else {
                primary
            }
        }
        None => primary,
    }
}

fn share_in_thousandths(found: usize, wanted: usize) -> u16 {
    if wanted == 0 {
        return 0;
    }
    u16::try_from(found * usize::from(FULL_MATCH) / wanted).unwrap_or(FULL_MATCH)
}
