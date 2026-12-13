//! `HttpSlskd` against a local server answering with recorded and built slskd payloads (see
//! `fixtures/slskd/README.md`).
#![cfg(test)]

use std::net::TcpListener;
use std::time::Duration;

use domain::PeerName;
use dss_core::jobs::JobId;
use dss_core::slskd::{
    HttpSlskd, SearchId, SearchProgress, SearchRequest, ServerStatus, Slskd, SlskdApiKey,
    SlskdError,
};
use reqwest::Url;
use wiremock::matchers::{body_json, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const KEY: &str = "contract-key";

fn fixture(name: &str) -> String {
    let file = format!("{}/tests/fixtures/slskd/{name}", env!("CARGO_MANIFEST_DIR"));
    std::fs::read_to_string(&file).unwrap_or_else(|error| panic!("{file}: {error}"))
}

fn json(status: u16, name: &str) -> ResponseTemplate {
    ResponseTemplate::new(status).set_body_raw(fixture(name), "application/json; charset=utf-8")
}

fn slskd(server: &MockServer) -> HttpSlskd {
    HttpSlskd::new(Url::parse(&server.uri()).unwrap(), &SlskdApiKey::new(KEY)).unwrap()
}

fn id() -> SearchId {
    SearchId::new(JobId(7), 1, 0)
}

async fn answering(response: ResponseTemplate) -> (MockServer, HttpSlskd) {
    let server = MockServer::start().await;
    Mock::given(wiremock::matchers::any())
        .respond_with(response)
        .mount(&server)
        .await;
    let slskd = slskd(&server);
    (server, slskd)
}

#[tokio::test]
async fn server_state_is_read_with_the_api_key() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/api/v0/server"))
        .and(header("x-api-key", KEY))
        .respond_with(json(200, "server_logged_out.json"))
        .expect(1)
        .mount(&server)
        .await;

    assert_eq!(
        slskd(&server).server().await.unwrap(),
        ServerStatus {
            connected: false,
            logged_in: false,
            signing_in: false,
            state: "None".into()
        }
    );
}

#[tokio::test]
async fn a_logged_in_server_says_so() {
    let (_server, slskd) = answering(json(200, "server_logged_in.json")).await;
    let status = slskd.server().await.unwrap();
    assert!(status.connected && status.logged_in && !status.signing_in);
    assert_eq!(status.state, "Connected, LoggedIn");
}

/// The `slskd-runtime` golden: a link on its way up is signing in, one being torn down is not.
#[tokio::test]
async fn signing_in_is_read_from_the_link_flags() {
    let cases = [
        (
            r#"{"state":"Connecting","isConnecting":true,"isTransitioning":true}"#,
            true,
        ),
        (
            r#"{"state":"Connected, LoggingIn","isConnected":true,"isLoggingIn":true}"#,
            true,
        ),
        (r#"{"state":"Disconnecting","isTransitioning":true}"#, false),
        (r#"{"state":"Disconnected","isTransitioning":false}"#, false),
        (
            r#"{"state":"Connected, LoggedIn","isConnected":true,"isLoggedIn":true,"isTransitioning":true}"#,
            false,
        ),
    ];
    for (body, signing_in) in cases {
        let (_server, slskd) =
            answering(ResponseTemplate::new(200).set_body_raw(body, "application/json")).await;
        assert_eq!(
            slskd.server().await.unwrap().signing_in,
            signing_in,
            "{body}"
        );
    }
}

#[tokio::test]
async fn a_search_starts_with_its_id_and_a_timeout_in_milliseconds() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/v0/searches"))
        .and(header("x-api-key", KEY))
        .and(body_json(serde_json::json!({
            "id": "00000001-0000-4000-8000-000000000007",
            "searchText": "daft punk discovery",
            "searchTimeout": 15_000,
            "responseLimit": 100,
            "fileLimit": 10_000,
            "filterResponses": false
        })))
        .respond_with(ResponseTemplate::new(200))
        .expect(1)
        .mount(&server)
        .await;
    let request = SearchRequest {
        id: id(),
        text: "daft punk discovery".into(),
        idle_timeout: Duration::from_secs(15),
        response_limit: 100,
        file_limit: 10_000,
    };

    slskd(&server).start_search(&request).await.unwrap();
}

#[tokio::test]
async fn search_progress_reads_state_and_counts() {
    let cases = [
        (
            "search_in_progress.json",
            SearchProgress {
                complete: false,
                state: "InProgress".into(),
                responses: 2,
                files: 4,
            },
        ),
        (
            "search_completed.json",
            SearchProgress {
                complete: true,
                state: "Completed, TimedOut".into(),
                responses: 2,
                files: 4,
            },
        ),
        (
            "search_refused_logged_out.json",
            SearchProgress {
                complete: true,
                state: "Completed, Errored".into(),
                responses: 0,
                files: 0,
            },
        ),
    ];
    for (name, expected) in cases {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path(format!("/api/v0/searches/{}", id())))
            .respond_with(json(200, name))
            .mount(&server)
            .await;
        assert_eq!(
            slskd(&server).search(&id()).await.unwrap(),
            expected,
            "{name}"
        );
    }
}

#[tokio::test]
async fn responses_become_peer_answers_with_locked_files_marked() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path(format!("/api/v0/searches/{}/responses", id())))
        .respond_with(json(200, "responses.json"))
        .mount(&server)
        .await;

    let answers = slskd(&server).responses(&id()).await.unwrap();

    assert_eq!(answers.len(), 2);
    let flac = &answers[0];
    assert_eq!(flac.peer, PeerName::from("flac-keeper"));
    assert!(flac.free_slot);
    assert_eq!((flac.upload_speed, flac.queue_length), (2_365_440, 0));
    let locked: Vec<(&str, bool)> = flac
        .files
        .iter()
        .map(|file| {
            (
                file.path.rsplit('\\').next().unwrap_or_default(),
                file.locked,
            )
        })
        .collect();
    assert_eq!(
        locked,
        [
            ("01 - One More Time.flac", false),
            ("02 - Aerodynamic.flac", false),
            ("cover.jpg", false),
            ("03 - Digital Love.flac", true),
        ]
    );
    assert_eq!(flac.files[0].extension, "");
    assert_eq!(flac.files[0].bit_rate, None);
    assert_eq!(flac.files[0].length_secs, Some(320));
    let mp3 = &answers[1];
    assert_eq!(mp3.peer, PeerName::from("mp3 sharer"));
    assert_eq!(mp3.files[0].bit_rate, Some(320));
    assert_eq!(mp3.queue_length, 14);
}

#[tokio::test]
async fn a_peer_answer_it_cannot_read_is_skipped_and_nulls_read_as_defaults() {
    let body = r#"[
        { "files": [] },
        { "username": "odd", "files": null, "lockedFiles": null, "hasFreeUploadSlot": null,
          "queueLength": null, "uploadSpeed": null },
        { "username": "kept", "files": [{ "filename": "a\\b.flac", "size": null, "extension": null,
          "bitRate": null, "bitDepth": null, "sampleRate": null, "length": null }] }
    ]"#;
    let (_server, slskd) =
        answering(ResponseTemplate::new(200).set_body_raw(body, "application/json")).await;

    let answers = slskd.responses(&id()).await.unwrap();

    let peers: Vec<&str> = answers
        .iter()
        .map(|answer| answer.peer.0.as_str())
        .collect();
    assert_eq!(peers, ["odd", "kept"]);
    assert!(answers[0].files.is_empty());
    assert_eq!(answers[1].files[0].size, 0);
}

#[tokio::test]
async fn stop_and_delete_use_put_and_delete_on_the_search() {
    let server = MockServer::start().await;
    let search = format!("/api/v0/searches/{}", id());
    Mock::given(method("PUT"))
        .and(path(search.clone()))
        .respond_with(ResponseTemplate::new(200))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(method("DELETE"))
        .and(path(search))
        .respond_with(ResponseTemplate::new(204))
        .expect(1)
        .mount(&server)
        .await;
    let slskd = slskd(&server);

    slskd.stop_search(&id()).await.unwrap();
    slskd.delete_search(&id()).await.unwrap();
}

#[tokio::test]
async fn statuses_map_to_errors_the_runner_can_act_on() {
    let not_found = || SlskdError::NotFound {
        what: format!("search {}", id()),
        reason: String::new(),
    };
    let cases = [
        (ResponseTemplate::new(401), SlskdError::Unauthorized),
        (ResponseTemplate::new(404), not_found()),
        (ResponseTemplate::new(429), SlskdError::RateLimited),
        (
            json(409, "start_search_logged_out_409.json"),
            SlskdError::NotLoggedIn(
                "The server connection must be connected and logged in to perform a search \
                 (currently: Disconnected)"
                    .into(),
            ),
        ),
        (
            json(400, "start_search_blank_400.json"),
            SlskdError::Refused(
                "The field SearchText can not be null, empty, or consist of only whitespace".into(),
            ),
        ),
        (
            ResponseTemplate::new(409),
            SlskdError::Refused(format!("search {}: HTTP 409 Conflict", id())),
        ),
    ];
    for (response, expected) in cases {
        let (_server, slskd) = answering(response).await;
        assert_eq!(slskd.search(&id()).await.unwrap_err(), expected);
    }
}

#[tokio::test]
async fn server_errors_are_unreachable_with_slskds_words_and_bad_bodies_malformed() {
    let (_server, slskd) = answering(json(500, "start_search_reused_id_500.json")).await;
    let error = slskd.search(&id()).await.unwrap_err();
    assert!(
        matches!(&error, SlskdError::Unreachable(text) if text.contains("saving the entity")),
        "{error:?}"
    );

    let (_server, slskd) =
        answering(ResponseTemplate::new(200).set_body_raw("<html>", "text/html")).await;
    let error = slskd.server().await.unwrap_err();
    assert!(matches!(error, SlskdError::Malformed(_)), "{error:?}");
}

#[tokio::test]
async fn a_closed_port_is_unreachable() {
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let base = Url::parse(&format!("http://127.0.0.1:{port}")).unwrap();
    let slskd = HttpSlskd::new(base, &SlskdApiKey::new(KEY)).unwrap();

    let error = slskd.server().await.unwrap_err();
    assert!(matches!(error, SlskdError::Unreachable(_)), "{error:?}");
}

#[tokio::test]
async fn a_base_url_with_a_path_keeps_it() {
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/slskd/api/v0/server"))
        .respond_with(json(200, "server_logged_in.json"))
        .expect(1)
        .mount(&server)
        .await;
    let base = Url::parse(&format!("{}/slskd/", server.uri())).unwrap();
    let slskd = HttpSlskd::new(base, &SlskdApiKey::new(KEY)).unwrap();

    slskd.server().await.unwrap();
}

#[tokio::test]
async fn search_starts_go_out_one_at_a_time() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .respond_with(ResponseTemplate::new(200).set_delay(Duration::from_millis(150)))
        .expect(2)
        .mount(&server)
        .await;
    let slskd = slskd(&server);
    let first = SearchRequest {
        id: SearchId::new(JobId(1), 1, 0),
        text: "first".into(),
        idle_timeout: Duration::from_secs(5),
        response_limit: 100,
        file_limit: 100,
    };
    let second = SearchRequest {
        id: SearchId::new(JobId(2), 1, 0),
        text: "second".into(),
        ..first.clone()
    };

    #[expect(
        clippy::disallowed_methods,
        reason = "measures wall time against the mock server's real delay"
    )]
    let started = std::time::Instant::now();
    let (a, b) = tokio::join!(slskd.start_search(&first), slskd.start_search(&second));
    a.unwrap();
    b.unwrap();

    assert!(
        started.elapsed() >= Duration::from_millis(300),
        "the two starts overlapped"
    );
}

#[tokio::test]
async fn a_peer_connection_failure_is_a_peer_offline_transfer() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/v0/transfers/downloads/batches"))
        .respond_with(ResponseTemplate::new(500).set_body_string(
            "Failed to connect to user peer: Failed to establish a direct or indirect message connection to peer \
             (203.0.113.7:51039)",
        ))
        .mount(&server)
        .await;

    let state = slskd(&server)
        .request_download(
            &domain::TransferId("2291:A".into()),
            &PeerName("peer".into()),
            "Music\\peer\\01.flac",
            47_000_000,
        )
        .await
        .unwrap();

    assert_eq!(
        state,
        domain::TransferState::Failed(domain::FailureReason::PeerOffline)
    );
}

#[tokio::test]
async fn enqueue_404_offline_is_peer_offline_not_missing_api() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/v0/transfers/downloads/batches"))
        .respond_with(
            ResponseTemplate::new(404).set_body_string(r#""User peer appears to be offline""#),
        )
        .mount(&server)
        .await;

    let state = slskd(&server)
        .request_download(
            &domain::TransferId("2291:A".into()),
            &PeerName("peer".into()),
            "Music\\peer\\01.flac",
            47_000_000,
        )
        .await
        .unwrap();

    assert_eq!(
        state,
        domain::TransferState::Failed(domain::FailureReason::PeerOffline)
    );
}

#[tokio::test]
async fn enqueue_404_without_offline_reason_stays_not_found() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/api/v0/transfers/downloads/batches"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&server)
        .await;

    let error = slskd(&server)
        .request_download(
            &domain::TransferId("2291:A".into()),
            &PeerName("peer".into()),
            "Music\\peer\\01.flac",
            47_000_000,
        )
        .await
        .unwrap_err();

    assert!(matches!(
        error,
        SlskdError::NotFound {
            what,
            ..
        } if what == "enqueue download batch"
    ));
}

#[tokio::test]
async fn already_in_progress_attaches_the_existing_batch() {
    let server = MockServer::start().await;
    let remote_path = "Music\\peer\\01.flac";
    let batch_id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    Mock::given(method("POST"))
        .and(path("/api/v0/transfers/downloads/batches"))
        .respond_with(ResponseTemplate::new(404).set_body_string("Already in progress"))
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path("/api/v0/transfers/downloads"))
        .respond_with(
            ResponseTemplate::new(200).set_body_json(serde_json::json!([{
                "username": "peer",
                "directories": [{
                    "files": [{
                        "batchId": batch_id,
                        "filename": remote_path,
                        "state": "InProgress",
                        "bytesTransferred": 99
                    }]
                }]
            }])),
        )
        .mount(&server)
        .await;
    Mock::given(method("GET"))
        .and(path(format!(
            "/api/v0/transfers/downloads/batches/{batch_id}"
        )))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "transfers": [{
                "filename": remote_path,
                "state": "InProgress",
                "bytesTransferred": 150
            }]
        })))
        .mount(&server)
        .await;

    let slskd = slskd(&server);
    let transfer = domain::TransferId("2291:A".into());
    let state = slskd
        .request_download(&transfer, &PeerName("peer".into()), remote_path, 47_000_000)
        .await
        .unwrap();
    assert_eq!(
        state,
        domain::TransferState::InProgress { bytes: 99 },
        "attach returns the listed row's state"
    );
    assert_eq!(
        slskd.poll_transfer(&transfer).await.unwrap(),
        Some(domain::TransferState::InProgress { bytes: 150 }),
        "TrackedDownload must be set so the monitor can poll"
    );
}

#[tokio::test]
async fn enqueue_and_poll_a_download_batch() {
    let server = MockServer::start().await;
    let remote_path = "Music\\peer\\Album\\01.flac";
    let batch_id = "transfer-1";
    // The real failure this guards: slskd answered a batch without its `id`, and the app treated a successful
    // enqueue as unreadable. It polls with the id it generated, so the field is not required.
    let enqueue = serde_json::json!({
        "batch": {
            "transfers": [{ "filename": remote_path, "state": "Queued", "bytesTransferred": 0 }]
        },
        "failures": []
    });
    Mock::given(method("POST"))
        .and(path("/api/v0/transfers/downloads/batches"))
        .respond_with(ResponseTemplate::new(200).set_body_json(&enqueue))
        .mount(&server)
        .await;
    let in_progress = serde_json::json!({
        "id": batch_id,
        "transfers": [{ "filename": remote_path, "state": "InProgress", "bytesTransferred": 1024 }]
    });
    // The batch id slskd receives is a GUID, not the app's transfer id: slskd refuses anything else.
    Mock::given(method("GET"))
        .and(wiremock::matchers::path_regex(
            r"^/api/v0/transfers/downloads/batches/[0-9a-f-]{36}$",
        ))
        .respond_with(ResponseTemplate::new(200).set_body_json(&in_progress))
        .mount(&server)
        .await;

    let slskd = slskd(&server);
    let transfer = domain::TransferId(batch_id.into());
    let state = slskd
        .request_download(&transfer, &PeerName("peer".into()), remote_path, 47_000_000)
        .await
        .unwrap();
    assert!(matches!(state, domain::TransferState::QueuedAtPeer { .. }));

    let post = server
        .received_requests()
        .await
        .unwrap()
        .into_iter()
        .find(|request| request.method == wiremock::http::Method::POST)
        .expect("the enqueue request");
    #[expect(
        clippy::disallowed_types,
        reason = "asserting on the untyped body the adapter sends"
    )]
    let body: serde_json::Value = serde_json::from_slice(&post.body).unwrap();
    let id = body["id"].as_str().expect("an id");
    assert_eq!(id.len(), 36, "a GUID, which slskd validates: {id}");
    assert!(
        id.chars().enumerate().all(|(index, character)| {
            if [8, 13, 18, 23].contains(&index) {
                character == '-'
            } else {
                character.is_ascii_hexdigit()
            }
        }),
        "not a GUID: {id}"
    );
    assert_eq!(
        body["options"]["destination"].as_str(),
        Some("rebuild-transfer-1"),
        "the download folder is derived from the transfer id, so filing can find it"
    );
    assert_eq!(
        body["options"]["externalId"].as_str(),
        Some("rebuild-transfer-1")
    );

    let polled = slskd.poll_transfer(&transfer).await.unwrap().unwrap();
    assert!(matches!(
        polled,
        domain::TransferState::InProgress { bytes: 1024 }
    ));

    // Cancelling names the batch slskd holds, not the app's transfer id.
    slskd.cancel_transfer(&transfer).await.unwrap();
    let requests = server.received_requests().await.unwrap();
    let delete = requests
        .iter()
        .find(|request| request.method == wiremock::http::Method::DELETE)
        .expect("the cancel request");
    let path = delete.url.path();
    assert!(
        path.starts_with("/api/v0/transfers/downloads/all/")
            && path.ends_with(id)
            && !path.contains(batch_id),
        "cancelled by the batch id from the enqueue, not the transfer id: {path}"
    );
}
