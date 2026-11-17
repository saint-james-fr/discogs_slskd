use std::sync::Arc;

use domain::ReleaseId;
use rusqlite::Connection;
use tokio::sync::{Notify, broadcast};

use crate::clock::Clock;
use crate::jobs::{JobExecutor, Runner, RunnerConfig};
use crate::release::Committed;
use crate::store::{Readers, StoreError, Writer};

/// What the UI hears about. Sent after commit, so a listener never sees a change that rolls back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Notice {
    ReleaseChanged(ReleaseId),
}

/// Slow listeners lag and resync (`RecvError::Lagged` → invalidate everything) rather than stall writers.
const NOTICE_BUFFER: usize = 1_024;

/// The running core: everything commands, queries and jobs share.
#[derive(Debug, Clone)]
pub struct App {
    writer: Writer,
    readers: Option<Arc<Readers>>,
    clock: Arc<dyn Clock>,
    announcer: Announcer,
}

/// Sends what a commit changed. Cheap to clone into a writer closure; both sends are synchronous and never block.
#[derive(Debug, Clone)]
pub(crate) struct Announcer {
    notices: broadcast::Sender<Notice>,
    wake_jobs: Arc<Notify>,
}

impl Announcer {
    pub(crate) fn committed(&self, committed: Committed) {
        if committed.changed {
            // No subscriber is fine: nobody is looking.
            drop(self.notices.send(Notice::ReleaseChanged(committed.release)));
        }
        if committed.enqueued {
            self.wake_jobs.notify_one();
        }
    }
}

impl App {
    /// Reads go through the writer until `with_readers` is called (an in-memory database has no second
    /// connection to read from).
    pub fn new(writer: Writer, clock: Arc<dyn Clock>) -> Self {
        Self {
            writer,
            readers: None,
            clock,
            announcer: Announcer {
                notices: broadcast::Sender::new(NOTICE_BUFFER),
                wake_jobs: Arc::new(Notify::new()),
            },
        }
    }

    #[must_use]
    pub fn with_readers(mut self, readers: Arc<Readers>) -> Self {
        self.readers = Some(readers);
        self
    }

    /// Runs a query. Queries see only committed state.
    pub async fn read<T, F>(&self, query: F) -> Result<T, StoreError>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, StoreError> + Send + 'static,
    {
        match &self.readers {
            Some(readers) => readers.read(query).await,
            None => self.writer.call(move |conn| query(conn)).await?,
        }
    }

    pub fn clock(&self) -> &Arc<dyn Clock> {
        &self.clock
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Notice> {
        self.announcer.notices.subscribe()
    }

    pub fn runner<E: JobExecutor>(&self, executor: Arc<E>, config: RunnerConfig) -> Runner<E> {
        Runner::new(
            self.writer.clone(),
            Arc::clone(&self.clock),
            Arc::clone(&self.announcer.wake_jobs),
            executor,
            config,
        )
    }

    pub(crate) fn writer(&self) -> &Writer {
        &self.writer
    }

    pub(crate) fn announcer(&self) -> Announcer {
        self.announcer.clone()
    }
}
