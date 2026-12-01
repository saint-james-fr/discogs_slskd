//! The notice stream the browser listens to: the same events the desktop forwards to its webview, shaped for SSE.
//!
//! A subscriber that falls behind gets "invalidate everything" rather than a gap it cannot see, exactly as the
//! desktop bridge does.

#![expect(
    clippy::disallowed_types,
    reason = "the event payload is the wire shape the webview's notice mapper already reads"
)]

use dss_core::Notice;
use serde_json::{Value, json};
use tokio::sync::broadcast;

use dss_runtime::Sink;

/// How many notices a lagging browser may fall behind before it is told to refetch instead.
const BUFFER: usize = 256;

/// The invalidate-everything event, used on connect, on a lagging subscriber, and when the stream starts.
#[must_use]
pub(crate) fn invalidate_all() -> Value {
    json!({ "kind": "invalidate_all" })
}

/// One core notice, in the shape `web/src/app/notices.ts` maps.
#[expect(
    clippy::needless_pass_by_value,
    reason = "the event takes the notice apart"
)]
fn event(notice: Notice) -> Value {
    match notice {
        Notice::ReleaseChanged(id) | Notice::JobsChanged(id) => match u32::try_from(id.0) {
            Ok(release) => json!({ "kind": "release_changed", "release": release }),
            Err(_) => invalidate_all(),
        },
        Notice::EngineChanged => json!({ "kind": "engine_changed" }),
        Notice::RankingChanged => json!({ "kind": "ranking_changed" }),
        Notice::SettingsChanged => json!({ "kind": "settings_changed" }),
    }
}

/// Pushes core notices into the SSE broadcast.
#[derive(Debug, Clone)]
pub(crate) struct BroadcastSink {
    sender: broadcast::Sender<Value>,
}

impl BroadcastSink {
    pub(crate) fn new(sender: broadcast::Sender<Value>) -> Self {
        Self { sender }
    }
}

impl Sink for BroadcastSink {
    fn notice(&self, notice: Notice) {
        self.sender.send(event(notice)).ok();
    }

    fn lost(&self) {
        self.sender.send(invalidate_all()).ok();
    }
}

/// The channel every SSE connection subscribes to.
pub(crate) fn channel() -> broadcast::Sender<Value> {
    broadcast::channel(BUFFER).0
}
