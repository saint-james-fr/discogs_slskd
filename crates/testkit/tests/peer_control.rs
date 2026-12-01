//! The scratch peer control API changes the fake network and the engine gate the app sees.

use std::error::Error;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Request, StatusCode};
use dss_core::engine::EngineState;
use dss_testkit::{FakePeer, PEER_CONTROL_ADDR, World, peer_control};
use tokio::runtime::Builder;
use tower::ServiceExt as _;

type Reply = Result<(StatusCode, String), Box<dyn Error>>;

fn send(router: &Router, method: &str, uri: &str, body: &str) -> Reply {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_owned()))?;
    Builder::new_current_thread().build()?.block_on(async {
        let response = router.clone().oneshot(request).await?;
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await?;
        Ok((status, String::from_utf8(bytes.to_vec())?))
    })
}

#[test]
fn it_listens_on_loopback_only() {
    assert!(PEER_CONTROL_ADDR.starts_with("127.0.0.1:"));
}

#[test]
fn peers_are_listed_changed_and_added() {
    let w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("vinyl-keeper").sharing("Music\\A\\01 One.flac"));
    let router = peer_control(w.app().clone(), w.shared_slskd());

    let (status, listed) = send(&router, "GET", "/peers", "").unwrap();
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        listed,
        r#"[{"name":"vinyl-keeper","online":true,"free_slot":true,"queue_length":0,"upload_speed":1000000,"files":1}]"#
    );

    let (status, _) = send(
        &router,
        "PATCH",
        "/peers/vinyl-keeper",
        r#"{"online":false,"queue_length":7}"#,
    )
    .unwrap();
    assert_eq!(status, StatusCode::OK);
    let peer = &w.slskd().peers()[0];
    assert!(!peer.online);
    assert_eq!(peer.queue_length, 7);

    let (status, _) = send(&router, "PATCH", "/peers/nobody", r#"{"online":true}"#).unwrap();
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, _) = send(
        &router,
        "POST",
        "/peers",
        r#"{"name":"mp3-sharer","albums":[{"folder":"Music\\B","titles":["One","Two"],"extension":"mp3"}],"free_slot":false}"#,
    ).unwrap();
    assert_eq!(status, StatusCode::CREATED);
    let added = &w.slskd().peers()[1];
    assert_eq!(added.files.len(), 2);
    assert!(!added.free_slot);
}

#[test]
fn the_engine_switch_moves_the_gate_searches_wait_on() {
    let w = World::new();
    let router = peer_control(w.app().clone(), w.shared_slskd());

    let (status, _) = send(&router, "PUT", "/engine", r#"{"state":"logged_out"}"#).unwrap();
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(!w.app().engine_state().is_ready());

    send(&router, "PUT", "/engine", r#"{"state":"down"}"#).unwrap();
    assert!(matches!(
        w.app().engine_state(),
        EngineState::Unreachable { .. }
    ));

    send(&router, "PUT", "/engine", r#"{"state":"ready"}"#).unwrap();
    assert_eq!(w.app().engine_state(), EngineState::Ready);

    let (status, _) = send(&router, "PUT", "/engine", r#"{"state":"asleep"}"#).unwrap();
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}
