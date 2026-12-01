//! The notice bridge: one subscription to `App`'s broadcast, forwarded to whatever a shell can deliver.
//!
//! The desktop app emits to one webview; the daemon pushes the same stream over SSE. Both are a `Sink`, so the
//! loop that reads the broadcast and handles a lagging listener exists once.

use std::sync::Arc;

use dss_core::App;
use dss_core::Notice;
use tokio::sync::broadcast::error::RecvError;
use tokio_util::sync::CancellationToken;
use tracing::warn;

/// Where notices go. Implemented by each shell: a webview emit (desktop), an SSE hub (daemon).
pub trait Sink: Send + Sync + 'static {
    /// A committed change. The core sends these after commit, so a listener never sees a rolled-back state.
    fn notice(&self, notice: Notice);

    /// The listener fell behind and notices were dropped: every client should refetch what it shows.
    fn lost(&self);
}

/// Forwards core notices to `sink` until the token fires. A lagging listener is told to reset rather than stall
/// the writer.
pub async fn forward(app: App, sink: Arc<dyn Sink>, cancel: CancellationToken) {
    let mut notices = app.subscribe();
    loop {
        let notice = tokio::select! {
            () = cancel.cancelled() => return,
            received = notices.recv() => match received {
                Ok(notice) => notice,
                Err(RecvError::Lagged(missed)) => {
                    warn!(missed, "notice bridge lagged");
                    sink.lost();
                    continue;
                }
                Err(RecvError::Closed) => return,
            },
        };
        sink.notice(notice);
    }
}
