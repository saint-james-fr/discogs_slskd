//! 1.7: the listen-port check against a local stand-in for ifconfig.co, answering as it does.
#![cfg(test)]

use std::net::TcpListener;

use dss_core::engine::{PortCheck, PortProbe, Url};
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

async fn probe_answering(response: ResponseTemplate) -> (MockServer, PortProbe) {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/port/50300"))
        .and(header("accept", "application/json"))
        .respond_with(response)
        .mount(&server)
        .await;
    let base = Url::parse(&format!("{}/", server.uri())).unwrap();
    (server, PortProbe::new(base).unwrap())
}

fn body(json: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_raw(json, "application/json")
}

#[tokio::test]
async fn port_check_reports_reachability() {
    let (_server, probe) = probe_answering(body(
        r#"{"ip":"203.0.113.1","port":50300,"reachable":true}"#,
    ))
    .await;
    assert_eq!(
        probe.check(50300).await,
        PortCheck {
            reachable: true,
            detail: "Your computer is reachable on port 50300 from the internet (IPv4).".to_owned(),
        }
    );
}

#[tokio::test]
async fn a_closed_port_names_the_public_address_it_tried() {
    let (_server, probe) = probe_answering(body(
        r#"{"ip":"82.67.221.252","port":50300,"reachable":false}"#,
    ))
    .await;
    let check = probe.check(50300).await;
    assert!(!check.reachable);
    assert!(check.detail.contains("82.67.221.252"), "{}", check.detail);
    assert!(check.detail.contains("TCP 50300"), "{}", check.detail);
}

#[tokio::test]
async fn reachable_may_come_as_text() {
    let (_server, probe) = probe_answering(body(r#"{"reachable":"true"}"#)).await;
    assert!(probe.check(50300).await.reachable);
}

#[tokio::test]
async fn a_closed_port_without_an_address_explains_the_router_step() {
    let (_server, probe) = probe_answering(body(r#"{"reachable":false}"#)).await;
    let check = probe.check(50300).await;
    assert!(!check.reachable);
    assert!(check.detail.contains("router"), "{}", check.detail);
}

#[tokio::test]
async fn a_failed_check_says_to_try_again() {
    let (_server, probe) = probe_answering(ResponseTemplate::new(503)).await;
    let check = probe.check(50300).await;
    assert!(!check.reachable);
    assert!(check.detail.contains("Check again"), "{}", check.detail);

    let (_server, probe) = probe_answering(body("not json")).await;
    let check = probe.check(50300).await;
    assert!(!check.reachable);
    assert!(check.detail.contains("Check again"), "{}", check.detail);
}

#[tokio::test]
async fn no_answer_at_all_points_at_the_connection() {
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let base = Url::parse(&format!("http://127.0.0.1:{port}/")).unwrap();
    let check = PortProbe::new(base).unwrap().check(50300).await;
    assert!(!check.reachable);
    assert!(
        check.detail.contains("internet connection"),
        "{}",
        check.detail
    );
}
