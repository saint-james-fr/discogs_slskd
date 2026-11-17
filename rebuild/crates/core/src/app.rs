use std::sync::Arc;

use domain::ReleaseId;
use tokio::sync::{Notify, broadcast};

use crate::clock::Clock;
use crate::jobs::{JobExecutor, Runner, RunnerConfig};
use crate::store::Writer;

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
    clock: Arc<dyn Clock>,
    notices: broadcast::Sender<Notice>,
    wake_jobs: Arc<Notify>,
}

impl App {
    pub fn new(writer: Writer, clock: Arc<dyn Clock>) -> Self {
        Self {
            writer,
            clock,
            notices: broadcast::Sender::new(NOTICE_BUFFER),
            wake_jobs: Arc::new(Notify::new()),
        }
    }

    pub fn writer(&self) -> &Writer {
        &self.writer
    }

    pub fn clock(&self) -> &Arc<dyn Clock> {
        &self.clock
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Notice> {
        self.notices.subscribe()
    }

    pub fn runner<E: JobExecutor>(&self, executor: Arc<E>, config: RunnerConfig) -> Runner<E> {
        Runner::new(
            self.writer.clone(),
            Arc::clone(&self.clock),
            Arc::clone(&self.wake_jobs),
            executor,
            config,
        )
    }

    pub(crate) fn announce(&self, notice: Notice) {
        // No subscriber is fine: nobody is looking.
        drop(self.notices.send(notice));
    }

    pub(crate) fn wake_jobs(&self) {
        self.wake_jobs.notify_one();
    }
}
