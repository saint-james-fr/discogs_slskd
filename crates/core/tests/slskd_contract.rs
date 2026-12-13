//! What slskd does on its own, checked against `FakeSlskd` in the fast suite and against the real slskd (logged
//! out, so nothing is found) by `just test-contract`. The fake has to agree with the real thing on every case.
//! Answers with files are compared with the recorded shape instead (`the_fake_answers_in_the_recorded_shape`).
#![cfg(test)]

use std::time::Duration;

use dss_core::jobs::JobId;
use dss_core::slskd::{HttpSlskd, SearchId, SearchRequest, Slskd, SlskdApiKey, SlskdError};
use dss_testkit::{FakePeer, FakeSlskd};
use reqwest::Url;
use wiremock::matchers::method;
use wiremock::{Mock, MockServer, ResponseTemplate};

/// Set by `deploy/test-contract.sh` to the slskd it started.
const URL: &str = "DSS_SLSKD_CONTRACT_URL";
const KEY: &str = "DSS_SLSKD_CONTRACT_KEY";

fn fake() -> FakeSlskd {
    let fake = FakeSlskd::default();
    fake.set_logged_in(false);
    fake
}

#[expect(
    clippy::disallowed_methods,
    reason = "the contract script hands the slskd it started to the tests"
)]
fn contract_env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set: run `just test-contract`"))
}

fn real_with_key(key: &str) -> HttpSlskd {
    HttpSlskd::new(
        Url::parse(&contract_env(URL)).unwrap(),
        &SlskdApiKey::new(key),
    )
    .unwrap()
}

fn real() -> HttpSlskd {
    real_with_key(&contract_env(KEY))
}

/// Each case's ids are its own, so cases can share one slskd.
fn request(job: i64, text: &str) -> SearchRequest {
    SearchRequest {
        id: SearchId::new(JobId(job), 1, 0),
        text: text.to_owned(),
        idle_timeout: Duration::from_secs(5),
        response_limit: 100,
        file_limit: 10_000,
    }
}

macro_rules! contract {
    ($($case:ident),* $(,)?) => {$(
        mod $case {
            #[tokio::test]
            async fn fake() {
                super::$case(&super::fake()).await;
            }

            #[tokio::test]
            #[ignore = "needs a real slskd: just test-contract"]
            async fn real() {
                super::$case(&super::real()).await;
            }
        }
    )*};
}

contract!(
    logged_out_server_says_so,
    a_refused_search_is_kept_finished_until_deleted,
    an_unknown_search_is_not_found,
    a_blank_query_is_refused,
    a_reused_id_is_a_server_error,
);

async fn logged_out_server_says_so(slskd: &impl Slskd) {
    let status = slskd.server().await.unwrap();
    assert!(!status.connected && !status.logged_in, "{status:?}");
}

/// Why a search job deletes its search even when the start failed.
async fn a_refused_search_is_kept_finished_until_deleted(slskd: &impl Slskd) {
    let request = request(101, "daft punk discovery");

    let error = slskd.start_search(&request).await.unwrap_err();
    assert!(
        matches!(&error, SlskdError::NotLoggedIn(words) if words.contains("must be connected and logged in")),
        "{error:?}"
    );

    let progress = slskd.search(&request.id).await.unwrap();
    assert!(progress.complete, "{progress:?}");
    assert_eq!(progress.state, "Completed, Errored");
    assert_eq!((progress.responses, progress.files), (0, 0));
    assert_eq!(slskd.responses(&request.id).await.unwrap(), []);
    slskd.stop_search(&request.id).await.unwrap();
    slskd.delete_search(&request.id).await.unwrap();
    assert!(matches!(
        slskd.search(&request.id).await,
        Err(SlskdError::NotFound { .. })
    ));
}

async fn an_unknown_search_is_not_found(slskd: &impl Slskd) {
    let id = SearchId::new(JobId(102), 1, 0);
    assert!(matches!(
        slskd.search(&id).await,
        Err(SlskdError::NotFound { .. })
    ));
    assert!(matches!(
        slskd.responses(&id).await,
        Err(SlskdError::NotFound { .. })
    ));
    assert!(matches!(
        slskd.stop_search(&id).await,
        Err(SlskdError::NotFound { .. })
    ));
    assert!(matches!(
        slskd.delete_search(&id).await,
        Err(SlskdError::NotFound { .. })
    ));
}

async fn a_blank_query_is_refused(slskd: &impl Slskd) {
    let error = slskd.start_search(&request(103, "   ")).await.unwrap_err();
    assert!(
        matches!(&error, SlskdError::Refused(words) if words.contains("SearchText")),
        "{error:?}"
    );
}

/// Why each attempt gets its own id, and a job deletes its id before starting.
async fn a_reused_id_is_a_server_error(slskd: &impl Slskd) {
    let request = request(104, "daft punk");
    drop(slskd.start_search(&request).await);

    let error = slskd.start_search(&request).await.unwrap_err();
    assert!(
        matches!(&error, SlskdError::Unreachable(words) if words.contains("saving the entity")),
        "{error:?}"
    );
    slskd.delete_search(&request.id).await.unwrap();
}

#[tokio::test]
#[ignore = "needs a real slskd: just test-contract"]
async fn a_wrong_api_key_is_unauthorized() {
    let error = real_with_key("not-the-key").server().await.unwrap_err();
    assert_eq!(error, SlskdError::Unauthorized);
}

/// The peers of `fixtures/slskd/responses.json`, as `FakeSlskd` peers, answer what `HttpSlskd` reads from it.
#[tokio::test]
async fn the_fake_answers_in_the_recorded_shape() {
    let recorded = std::fs::read_to_string(format!(
        "{}/tests/fixtures/slskd/responses.json",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap();
    let server = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(200).set_body_raw(recorded, "application/json"))
        .mount(&server)
        .await;
    let http = HttpSlskd::new(Url::parse(&server.uri()).unwrap(), &SlskdApiKey::new("k")).unwrap();
    let parsed = http
        .responses(&SearchId::new(JobId(1), 1, 0))
        .await
        .unwrap();

    let fake = FakeSlskd::default();
    for answer in &parsed {
        // Shared in the recorded order with locked files first, so the fake has to put them last itself.
        let mut files = answer.files.clone();
        files.sort_by_key(|file| !file.locked);
        let peer = FakePeer {
            name: answer.peer.clone(),
            files,
            free_slot: answer.free_slot,
            upload_speed: answer.upload_speed,
            queue_length: answer.queue_length,
            online: true,
        };
        fake.add_peer(peer);
    }
    let request = request(1, "daft punk");
    fake.start_search(&request).await.unwrap();
    assert!(fake.search(&request.id).await.unwrap().complete);

    assert_eq!(fake.responses(&request.id).await.unwrap(), parsed);
}
