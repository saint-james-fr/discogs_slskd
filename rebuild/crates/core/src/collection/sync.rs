//! The `DiscogsSync` job: Discogs lists in, through `App::list`.

use domain::{DiscogsId, JobPayload, ReleaseId, Timestamp};
use rusqlite::{Connection, TransactionBehavior};

use super::{Discogs, DiscogsList, DiscogsToken, Page};
use crate::app::App;
use crate::jobs::{JobError, Origin, enqueue};
use crate::store::StoreError;

/// Who to sync and how far.
#[derive(Debug)]
pub(crate) struct SyncRun<'a> {
    pub(crate) token: &'a DiscogsToken,
    pub(crate) username: &'a str,
    pub(crate) full: bool,
    pub(crate) origin: Origin,
}

impl App {
    /// Collection first, then wantlist, newest additions first. A re-run after a failure starts over: listing a
    /// release again changes nothing, so the pages already done cost requests, not writes.
    pub(crate) async fn sync_discogs_lists(
        &self,
        discogs: &impl Discogs,
        run: SyncRun<'_>,
    ) -> Result<(), JobError> {
        for list in [DiscogsList::Collection, DiscogsList::Wantlist] {
            let mut page = 1;
            loop {
                let Page { releases, pages } =
                    discogs.page(run.token, run.username, list, page).await?;
                let mut news = false;
                for listed in releases {
                    news |= self.list(listed, run.origin).await?.changed;
                }
                if page >= pages || !(run.full || news) {
                    break;
                }
                page += 1;
            }
        }
        if run.full {
            self.refetch_tracklists(run.origin).await?;
        }
        Ok(())
    }

    /// Queues a tracklist fetch for every release from Discogs: how a tracklist Discogs changed reaches the app.
    async fn refetch_tracklists(&self, origin: Origin) -> Result<(), StoreError> {
        let now = self.clock().now();
        let enqueued = self
            .writer()
            .call(move |conn| enqueue_fetches(conn, origin, now))
            .await??;
        if enqueued {
            self.announcer().enqueued();
        }
        Ok(())
    }
}

fn enqueue_fetches(
    conn: &mut Connection,
    origin: Origin,
    now: Timestamp,
) -> Result<bool, StoreError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let releases: Vec<(i64, i64)> = tx
        .prepare("SELECT id, discogs_id FROM releases WHERE discogs_id IS NOT NULL")?
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let mut enqueued = false;
    for (release, discogs) in releases {
        let payload = JobPayload::FetchRelease {
            release: ReleaseId(release),
            discogs: DiscogsId(discogs),
        };
        enqueued |= enqueue(&tx, &payload, origin, now)?.is_some();
    }
    tx.commit()?;
    Ok(enqueued)
}
