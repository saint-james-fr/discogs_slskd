use std::collections::BTreeSet;
use std::sync::Arc;

use domain::{
    Context, Decision, History, Input, ListedRelease, Rejected, Release, ReleaseId, Timestamp,
    TrackOutcome, decide,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};

use super::store::{insert_empty_release, load_release, save_release};
use crate::app::App;
use crate::jobs::{Origin, enqueue, withdraw};
use crate::peers::{
    DEFAULT_NON_SHARER_MEMORY_MS, DEFAULT_OFFLINE_SKIP_MS, accrue_skips, apply_signals,
    read_peer_filters,
};
use crate::settings::read_ranking;
use crate::store::StoreError;

#[derive(Debug, thiserror::Error)]
pub enum HandleError {
    #[error(transparent)]
    Rejected(#[from] Rejected),
    #[error("no release {0:?}")]
    UnknownRelease(ReleaseId),
    #[error(transparent)]
    Store(#[from] StoreError),
}

/// What a committed `handle` changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Committed {
    pub(crate) release: ReleaseId,
    pub(crate) changed: bool,
    pub(crate) enqueued: bool,
    pub(crate) library_disk: bool,
}

impl App {
    /// The only way release state changes: load, decide, save with the decision's jobs and history in one
    /// transaction on the writer thread, then announce.
    pub async fn handle(
        &self,
        release: ReleaseId,
        input: Input,
        origin: Origin,
    ) -> Result<(), HandleError> {
        self.decide_and_write(origin, move |conn| {
            load_release(conn, release)?
                .map(|before| (before, input))
                .ok_or(HandleError::UnknownRelease(release))
        })
        .await
        .map(drop)
    }

    /// A release on a Discogs collection or wantlist page: merged through `decide`, starting from
    /// `Release::empty` the first time. Tests only; the app lists through the sync job.
    #[cfg(any(debug_assertions, feature = "testing"))]
    pub async fn list_release(
        &self,
        listed: ListedRelease,
        origin: Origin,
    ) -> Result<ReleaseId, HandleError> {
        Ok(self.list(listed, origin).await?.release)
    }

    /// The first change to a release that does not exist yet: the row is created in the same transaction as the
    /// decision, so a refused input leaves nothing behind. That is what keeps a failed manual pick from showing up as
    /// an empty "Other" row.
    pub(crate) async fn handle_new(
        &self,
        input: Input,
        origin: Origin,
    ) -> Result<ReleaseId, HandleError> {
        let committed = self
            .decide_and_write(origin, move |conn| Ok((insert_empty_release(conn)?, input)))
            .await?;
        Ok(committed.release)
    }

    /// `list_release`, also saying whether the listing changed anything (how a sync knows a page held news).
    pub(crate) async fn list(
        &self,
        listed: ListedRelease,
        origin: Origin,
    ) -> Result<Committed, HandleError> {
        self.decide_and_write(origin, move |conn| {
            let before = match release_for_discogs(conn, &listed)? {
                Some(id) => load_release(conn, id)?.ok_or(HandleError::UnknownRelease(id))?,
                None => insert_empty_release(conn)?,
            };
            Ok((before, Input::ReleaseListed(Box::new(listed))))
        })
        .await
    }

    /// Removes a release and every row keyed to it. This is the one deletion of release state, run on the same writer
    /// as `handle`, in one transaction, and announced after commit.
    ///
    /// Files already filed stay on disk: this forgets the release, it does not touch the user's music.
    /// Deletes release rows directly (no `decide`). Architecture review #8.4: route through `Input::RemoveRelease` later.
    pub async fn remove_release(&self, release: ReleaseId) -> Result<(), HandleError> {
        let announcer = self.announcer();
        self.writer()
            .call(move |conn| {
                delete_release(conn, release)?;
                announcer.committed(Committed {
                    release,
                    changed: true,
                    enqueued: false,
                    library_disk: false,
                });
                Ok(())
            })
            .await
            .map_err(StoreError::from)?
    }

    /// Runs on the writer thread, inside one IMMEDIATE transaction. The clock is read there too, so history
    /// timestamps follow commit order. The notice and the job wake-up are sent right after commit, on that
    /// thread: a caller that stops waiting can't lose them.
    async fn decide_and_write(
        &self,
        origin: Origin,
        load: impl FnOnce(&Connection) -> Result<(Release, Input), HandleError> + Send + 'static,
    ) -> Result<Committed, HandleError> {
        let clock = Arc::clone(self.clock());
        let announcer = self.announcer();
        self.writer()
            .call(move |conn| {
                let committed = in_transaction(conn, |conn| {
                    let now = clock.now();
                    let (before, input) = load(conn)?;
                    accrue_skips(conn, now)?;
                    let ranking = read_ranking(conn)?;
                    let peers = read_peer_filters(conn, now)?;
                    let decision = decide(
                        &before,
                        input,
                        &Context {
                            now,
                            ranking,
                            peers,
                            offline_skip_window_ms: DEFAULT_OFFLINE_SKIP_MS,
                            non_sharer_memory_ms: DEFAULT_NON_SHARER_MEMORY_MS,
                        },
                    )?;
                    write(conn, &before, &decision, origin, now)
                })?;
                announcer.committed(committed);
                Ok(committed)
            })
            .await
            .map_err(StoreError::from)?
    }
}

fn in_transaction(
    conn: &mut Connection,
    work: impl FnOnce(&Connection) -> Result<Committed, HandleError>,
) -> Result<Committed, HandleError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(StoreError::from)?;
    let committed = work(&tx)?;
    tx.commit().map_err(StoreError::from)?;
    Ok(committed)
}

fn write(
    conn: &Connection,
    before: &Release,
    decision: &Decision,
    origin: Origin,
    now: Timestamp,
) -> Result<Committed, HandleError> {
    let release = decision.release.id;
    if decision.is_noop(before) {
        return Ok(Committed {
            release,
            changed: false,
            enqueued: false,
            library_disk: false,
        });
    }
    let saved = decision.release != *before;
    let library_disk = saved && library_disk_changed(before, &decision.release);
    if saved {
        save_release(conn, Some(before), &decision.release)?;
    }
    let mut withdrawn = false;
    for job in &decision.withdraw {
        withdrawn |= withdraw(conn, job)?;
    }
    let mut enqueued = false;
    for job in &decision.jobs {
        enqueued |= enqueue(conn, job, origin, now)?.is_some();
    }
    apply_signals(conn, now, &decision.peer_signals)?;
    append_history(conn, release, now, &decision.history)?;
    Ok(Committed {
        release,
        // History and the release's queued searches show on its page even when the aggregate is the same.
        changed: saved
            || withdrawn
            || enqueued
            || !decision.history.is_empty()
            || !decision.peer_signals.is_empty(),
        enqueued,
        library_disk,
    })
}

fn library_disk_changed(before: &Release, after: &Release) -> bool {
    if before.library_folder != after.library_folder {
        return true;
    }
    filed_paths(before) != filed_paths(after)
}

fn filed_paths(release: &Release) -> BTreeSet<(String, String)> {
    release
        .tracks
        .iter()
        .filter_map(|track| {
            let TrackOutcome::Filed { path, .. } = &track.outcome else {
                return None;
            };
            Some((track.position.0.clone(), path.clone()))
        })
        .collect()
}

/// Deletes the aggregate and what hangs off it. Tracks, transfers, sources, facets and history cascade from
/// `releases`; samples and jobs carry no foreign key to it, so they are named here.
fn delete_release(conn: &mut Connection, release: ReleaseId) -> Result<(), HandleError> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(StoreError::from)?;
    let exists: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM releases WHERE id = ?1)",
            [release.0],
            |row| row.get(0),
        )
        .map_err(StoreError::from)?;
    if !exists {
        return Err(HandleError::UnknownRelease(release));
    }
    tx.execute(
        "DELETE FROM transfer_samples WHERE transfer_id IN
         (SELECT id FROM transfers WHERE release_id = ?1)",
        [release.0],
    )
    .map_err(StoreError::from)?;
    // A queued search must not wake up against a release that no longer exists.
    tx.execute("DELETE FROM jobs WHERE release_id = ?1", [release.0])
        .map_err(StoreError::from)?;
    tx.execute("DELETE FROM releases WHERE id = ?1", [release.0])
        .map_err(StoreError::from)?;
    tx.commit().map_err(StoreError::from)?;
    Ok(())
}

fn append_history(
    conn: &Connection,
    release: ReleaseId,
    at: Timestamp,
    entries: &[History],
) -> Result<(), StoreError> {
    let mut statement = conn.prepare_cached(
        "INSERT INTO release_history (release_id, at, entry) VALUES (?1, ?2, ?3)",
    )?;
    for entry in entries {
        statement.execute((release.0, at.0, serde_json::to_string(entry)?))?;
    }
    Ok(())
}

fn release_for_discogs(
    conn: &Connection,
    listed: &ListedRelease,
) -> Result<Option<ReleaseId>, StoreError> {
    let id = conn
        .query_row(
            "SELECT id FROM releases WHERE discogs_id = ?1",
            [listed.discogs.0],
            |row| row.get(0),
        )
        .optional()?;
    Ok(id.map(ReleaseId))
}

#[cfg(test)]
mod library_disk_tests {
    use domain::{FileId, HuntState, Position, Release, ReleaseId, Timestamp, Track, TrackOutcome};

    use super::{filed_paths, library_disk_changed};

    fn track(position: &str, path: Option<&str>) -> Track {
        Track {
            position: Position::from(position),
            title: position.into(),
            duration: None,
            wanted: true,
            outcome: path.map_or(TrackOutcome::Missing, |file| TrackOutcome::Filed {
                file: FileId(1),
                path: file.into(),
            }),
            query_memory: None,
            hunt: None,
            retry: None,
        }
    }

    #[test]
    fn library_disk_false_for_hunt_only_change() {
        let before = Release {
            tracks: vec![track("A1", Some("/library/a1.flac"))],
            ..Release::empty(ReleaseId(1))
        };
        let mut after = before.clone();
        after.hunt = HuntState::Hunting {
            since: Timestamp(1),
        };
        assert!(!library_disk_changed(&before, &after));
    }

    #[test]
    fn library_disk_true_when_a_track_is_filed() {
        let before = Release {
            tracks: vec![track("A1", None)],
            ..Release::empty(ReleaseId(1))
        };
        let after = Release {
            tracks: vec![track("A1", Some("/library/a1.flac"))],
            library_folder: Some("/album".into()),
            ..before.clone()
        };
        assert!(library_disk_changed(&before, &after));
        assert_ne!(filed_paths(&before), filed_paths(&after));
    }
}
