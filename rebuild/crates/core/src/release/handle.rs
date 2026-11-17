use domain::{
    Context, Decision, History, Input, Rejected, Release, ReleaseId, SyncedRelease, Timestamp,
    decide,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};

use super::store::{load_release, save_release};
use crate::app::{App, Notice};
use crate::jobs::{Origin, enqueue};
use crate::store::{StoreError, WriterError};

#[derive(Debug, thiserror::Error)]
pub enum HandleError {
    #[error(transparent)]
    Rejected(#[from] Rejected),
    #[error("no release {0:?}")]
    UnknownRelease(ReleaseId),
    #[error(transparent)]
    Store(#[from] StoreError),
    #[error(transparent)]
    Writer(#[from] WriterError),
}

/// What a committed `handle` changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Committed {
    release: ReleaseId,
    changed: bool,
    enqueued: bool,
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
        let now = self.clock().now();
        let committed = self
            .writer()
            .call(move |conn| {
                in_transaction(conn, |conn| {
                    let before =
                        load_release(conn, release)?.ok_or(HandleError::UnknownRelease(release))?;
                    let decision = decide(&before, input, &Context { now })?;
                    write(conn, Some(&before), &decision, origin, now)
                })
            })
            .await??;
        self.after_commit(committed);
        Ok(())
    }

    /// A release from Discogs: created on first sight (every track wanted), otherwise merged through `decide`.
    pub async fn sync_release(
        &self,
        synced: SyncedRelease,
        origin: Origin,
    ) -> Result<ReleaseId, HandleError> {
        let now = self.clock().now();
        let committed = self
            .writer()
            .call(move |conn| {
                in_transaction(conn, |conn| {
                    if let Some(id) = release_for_discogs(conn, &synced)? {
                        let before =
                            load_release(conn, id)?.ok_or(HandleError::UnknownRelease(id))?;
                        let decision = decide(
                            &before,
                            Input::ReleaseSynced(Box::new(synced)),
                            &Context { now },
                        )?;
                        return write(conn, Some(&before), &decision, origin, now);
                    }
                    let release = Release::from_sync(next_release_id(conn)?, &synced);
                    let added = release
                        .tracks
                        .iter()
                        .map(|track| track.position.clone())
                        .collect();
                    let decision = Decision {
                        release,
                        jobs: Vec::new(),
                        history: vec![History::Synced {
                            added,
                            removed: Vec::new(),
                        }],
                    };
                    write(conn, None, &decision, origin, now)
                })
            })
            .await??;
        self.after_commit(committed);
        Ok(committed.release)
    }

    fn after_commit(&self, committed: Committed) {
        if committed.changed {
            self.announce(Notice::ReleaseChanged(committed.release));
        }
        if committed.enqueued {
            self.wake_jobs();
        }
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
    before: Option<&Release>,
    decision: &Decision,
    origin: Origin,
    now: Timestamp,
) -> Result<Committed, HandleError> {
    let release = decision.release.id;
    if before.is_some_and(|before| decision.is_noop(before)) {
        return Ok(Committed {
            release,
            changed: false,
            enqueued: false,
        });
    }
    save_release(conn, before, &decision.release)?;
    for job in &decision.jobs {
        enqueue(conn, job, origin, now)?;
    }
    append_history(conn, release, now, &decision.history)?;
    Ok(Committed {
        release,
        changed: true,
        enqueued: !decision.jobs.is_empty(),
    })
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
    synced: &SyncedRelease,
) -> Result<Option<ReleaseId>, StoreError> {
    let id = conn
        .query_row(
            "SELECT id FROM releases WHERE discogs_id = ?1",
            [synced.discogs.0],
            |row| row.get(0),
        )
        .optional()?;
    Ok(id.map(ReleaseId))
}

fn next_release_id(conn: &Connection) -> Result<ReleaseId, StoreError> {
    let id = conn.query_row("SELECT coalesce(max(id), 0) + 1 FROM releases", [], |row| {
        row.get(0)
    })?;
    Ok(ReleaseId(id))
}
