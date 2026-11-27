//! Comparing the store's tracklist with a fresh Discogs one, and replacing it without losing files.
//!
//! The store can drift from Discogs (an old import wrote 12 rows for a 6-track album). A sync fetch repairs it by
//! position and keeps unmatched filed rows; a **refresh** from the health page is authoritative: files follow their
//! title to the new position, then rows Discogs no longer lists are dropped.

use std::collections::{BTreeMap, BTreeSet};

use domain::{DiscogsId, FetchedRelease, Input, ReleaseId};

use crate::App;
use crate::jobs::Origin;
use crate::release::store::load_release;
use crate::store::StoreError;

#[derive(Debug, thiserror::Error)]
pub enum TracklistError {
    #[error("release {0:?} not found")]
    UnknownRelease(ReleaseId),
    #[error("the release is not linked to a Discogs pressing")]
    NotLinked,
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error("the refresh was refused: {0}")]
    Refused(String),
}

/// How the store's tracklist compares to Discogs'.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TracklistCheck {
    pub stored: usize,
    pub discogs: usize,
    pub positions_match: bool,
    pub titles_match: bool,
    pub only_in_store: Vec<String>,
    pub only_on_discogs: Vec<String>,
}

impl App {
    /// The Discogs pressing the release is linked to, if any.
    pub async fn discogs_of(&self, release: ReleaseId) -> Result<Option<DiscogsId>, StoreError> {
        self.read(move |conn| Ok(load_release(conn, release)?.and_then(|row| row.discogs)))
            .await
    }

    /// Compares the stored tracklist with `fetched`, by position and by title at the positions both share.
    pub async fn check_tracklist(
        &self,
        release: ReleaseId,
        fetched: &FetchedRelease,
    ) -> Result<TracklistCheck, TracklistError> {
        let row = self
            .read(move |conn| load_release(conn, release))
            .await?
            .ok_or(TracklistError::UnknownRelease(release))?;
        let stored: BTreeMap<&str, &str> = row
            .tracks
            .iter()
            .map(|track| (track.position.0.as_str(), track.title.as_str()))
            .collect();
        let discogs: BTreeMap<&str, &str> = fetched
            .tracks
            .iter()
            .map(|track| (track.position.0.as_str(), track.title.as_str()))
            .collect();
        let stored_positions: BTreeSet<&str> = stored.keys().copied().collect();
        let discogs_positions: BTreeSet<&str> = discogs.keys().copied().collect();
        let only_in_store = stored_positions
            .difference(&discogs_positions)
            .map(|position| (*position).to_owned())
            .collect();
        let only_on_discogs = discogs_positions
            .difference(&stored_positions)
            .map(|position| (*position).to_owned())
            .collect();
        let titles_match = stored_positions
            .intersection(&discogs_positions)
            .all(|position| {
                crate::library::track_title::fold_text(stored[position])
                    == crate::library::track_title::fold_text(discogs[position])
            });
        Ok(TracklistCheck {
            stored: stored.len(),
            discogs: discogs.len(),
            positions_match: stored_positions == discogs_positions,
            titles_match,
            only_in_store,
            only_on_discogs,
        })
    }

    /// Makes `fetched` the tracklist: files are carried to their new positions by title, then unlisted rows are
    /// dropped. This is the health page's "Refresh tracklist", not the sync's conservative merge.
    pub async fn replace_tracklist(
        &self,
        release: ReleaseId,
        fetched: FetchedRelease,
    ) -> Result<(), TracklistError> {
        self.handle(
            release,
            Input::TracklistReplaced(Box::new(fetched)),
            Origin::User,
        )
        .await
        .map_err(|error| TracklistError::Refused(error.to_string()))?;
        Ok(())
    }
}
