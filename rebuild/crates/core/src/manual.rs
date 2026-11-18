//! Manual search (P6): find a release on Discogs by typed words, and turn the pick into an "Other" release. The
//! release is created through `decide`, so its scope, tracks and timeline follow the same rules as everything else.

use domain::{DiscogsMatch, FetchedRelease, Input};

use crate::App;
use crate::collection::{Discogs, DiscogsError};
use crate::jobs::Origin;
use crate::release::HandleError;
use crate::store::StoreError;

/// Why a manual search could not run or a pick could not be kept.
#[derive(Debug, thiserror::Error)]
pub enum ManualError {
    #[error("a Discogs token is required")]
    NoToken,
    #[error("Discogs could not search: {0}")]
    Discogs(#[from] DiscogsError),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Release(#[from] HandleError),
    /// The re-picked release is one the library already holds in its own row, so the app opens that row instead of
    /// making a second copy of the same Discogs release.
    #[error("release {} already in your library", .release.0)]
    AlreadyHeld { release: domain::ReleaseId },
}

impl App {
    /// Releases matching the typed words, best first, as Discogs ranks them.
    pub async fn search_discogs(
        &self,
        discogs: &impl Discogs,
        query: &str,
        limit: u32,
    ) -> Result<Vec<DiscogsMatch>, ManualError> {
        let query = query.trim();
        if query.is_empty() {
            return Ok(Vec::new());
        }
        let token = self.discogs_token().await?.ok_or(ManualError::NoToken)?;
        Ok(discogs.search(&token, query, limit).await?)
    }

    /// Keeps the release the user picked as an "Other" release, with every track wanted. Returns its id.
    ///
    /// A release the library already holds is merged rather than duplicated, so re-picking one is safe (13.3).
    pub async fn keep_manual_release(
        &self,
        discogs: &impl Discogs,
        id: domain::DiscogsId,
    ) -> Result<domain::ReleaseId, ManualError> {
        let token = self.discogs_token().await?.ok_or(ManualError::NoToken)?;
        let fetched = discogs.release(&token, id).await?;
        self.keep_fetched_release(fetched).await
    }

    /// The same, for a release the caller already fetched (a fake in a test, or a cached pick).
    pub async fn keep_fetched_release(
        &self,
        fetched: FetchedRelease,
    ) -> Result<domain::ReleaseId, ManualError> {
        let discogs = fetched.discogs;
        // An id this library already knows is merged; a new one gets a row first, so `handle` has an aggregate.
        let known = self
            .read(move |conn| crate::release::store::release_id_for_discogs(conn, discogs))
            .await?;
        let id = match known {
            Some(id) => id,
            // The row is created on the writer, which is the only connection that may write.
            None => self
                .writer()
                .call(move |conn| crate::release::store::create_empty_release(conn))
                .await
                .map_err(StoreError::from)??,
        };
        self.handle(id, Input::ManualRelease(Box::new(fetched)), Origin::User)
            .await?;
        Ok(id)
    }

    /// "Not the release you meant?" (13.3): replaces the release's catalog and tracklist with another Discogs
    /// release, through `decide`, so filed tracks survive and the timeline says what happened.    ///
    /// A release the library already holds is not merged into this one — that would give the app two rows for one
    /// Discogs release. The caller opens the row it already had instead, which is why this returns the id to open.
    pub async fn repick_manual_release(
        &self,
        discogs: &impl Discogs,
        release: domain::ReleaseId,
        discogs_id: domain::DiscogsId,
    ) -> Result<domain::ReleaseId, ManualError> {
        let token = self.discogs_token().await?.ok_or(ManualError::NoToken)?;
        let held = self
            .read(move |conn| crate::release::store::release_id_for_discogs(conn, discogs_id))
            .await?;
        if let Some(other) = held.filter(|id| *id != release) {
            return Err(ManualError::AlreadyHeld { release: other });
        }
        let fetched = discogs.release(&token, discogs_id).await?;
        self.handle(
            release,
            Input::ManualRelease(Box::new(fetched)),
            Origin::User,
        )
        .await?;
        Ok(release)
    }
}

/// The keychain failing is a Discogs call that could not be made, not an app fault.
impl From<crate::secrets::SecretError> for ManualError {
    fn from(error: crate::secrets::SecretError) -> Self {
        Self::Discogs(DiscogsError::Unreachable(error.to_string()))
    }
}

impl App {
    /// Picks one of a lookup's suggestions (P6): the folder becomes an "Other" release whose tracklist is its own
    /// file names. No Discogs call is made — the link is optional and comes later — so this works with Discogs
    /// disconnected, which is the point of searching Soulseek first.
    pub async fn pick_suggestion(
        &self,
        suggestion: &domain::lookup::Suggestion,
        tracks: Vec<domain::lookup::GuessTrack>,
    ) -> Result<domain::ReleaseId, ManualError> {
        let (artist, title) = domain::lookup::guess_credit(&suggestion.directory);
        let id = self
            .writer()
            .call(move |conn| crate::release::store::create_empty_release(conn))
            .await
            .map_err(StoreError::from)??;
        let picked = domain::PickedFolder {
            artist,
            title,
            source: domain::Source {
                peer: suggestion.peer.clone(),
                directory: suggestion.directory.clone(),
                files: suggestion.files.clone(),
                free_slot: suggestion.free_slot,
                upload_speed: suggestion.upload_speed,
                queue_length: suggestion.queue_length,
                match_score: suggestion.match_score,
                found_by: domain::FoundBy::ReleaseSearch,
                rejected_at: None,
            },
            tracks: tracks
                .into_iter()
                .map(|track| domain::FetchedTrack {
                    position: domain::Position(track.position),
                    title: track.title,
                    duration: track
                        .duration_secs
                        .map(|secs| std::time::Duration::from_secs(u64::from(secs))),
                })
                .collect(),
        };
        self.handle(id, Input::PickedFolder(Box::new(picked)), Origin::User)
            .await?;
        Ok(id)
    }
}
