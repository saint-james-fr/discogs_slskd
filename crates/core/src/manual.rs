//! Manual search (P6), the write half: a finished lookup is kept here so a download takes the folder the page showed,
//! and turning that folder into an "Other" release goes through `decide` like every other change.
//!
//! Replaying the lookup to pick would be wrong twice over: the user would wait through a second search, and the
//! answers differ between runs, so the rank they clicked could name a different folder (or nothing). The lookup is
//! therefore the unit of identity here, and every download names one of its ranks.

use std::collections::VecDeque;
use std::sync::{MutexGuard, PoisonError};
use std::time::Duration;

use domain::{DiscogsMatch, FetchedRelease, FetchedTrack, Input, Position};

use crate::App;
use crate::collection::{Discogs, DiscogsError};
use crate::jobs::Origin;
use crate::release::HandleError;
use crate::store::StoreError;

/// How many finished lookups stay downloadable. A search is a question; its answers are worth keeping while the
/// user is reading them, and a page they left a while ago is not.
const KEPT_LOOKUPS: usize = 8;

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
    /// The page asked to download from a search the backend no longer holds (a restart, or nine searches later).
    #[error("that search has expired; search again")]
    UnknownSearch,
    /// A rank no longer exists in the stored lookup.
    #[error("that result is no longer offered; search again")]
    UnknownSuggestion,
    /// The re-picked release is one the library already holds in its own row, so the app opens that row instead of
    /// making a second copy of the same Discogs release.
    #[error("release {} already in your library", .release.0)]
    AlreadyHeld { release: domain::ReleaseId },
    /// The metadata landed in the store but rewriting a filed file's tags failed.
    #[error("the file tags could not be written: {0}")]
    Tags(String),
}

/// The finished lookups the page can still pick from, newest last.
///
/// A suggestion has no identity of its own — it is one answer to one query — so a pick cannot be replayed by asking
/// Soulseek again: answers differ between runs, ranks move, and the user would wait for a second search to get the
/// folder they already chose. The lookup therefore stays here, and a download names one of its ranks.
#[derive(Debug, Default)]
pub(crate) struct ManualSearches {
    next: u32,
    kept: VecDeque<(u32, domain::Lookup)>,
}

impl ManualSearches {
    fn add(&mut self, lookup: domain::Lookup) -> u32 {
        self.next = self.next.wrapping_add(1).max(1);
        let id = self.next;
        self.kept.push_back((id, lookup));
        while self.kept.len() > KEPT_LOOKUPS {
            self.kept.pop_front();
        }
        id
    }

    fn get(&self, id: u32) -> Option<domain::Lookup> {
        self.kept
            .iter()
            .find(|(kept, _)| *kept == id)
            .map(|(_, lookup)| lookup.clone())
    }
}

impl App {
    /// Keeps a finished lookup so its ranks can be downloaded without searching twice. Returns the id the page
    /// names when it picks.
    pub fn remember_lookup(&self, lookup: domain::Lookup) -> u32 {
        self.manual_searches().add(lookup)
    }

    fn stored_lookup(&self, search: u32) -> Option<domain::Lookup> {
        self.manual_searches().get(search)
    }

    fn manual_searches(&self) -> MutexGuard<'_, ManualSearches> {
        // A poisoned lock means a thread panicked while holding the cache. The data is a plain map, so recovering it
        // is better than refusing every later search.
        self.manual_cache()
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
    }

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

    /// The release as Discogs sends it, for a search that will be judged against its tracklist (P6's optional link).
    pub async fn fetch_manual_release(
        &self,
        discogs: &impl Discogs,
        id: domain::DiscogsId,
    ) -> Result<FetchedRelease, ManualError> {
        let token = self.discogs_token().await?.ok_or(ManualError::NoToken)?;
        Ok(discogs.release(&token, id).await?)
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
        let known = self
            .read(move |conn| crate::release::store::release_id_for_discogs(conn, discogs))
            .await?;
        match known {
            Some(id) => {
                self.handle(id, Input::ManualRelease(Box::new(fetched)), Origin::User)
                    .await?;
                Ok(id)
            }
            // The row is created on the writer in the same transaction as the decision, so a refused catalog leaves
            // no empty "Other" row behind.
            None => Ok(self
                .handle_new(Input::ManualRelease(Box::new(fetched)), Origin::User)
                .await?),
        }
    }

    /// Downloads one result of a stored lookup: the picked folder becomes an "Other" release, then its tracks are
    /// queued from that folder.
    ///
    /// `positions` names the catalog (or folder) tracks to take. Empty means every track the folder covers. The
    /// lookup is not replayed: the suggestion the user saw is the one downloaded.
    pub async fn download_suggestion(
        &self,
        search: u32,
        rank: usize,
        positions: Option<Vec<Position>>,
    ) -> Result<domain::ReleaseId, ManualError> {
        self.download_suggestion_with(search, rank, positions, false)
            .await
    }

    /// "Download anyway": the same download, without the title and length check on the whole-folder download. Only
    /// the page sends it, after a refusal named the file the matcher does not trust. Linked picks merge into the
    /// release the refused attempt already made, so one retry never leaves two rows.
    pub async fn download_suggestion_unverified(
        &self,
        search: u32,
        rank: usize,
        positions: Option<Vec<Position>>,
    ) -> Result<domain::ReleaseId, ManualError> {
        self.download_suggestion_with(search, rank, positions, true)
            .await
    }

    async fn download_suggestion_with(
        &self,
        search: u32,
        rank: usize,
        positions: Option<Vec<Position>>,
        allow_unverified: bool,
    ) -> Result<domain::ReleaseId, ManualError> {
        let lookup = self
            .stored_lookup(search)
            .ok_or(ManualError::UnknownSearch)?;
        let suggestion = lookup
            .suggestions
            .into_iter()
            .find(|suggestion| suggestion.rank == rank)
            .ok_or(ManualError::UnknownSuggestion)?;
        let source = domain::Source {
            peer: suggestion.peer.clone(),
            directory: suggestion.directory.clone(),
            files: suggestion.files.clone(),
            free_slot: suggestion.free_slot,
            upload_speed: suggestion.upload_speed,
            queue_length: suggestion.queue_length,
            match_score: suggestion.match_score,
            found_by: domain::FoundBy::ReleaseSearch,
            rejected_at: None,
        };

        // Linked to a Discogs release: the catalog names the tracks, and the picked folder is the answer to the
        // search for them. The release is created exactly as a collection pick would be, so the rest of the
        // pipeline — filing, tags, retries — is the same one.
        let id = if let Some(link) = lookup.catalog {
            let release = link.release;
            let id = self.keep_fetched_release(release.clone()).await?;
            let picked = domain::PickedFolder {
                artist: release.catalog.artist.clone(),
                title: release.catalog.title.clone(),
                source,
                tracks: release.tracks.clone(),
            };
            self.handle(id, Input::PickedFolder(Box::new(picked)), Origin::User)
                .await?;
            id
        } else {
            // No catalog: the folder's file names are the only tracklist there is.
            let (artist, title) = domain::guess_credit(&suggestion.directory);
            let tracks = domain::tracklist_with_repair(&suggestion.files)
                .0
                .into_iter()
                .map(|track| FetchedTrack {
                    position: Position(track.position),
                    title: track.title,
                    duration: track
                        .duration_secs
                        .map(|secs| Duration::from_secs(u64::from(secs))),
                })
                .collect();
            let picked = domain::PickedFolder {
                artist,
                title,
                source,
                tracks,
            };
            self.handle_new(Input::PickedFolder(Box::new(picked)), Origin::User)
                .await?
        };

        match positions {
            Some(positions) if !positions.is_empty() => {
                self.handle(id, Input::DownloadTracks { positions }, Origin::User)
                    .await?;
            }
            _ => {
                let input = if allow_unverified {
                    Input::DownloadBestUnverified
                } else {
                    Input::DownloadBest
                };
                self.handle(id, input, Origin::User).await?;
            }
        }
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

    /// Take a Discogs release as metadata only: artist, album, year, label, genres, styles, cover and the titles of
    /// the tracks already here. It does not link the release, change its tracklist or start a hunt; then it rewrites
    /// the tags of the files already filed for it, because the file is what the user keeps.
    pub async fn apply_discogs_metadata(
        &self,
        discogs: &impl Discogs,
        release: domain::ReleaseId,
        discogs_id: domain::DiscogsId,
    ) -> Result<u32, ManualError> {
        let token = self.discogs_token().await?.ok_or(ManualError::NoToken)?;
        let fetched = discogs.release(&token, discogs_id).await?;
        self.handle(
            release,
            Input::DiscogsMetadata(Box::new(fetched)),
            Origin::User,
        )
        .await?;

        let (row, filed) = self
            .read(move |conn| {
                let row = crate::release::store::load_release(conn, release)?;
                let filed: Vec<_> = crate::library::tools::filed_tracks(conn)?
                    .into_iter()
                    .filter(|track| track.release == release)
                    .collect();
                Ok::<_, StoreError>((row, filed))
            })
            .await?;
        let Some(row) = row else {
            return Ok(0);
        };
        let written = tokio::task::spawn_blocking(move || {
            let tagger = crate::library::FileTagWriter;
            let mut written = 0;
            for track in filed {
                let Some(found) = row.track(&Position(track.position.clone())) else {
                    continue;
                };
                let patch = crate::library::patch_for_track(
                    &row.catalog.artist,
                    &row.catalog.title,
                    &row.catalog,
                    &track.position,
                    &found.title,
                );
                if crate::library::TagWriter::apply(&tagger, &track.path, &patch).is_ok() {
                    written += 1;
                }
            }
            written
        })
        .await
        .map_err(|error| ManualError::Tags(error.to_string()))?;
        // The file is the point: put the matched cover where the folder can carry it, after the tags are written.
        let _cover = crate::library::cover::ensure_for_release(self, release).await;
        Ok(written)
    }
}

/// The keychain failing is a Discogs call that could not be made, not an app fault.
impl From<crate::secrets::SecretError> for ManualError {
    fn from(error: crate::secrets::SecretError) -> Self {
        Self::Discogs(DiscogsError::Unreachable(error.to_string()))
    }
}
