//! Peer control for `just scratch`: a small HTTP API that changes what the fake Soulseek network does while the
//! app runs. It has no authentication, so it binds 127.0.0.1 only, and the scratch app serves it in debug builds
//! only.
//!
//! ```text
//! curl 127.0.0.1:5279/peers
//! curl -X PATCH 127.0.0.1:5279/peers/vinyl-keeper -H 'content-type: application/json' -d '{"online":false}'
//! curl -X PUT 127.0.0.1:5279/engine -H 'content-type: application/json' -d '{"state":"logged_out"}'
//! ```

use std::future::Future;
use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use dss_core::App;
use dss_core::engine::EngineState;
use serde::{Deserialize, Serialize};
use tokio::net::TcpListener;

use crate::slskd::{FakePeer, FakeSlskd};

/// Next to the bundled slskd's 5230/5231 and Vite's 5273; nothing else of the app's listens here.
pub const PEER_CONTROL_ADDR: &str = "127.0.0.1:5279";

const HELP: &str = "darksoulseek scratch peer control
GET   /peers                    every fake peer
POST  /peers                    a new peer: {\"name\", \"albums\": [{\"folder\", \"titles\", \"extension\"}], ...}
PATCH /peers/{name}             {\"online\", \"free_slot\", \"queue_length\", \"upload_speed\"}, any of them
PUT   /engine                   {\"state\": \"ready\" | \"logged_out\" | \"down\"}
POST  /searches/hold            searches stay in progress until released
POST  /searches/release         running searches finish on their next poll
";

#[derive(Debug, Clone)]
struct Control {
    app: App,
    slskd: Arc<FakeSlskd>,
}

/// What a peer looks like from outside.
#[derive(Debug, Serialize)]
struct PeerView {
    name: String,
    online: bool,
    free_slot: bool,
    queue_length: u32,
    upload_speed: u64,
    files: usize,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct PeerChange {
    online: Option<bool>,
    free_slot: Option<bool>,
    queue_length: Option<u32>,
    upload_speed: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct NewPeer {
    name: String,
    albums: Vec<Album>,
    #[serde(flatten)]
    change: PeerChange,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct Album {
    folder: String,
    titles: Vec<String>,
    extension: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct EngineChange {
    state: EngineSwitch,
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum EngineSwitch {
    Ready,
    LoggedOut,
    Down,
}

pub fn peer_control(app: App, slskd: Arc<FakeSlskd>) -> Router {
    Router::new()
        .route("/", get(|| async { HELP }))
        .route("/peers", get(list_peers).post(add_peer))
        .route("/peers/{name}", patch(change_peer))
        .route("/engine", put(switch_engine))
        .route("/searches/hold", post(hold_searches))
        .route("/searches/release", post(release_searches))
        .with_state(Control { app, slskd })
}

/// Serves `router` on `PEER_CONTROL_ADDR` until `shutdown` resolves.
pub async fn serve_peer_control(
    router: Router,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let listener = TcpListener::bind(PEER_CONTROL_ADDR).await?;
    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown)
        .await
}

async fn list_peers(State(control): State<Control>) -> Json<Vec<PeerView>> {
    Json(control.slskd.peers().iter().map(peer_view).collect())
}

async fn add_peer(
    State(control): State<Control>,
    Json(new): Json<NewPeer>,
) -> (StatusCode, Json<PeerView>) {
    let mut peer = new
        .albums
        .iter()
        .fold(FakePeer::new(&new.name), |peer, album| {
            let titles: Vec<&str> = album.titles.iter().map(String::as_str).collect();
            peer.sharing_album(&album.folder, &titles, &album.extension)
        });
    apply(&mut peer, &new.change);
    let view = peer_view(&peer);
    control.slskd.add_peer(peer);
    (StatusCode::CREATED, Json(view))
}

async fn change_peer(
    State(control): State<Control>,
    Path(name): Path<String>,
    Json(change): Json<PeerChange>,
) -> Result<Json<PeerView>, StatusCode> {
    let mut view = None;
    control.slskd.update_peer(&name, |peer| {
        apply(peer, &change);
        view = Some(peer_view(peer));
    });
    view.map(Json).ok_or(StatusCode::NOT_FOUND)
}

/// Changes the fake slskd and the engine state the app gates searches on, together, as the supervisor would.
async fn switch_engine(
    State(control): State<Control>,
    Json(change): Json<EngineChange>,
) -> StatusCode {
    let (up, logged_in, state) = match change.state {
        EngineSwitch::Ready => (true, true, EngineState::Ready),
        EngineSwitch::LoggedOut => (
            true,
            false,
            EngineState::NotSignedIn {
                state: "Disconnected".to_owned(),
            },
        ),
        EngineSwitch::Down => (
            false,
            false,
            EngineState::Unreachable {
                reason: "scratch: slskd switched off from peer control".to_owned(),
            },
        ),
    };
    control.slskd.set_up(up);
    control.slskd.set_logged_in(logged_in);
    control.app.set_engine_state(state);
    StatusCode::NO_CONTENT
}

async fn hold_searches(State(control): State<Control>) -> StatusCode {
    control.slskd.hold_searches();
    StatusCode::NO_CONTENT
}

async fn release_searches(State(control): State<Control>) -> StatusCode {
    control.slskd.release_searches();
    StatusCode::NO_CONTENT
}

fn apply(peer: &mut FakePeer, change: &PeerChange) {
    if let Some(online) = change.online {
        peer.online = online;
    }
    if let Some(free_slot) = change.free_slot {
        peer.free_slot = free_slot;
    }
    if let Some(queue_length) = change.queue_length {
        peer.queue_length = queue_length;
    }
    if let Some(upload_speed) = change.upload_speed {
        peer.upload_speed = upload_speed;
    }
}

fn peer_view(peer: &FakePeer) -> PeerView {
    PeerView {
        name: peer.name.0.clone(),
        online: peer.online,
        free_slot: peer.free_slot,
        queue_length: peer.queue_length,
        upload_speed: peer.upload_speed,
        files: peer.files.len(),
    }
}
