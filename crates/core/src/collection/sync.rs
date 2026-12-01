//! The `DiscogsSync` job: Discogs lists in, through `App::list`.

use domain::{DiscogsId, JobPayload, ReleaseId, Timestamp};
use rusqlite::{Connection, TransactionBehavior};

use super::{Discogs, DiscogsList, DiscogsToken, Page};
use crate::app::App;
use crate::jobs::{JobError, Origin, enqueue};
use crate::settings::store::{synced_until, synced_until_change, write};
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
    /// Collection first, then wantlist, newest additions first.
    ///
    /// An incremental sync stops at the first page that changed nothing and reaches what the last completed sync
    /// of that list saw (`synced_until`). The mark only moves once a list is done, so a run that failed halfway
    /// is walked again past the pages it never reached.
    pub(crate) async fn sync_discogs_lists(
        &self,
        discogs: &impl Discogs,
        run: SyncRun<'_>,
    ) -> Result<(), JobError> {
        for list in [DiscogsList::Collection, DiscogsList::Wantlist] {
            let mark = self.read(move |conn| synced_until(conn, list)).await?;
            let mut newest = mark;
            let mut page = 1;
            loop {
                let Page { releases, pages } =
                    discogs.page(run.token, run.username, list, page).await?;
                let mut news = false;
                let mut reached_mark = releases.is_empty();
                for listed in releases {
                    newest = newest.max(listed.added_at);
                    reached_mark |= mark.is_some() && listed.added_at <= mark;
                    news |= self.list(listed, run.origin).await?.changed;
                }
                if page >= pages || !(run.full || news || !reached_mark) {
                    break;
                }
                page += 1;
            }
            self.save_mark(list, newest).await?;
        }
        if run.full {
            self.queue_fetches(Fetches::All, run.origin).await?;
        }
        Ok(())
    }

    async fn save_mark(
        &self,
        list: DiscogsList,
        newest: Option<Timestamp>,
    ) -> Result<(), StoreError> {
        self.writer()
            .call(move |conn| write(conn, &[synced_until_change(list, newest)], None))
            .await??;
        Ok(())
    }

    /// Queues tracklist fetches. `All` is how a tracklist Discogs changed reaches the app; `Missing` gives a
    /// fetch that ran out of attempts another chance.
    pub(crate) async fn queue_fetches(
        &self,
        fetches: Fetches,
        origin: Origin,
    ) -> Result<(), StoreError> {
        let now = self.clock().now();
        let enqueued = self
            .writer()
            .call(move |conn| enqueue_fetches(conn, fetches, origin, now))
            .await??;
        if enqueued {
            self.announcer().enqueued();
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Fetches {
    All,
    Missing,
}

fn enqueue_fetches(
    conn: &mut Connection,
    fetches: Fetches,
    origin: Origin,
    now: Timestamp,
) -> Result<bool, StoreError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let sql = match fetches {
        Fetches::All => "SELECT id, discogs_id FROM releases WHERE discogs_id IS NOT NULL",
        Fetches::Missing => {
            "SELECT id, discogs_id FROM releases WHERE discogs_id IS NOT NULL AND tracklist_fetched = 0"
        }
    };
    let releases: Vec<(i64, i64)> = tx
        .prepare(sql)?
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
