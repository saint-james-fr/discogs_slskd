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

/// One server-sent event: the name the browser listens for, and the payload.
#[derive(Debug, Clone)]
pub(crate) struct Streamed {
    pub(crate) name: &'static str,
    pub(crate) data: Value,
}

impl Streamed {
    pub(crate) fn notice(data: Value) -> Self {
        Self {
            name: "notice",
            data,
        }
    }
}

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
        Notice::ReleaseChanged {
            release,
            library_disk,
        } => match u32::try_from(release.0) {
            Ok(id) => json!({
                "kind": "release_changed",
                "release": id,
                "library_disk": library_disk,
            }),
            Err(_) => invalidate_all(),
        },
        Notice::JobsChanged(id) => match u32::try_from(id.0) {
            Ok(release) => json!({
                "kind": "release_changed",
                "release": release,
                "library_disk": false,
            }),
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
    sender: broadcast::Sender<Streamed>,
}

impl BroadcastSink {
    pub(crate) fn new(sender: broadcast::Sender<Streamed>) -> Self {
        Self { sender }
    }
}

impl Sink for BroadcastSink {
    fn notice(&self, notice: Notice) {
        self.sender.send(Streamed::notice(event(notice))).ok();
    }

    fn lost(&self) {
        self.sender.send(Streamed::notice(invalidate_all())).ok();
    }
}

/// The channel every SSE connection subscribes to.
pub(crate) fn channel() -> broadcast::Sender<Streamed> {
    broadcast::channel(BUFFER).0
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_settings_notice_names_its_kind() {
        let data = event(Notice::SettingsChanged);
        assert_eq!(data["kind"], "settings_changed");
    }

    #[test]
    fn the_sink_hands_the_browser_a_named_event() {
        let (sender, mut receiver) = broadcast::channel(4);
        let sink = BroadcastSink::new(sender);
        sink.notice(Notice::SettingsChanged);
        let streamed = receiver.try_recv().expect("one event");
        assert_eq!(streamed.name, "notice");
        assert_eq!(streamed.data["kind"], "settings_changed");

        sink.lost();
        let reset = receiver.try_recv().expect("the reset");
        assert_eq!(reset.name, "notice");
        assert_eq!(reset.data["kind"], "invalidate_all");
    }
}
