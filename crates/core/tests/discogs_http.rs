//! `HttpDiscogs` against a local server answering with recorded and documented Discogs payloads.
#![cfg(test)]

use std::net::TcpListener;
use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use domain::{DiscogsId, Scope, Timestamp};
use dss_core::clock::{Clock, ManualClock};
use dss_core::collection::{Discogs, DiscogsError, DiscogsList, DiscogsToken, HttpDiscogs};
use reqwest::Url;
use tokio::time::timeout;
use wiremock::matchers::{header, header_regex, method, path, query_param};
use wiremock::{Mock, MockServer, ResponseTemplate};

const TOKEN: &str = "contract-token";

fn fixture(name: &str) -> String {
    let file = format!(
        "{}/tests/fixtures/discogs/{name}",
        env!("CARGO_MANIFEST_DIR")
    );
    std::fs::read_to_string(&file).unwrap_or_else(|error| panic!("{file}: {error}"))
}

fn json(name: &str) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_raw(fixture(name), "application/json")
}

fn token() -> DiscogsToken {
    DiscogsToken::new(TOKEN)
}

fn discogs(server: &MockServer, spacing: Duration) -> (HttpDiscogs, Arc<ManualClock>) {
    let clock = Arc::new(ManualClock::new(Timestamp(1_000_000)));
    let base = Url::parse(&server.uri()).unwrap();
    let discogs = HttpDiscogs::new(base, Arc::clone(&clock) as Arc<dyn Clock>, spacing).unwrap();
    (discogs, clock)
}

async fn answering(response: ResponseTemplate) -> (MockServer, HttpDiscogs) {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(response)
        .mount(&server)
        .await;
    let (discogs, _clock) = discogs(&server, Duration::ZERO);
    (server, discogs)
}

#[tokio::test]
async fn identity_sends_the_token_and_user_agent() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/oauth/identity"))
        .and(header("authorization", "Discogs token=contract-token"))
        .and(header_regex("user-agent", "^darksoulseek/"))
        .respond_with(json("identity.json"))
        .expect(1)
        .mount(&server)
        .await;
    let (discogs, _clock) = discogs(&server, Duration::ZERO);

    assert_eq!(discogs.identity(&token()).await.unwrap(), "example");
}

#[tokio::test]
async fn a_collection_page_is_read_newest_first_and_parsed() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/users/example/collection/folders/0/releases"))
        .and(query_param("page", "1"))
        .and(query_param("per_page", "100"))
        .and(query_param("sort", "added"))
        .and(query_param("sort_order", "desc"))
        .respond_with(json("collection_page_1.json"))
        .expect(1)
        .mount(&server)
        .await;
    let (discogs, _clock) = discogs(&server, Duration::ZERO);

    let page = discogs
        .page(&token(), "example", DiscogsList::Collection, 1)
        .await
        .unwrap();

    assert_eq!(page.pages, 2);
    let ids: Vec<_> = page
        .releases
        .iter()
        .map(|listed| listed.discogs.0)
        .collect();
    assert_eq!(ids, [1_873_013, 1_135_862, 744_914, 900_001]);
    assert!(
        page.releases
            .iter()
            .all(|listed| listed.scope == Scope::Collection)
    );
    assert_eq!(page.releases[1].catalog.artist, "Pia");
    assert_eq!(page.releases[3].catalog.artist, "Domu Feat. Face");
}

#[tokio::test]
async fn an_entry_it_cannot_read_is_skipped_and_nulls_read_as_defaults() {
    let body = r#"{
        "pagination": { "pages": 1 },
        "releases": [
            { "date_added": "2024-01-01T00:00:00-08:00", "basic_information": { "id": "not a number", "title": "Odd" } },
            { "date_added": null, "basic_information": {
                "id": 42, "title": "Kept", "year": null, "thumb": null, "genres": null,
                "artists": [{ "name": "Someone" }]
            } }
        ]
    }"#;
    let (_server, discogs) =
        answering(ResponseTemplate::new(200).set_body_raw(body, "application/json")).await;

    let page = discogs
        .page(&token(), "example", DiscogsList::Collection, 1)
        .await
        .unwrap();

    assert_eq!(page.releases.len(), 1);
    assert_eq!(page.releases[0].discogs, DiscogsId(42));
    assert_eq!(page.releases[0].catalog.year, None);
    assert!(page.releases[0].catalog.genres.is_empty());
}

#[tokio::test]
async fn a_wantlist_page_lists_wanted_releases() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/users/example/wants"))
        .and(query_param("page", "1"))
        .respond_with(json("wants_page_1.json"))
        .expect(1)
        .mount(&server)
        .await;
    let (discogs, _clock) = discogs(&server, Duration::ZERO);

    let page = discogs
        .page(&token(), "example", DiscogsList::Wantlist, 1)
        .await
        .unwrap();

    assert_eq!(page.pages, 1);
    assert_eq!(page.releases.len(), 1);
    assert_eq!(page.releases[0].discogs, DiscogsId(2_911_293));
    assert_eq!(page.releases[0].scope, Scope::Wantlist);
}

#[tokio::test]
async fn a_username_is_one_path_segment() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/users/a%20b%2Fc/wants"))
        .respond_with(json("wants_page_1.json"))
        .expect(1)
        .mount(&server)
        .await;
    let (discogs, _clock) = discogs(&server, Duration::ZERO);

    discogs
        .page(&token(), "a b/c", DiscogsList::Wantlist, 1)
        .await
        .unwrap();
}

#[tokio::test]
async fn a_release_comes_with_its_tracklist() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/releases/1873013"))
        .respond_with(json("release_1873013.json"))
        .expect(1)
        .mount(&server)
        .await;
    let (discogs, _clock) = discogs(&server, Duration::ZERO);

    let release = discogs
        .release(&token(), DiscogsId(1_873_013))
        .await
        .unwrap();

    assert_eq!(release.discogs, DiscogsId(1_873_013));
    assert_eq!(release.master_id, Some(DiscogsId(10_362)));
    assert_eq!(release.catalog.title, "The Dark Side Of The Moon");
    assert_eq!(release.tracks.len(), 10);
}

/// A master's versions page names the pressings without their tracklists; the caller fetches the ones it needs, and
/// the release it already has is not handed back to it.
#[tokio::test]
async fn a_master_lists_its_other_pressings() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/masters/10362/versions"))
        .and(query_param("per_page", "25"))
        .and(query_param("page", "1"))
        .respond_with(json("master_versions.json"))
        .expect(1)
        .mount(&server)
        .await;
    let (discogs, _clock) = discogs(&server, Duration::ZERO);

    let ids = discogs
        .master_version_ids(&token(), DiscogsId(10_362), DiscogsId(1_873_013))
        .await
        .unwrap();

    assert_eq!(ids, vec![DiscogsId(10_362), DiscogsId(2_911_293)]);
}

/// A 429 on the versions call is the same rate-limit the runner already knows how to wait out.
#[tokio::test]
async fn a_throttled_versions_call_is_rate_limited_not_malformed() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/masters/10362/versions"))
        .respond_with(ResponseTemplate::new(429).insert_header("retry-after", "7"))
        .expect(1)
        .mount(&server)
        .await;
    let (discogs, _clock) = discogs(&server, Duration::ZERO);

    let error = discogs
        .master_version_ids(&token(), DiscogsId(10_362), DiscogsId(1))
        .await
        .unwrap_err();

    assert_eq!(error, DiscogsError::RateLimited(Duration::from_secs(7)));
}

#[tokio::test]
async fn statuses_map_to_errors_the_runner_can_act_on() {
    let cases = [
        (ResponseTemplate::new(401), DiscogsError::Unauthorized),
        (ResponseTemplate::new(403), DiscogsError::Unauthorized),
        (
            ResponseTemplate::new(404),
            DiscogsError::NotFound("release 1".to_owned()),
        ),
        (
            ResponseTemplate::new(429).insert_header("retry-after", "7"),
            DiscogsError::RateLimited(Duration::from_secs(7)),
        ),
        (
            ResponseTemplate::new(429),
            DiscogsError::RateLimited(Duration::from_mins(1)),
        ),
    ];
    // One server for every case: a `MockServer` per case costs a fresh cold connect each time, and on a loaded
    // machine that is seconds apiece — enough to turn this assertion into a timeout.
    let (server, discogs) = answering_unmounted().await;
    for (response, expected) in cases {
        server.reset().await;
        Mock::given(method("GET"))
            .respond_with(response)
            .mount(&server)
            .await;
        let error = discogs.release(&token(), DiscogsId(1)).await.unwrap_err();
        assert_eq!(error, expected);
    }
}

/// A server with no mock yet, and a client pointed at it, so a loop can reply differently per case.
async fn answering_unmounted() -> (MockServer, HttpDiscogs) {
    let server = MockServer::start().await;
    let (discogs, _clock) = discogs(&server, Duration::ZERO);
    (server, discogs)
}

#[tokio::test]
async fn server_errors_are_unreachable_and_bad_bodies_malformed() {
    let (_server, discogs) = answering(ResponseTemplate::new(503)).await;
    let error = discogs.release(&token(), DiscogsId(1)).await.unwrap_err();
    assert!(matches!(error, DiscogsError::Unreachable(_)), "{error:?}");

    let (_server, discogs) =
        answering(ResponseTemplate::new(200).set_body_raw("<html>", "text/html")).await;
    let error = discogs.release(&token(), DiscogsId(1)).await.unwrap_err();
    assert!(matches!(error, DiscogsError::Malformed(_)), "{error:?}");
}

#[tokio::test]
async fn a_closed_port_is_unreachable() {
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let base = Url::parse(&format!("http://127.0.0.1:{port}")).unwrap();
    let clock = Arc::new(ManualClock::new(Timestamp(1_000_000)));
    let discogs = HttpDiscogs::new(base, clock, Duration::ZERO).unwrap();

    let error = discogs.identity(&token()).await.unwrap_err();
    assert!(matches!(error, DiscogsError::Unreachable(_)), "{error:?}");
}

#[tokio::test]
async fn requests_are_spaced_by_the_clock() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(json("identity.json"))
        .mount(&server)
        .await;
    let (discogs, clock) = discogs(&server, Duration::from_secs(1));

    let token = token();
    discogs.identity(&token).await.unwrap();
    let mut second = pin!(discogs.identity(&token));
    assert!(
        timeout(Duration::from_millis(50), &mut second)
            .await
            .is_err(),
        "the second request went out before its turn"
    );
    assert_eq!(server.received_requests().await.unwrap().len(), 1);

    clock.advance(Duration::from_secs(1));
    second.await.unwrap();
    assert_eq!(server.received_requests().await.unwrap().len(), 2);
}

#[test]
fn a_token_never_prints() {
    assert!(!format!("{:?}", token()).contains(TOKEN));
}
