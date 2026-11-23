//! The auto scope's filter (story 7.2, the M4 deferral): the library's own filter vocabulary, saved as settings and
//! read by every pass. Stored as JSON so the fields stay typed and one row describes the whole scope.

use serde::{Deserialize, Serialize};

use crate::release::list::{AsciiUpper, Decade, Letter, ListQuery, SortKey};
use crate::settings::{Preferences, Settings};
use domain::{ReleaseStatus, Scope};

/// The filter the auto stages work within. Every field is what the library list already understands, so the page can
/// offer the same controls and `auto_query` can build the same query.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AutoScope {
    /// Only a release with this status is fed. `None` means "whatever the stage acts on".
    pub status: Option<StatusName>,
    pub genre: Option<String>,
    /// The finer Discogs axis ("House", "IDM"). A release can carry several; one is enough to match.
    pub style: Option<String>,
    /// The first year of a decade; `None` for any.
    pub decade: Option<u16>,
    /// Only releases whose year is unknown.
    pub unknown_decade: bool,
    /// A first letter, or `#` for anything that is not A–Z.
    pub letter: Option<char>,
    /// Words matched as prefixes against artist and title, accents ignored.
    pub text: Option<String>,
}

/// A status as the filter stores it, so a filter saved by one version still reads in the next.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StatusName {
    NoTracks,
    NothingWanted,
    Complete,
    Transferring,
    CandidatesFound,
    Hunting,
    NotHunted,
}

impl StatusName {
    const fn of(status: ReleaseStatus) -> Self {
        match status {
            ReleaseStatus::NoTracks => Self::NoTracks,
            ReleaseStatus::NothingWanted => Self::NothingWanted,
            ReleaseStatus::Complete => Self::Complete,
            ReleaseStatus::Transferring => Self::Transferring,
            ReleaseStatus::CandidatesFound => Self::CandidatesFound,
            ReleaseStatus::Hunting => Self::Hunting,
            ReleaseStatus::NotHunted => Self::NotHunted,
        }
    }

    const fn status(self) -> ReleaseStatus {
        match self {
            Self::NoTracks => ReleaseStatus::NoTracks,
            Self::NothingWanted => ReleaseStatus::NothingWanted,
            Self::Complete => ReleaseStatus::Complete,
            Self::Transferring => ReleaseStatus::Transferring,
            Self::CandidatesFound => ReleaseStatus::CandidatesFound,
            Self::Hunting => ReleaseStatus::Hunting,
            Self::NotHunted => ReleaseStatus::NotHunted,
        }
    }
}

impl AutoScope {
    /// The library query this scope means, combined with the collection/wantlist widening. A scope with no fields is
    /// the whole collection, which is the default.
    #[must_use]
    pub fn query(&self, preferences: &Preferences) -> ListQuery {
        ListQuery {
            scope: Some(Scope::Collection),
            include_wantlist: preferences.auto_include_wantlist,
            status: self.status.map(StatusName::status),
            genre: self.genre.clone(),
            style: self.style.clone(),
            decade: if self.unknown_decade {
                Some(Decade::Unknown)
            } else {
                self.decade.map(Decade::Of)
            },
            letter: self
                .letter
                .map(|letter| AsciiUpper::new(letter).map_or(Letter::Other, Letter::Alpha)),
            text: self.text.clone(),
            sort: SortKey::Artist,
            offset: 0,
            limit: 0,
        }
    }
}

/// The saved scope, from settings. A row that cannot be read is the whole collection: a broken filter must not stop
/// automation, and the page shows what was saved.
#[must_use]
pub fn read_scope(settings: &Settings) -> AutoScope {
    settings
        .auto_scope
        .as_deref()
        .and_then(|json| serde_json::from_str(json).ok())
        .unwrap_or_default()
}

/// The settings rows that save a scope. A default scope removes the row, so "no filter" is the absence of one.
#[must_use]
pub fn scope_changes(scope: &AutoScope) -> Vec<(&'static str, Option<String>)> {
    let value = if *scope == AutoScope::default() {
        None
    } else {
        serde_json::to_string(scope).ok()
    };
    vec![("preferences.auto_scope", value)]
}

/// The status name for a filter, so the DTO layer does not keep its own copy of the mapping.
#[must_use]
pub const fn status_name(status: ReleaseStatus) -> StatusName {
    StatusName::of(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_library_axis_reaches_the_query() {
        let scope = AutoScope {
            status: Some(StatusName::NotHunted),
            genre: Some("Electronic".to_owned()),
            style: Some("House".to_owned()),
            decade: Some(1990),
            unknown_decade: false,
            letter: Some('b'),
            text: Some("tender".to_owned()),
        };
        let query = scope.query(&Preferences::default());
        assert_eq!(query.status, Some(ReleaseStatus::NotHunted));
        assert_eq!(query.genre.as_deref(), Some("Electronic"));
        assert_eq!(query.style.as_deref(), Some("House"));
        assert_eq!(query.decade, Some(Decade::Of(1990)));
        assert_eq!(
            query.letter,
            Some(Letter::Alpha(AsciiUpper::new('B').unwrap()))
        );
        assert_eq!(query.text.as_deref(), Some("tender"));
    }
}
