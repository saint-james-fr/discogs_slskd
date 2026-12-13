//! The parts of slskd 0.26's JSON this app reads (`docs/plans/slskd-api-notes.md`). Unknown fields are ignored;
//! a null reads as the field's default.

use domain::PeerName;
use domain::search::{PeerAnswer, SharedFile};
use serde::{Deserialize, Deserializer, Serialize};

use super::{SearchProgress, SearchRequest, ServerStatus};

fn null_as_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SearchBody<'a> {
    id: &'a str,
    search_text: &'a str,
    /// slskd 0.26 reads this as milliseconds although its docs say seconds (slskd/slskd#1820): seconds ended every
    /// search in about 15 ms, before any peer answered.
    search_timeout: u128,
    response_limit: u32,
    file_limit: u32,
    filter_responses: bool,
}

impl<'a> SearchBody<'a> {
    pub(super) fn of(request: &'a SearchRequest) -> Self {
        Self {
            id: request.id.as_str(),
            search_text: &request.text,
            search_timeout: request.idle_timeout.as_millis(),
            response_limit: request.response_limit,
            file_limit: request.file_limit,
            filter_responses: false,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_excessive_bools,
    reason = "slskd's link flags as it sends them; ServerStatus folds them"
)]
pub(super) struct Server {
    #[serde(default, deserialize_with = "null_as_default")]
    state: String,
    #[serde(default, deserialize_with = "null_as_default")]
    is_connected: bool,
    #[serde(default, deserialize_with = "null_as_default")]
    is_logged_in: bool,
    #[serde(default, deserialize_with = "null_as_default")]
    is_logging_in: bool,
    #[serde(default, deserialize_with = "null_as_default")]
    is_connecting: bool,
    #[serde(default, deserialize_with = "null_as_default")]
    is_transitioning: bool,
}

/// slskd's own word for a link being torn down; it says "transitioning" then too.
const DISCONNECTING: &str = "Disconnecting";

impl From<Server> for ServerStatus {
    fn from(server: Server) -> Self {
        let signing_in = !server.is_logged_in
            && (server.is_logging_in
                || server.is_connecting
                || (server.is_transitioning && server.state != DISCONNECTING));
        Self {
            connected: server.is_connected,
            logged_in: server.is_logged_in,
            signing_in,
            state: server.state,
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Search {
    #[serde(default, deserialize_with = "null_as_default")]
    state: String,
    is_complete: bool,
    #[serde(default, deserialize_with = "null_as_default")]
    response_count: u32,
    #[serde(default, deserialize_with = "null_as_default")]
    file_count: u32,
}

impl From<Search> for SearchProgress {
    fn from(search: Search) -> Self {
        Self {
            complete: search.is_complete,
            state: search.state,
            responses: search.response_count,
            files: search.file_count,
        }
    }
}

/// One peer's answer.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Response {
    username: String,
    #[serde(default, deserialize_with = "null_as_default")]
    files: Vec<File>,
    #[serde(default, deserialize_with = "null_as_default")]
    locked_files: Vec<File>,
    #[serde(default, deserialize_with = "null_as_default")]
    has_free_upload_slot: bool,
    #[serde(default, deserialize_with = "null_as_default")]
    queue_length: u64,
    #[serde(default, deserialize_with = "null_as_default")]
    upload_speed: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    filename: String,
    #[serde(default, deserialize_with = "null_as_default")]
    size: u64,
    /// Often empty, even for a FLAC: classification falls back on the file name.
    #[serde(default, deserialize_with = "null_as_default")]
    extension: String,
    bit_rate: Option<u32>,
    bit_depth: Option<u32>,
    sample_rate: Option<u32>,
    /// Seconds.
    length: Option<u32>,
    #[serde(default, deserialize_with = "null_as_default")]
    is_locked: bool,
}

impl File {
    fn shared(self, locked: bool) -> SharedFile {
        SharedFile {
            path: self.filename,
            size: self.size,
            extension: self.extension,
            bit_rate: self.bit_rate,
            bit_depth: self.bit_depth,
            sample_rate: self.sample_rate,
            length_secs: self.length,
            locked: locked || self.is_locked,
        }
    }
}

impl From<Response> for PeerAnswer {
    fn from(response: Response) -> Self {
        let files = response
            .files
            .into_iter()
            .map(|file| file.shared(false))
            .chain(
                response
                    .locked_files
                    .into_iter()
                    .map(|file| file.shared(true)),
            )
            .collect();
        Self {
            peer: PeerName(response.username),
            files,
            free_slot: response.has_free_upload_slot,
            upload_speed: response.upload_speed,
            queue_length: u32::try_from(response.queue_length).unwrap_or(u32::MAX),
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EnqueueBatchBody<'a> {
    pub id: &'a str,
    pub username: &'a str,
    pub files: Vec<EnqueueFile<'a>>,
    pub options: EnqueueOptions<'a>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EnqueueFile<'a> {
    pub filename: &'a str,
    pub size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EnqueueOptions<'a> {
    pub destination: &'a str,
    pub external_id: &'a str,
}

/// slskd's enqueue answer: the batch it created, and any files it refused.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EnqueueResponse {
    #[serde(default)]
    pub batch: Option<DownloadBatch>,
    #[serde(default)]
    pub failures: Vec<EnqueueFailure>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct EnqueueFailure {
    #[serde(default)]
    pub filename: String,
    #[serde(default)]
    pub message: String,
}

/// slskd's batch, as the enqueue answer and as a poll return it. The app never reads its id: it polls with the id
/// it generated for the enqueue, and slskd has been seen answering without one. Parsing must not require it.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DownloadBatch {
    #[serde(default, deserialize_with = "null_as_default")]
    pub transfers: Vec<DownloadTransfer>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DownloadTransfer {
    #[serde(default, deserialize_with = "null_as_default")]
    pub filename: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub state: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub bytes_transferred: u64,
    /// Present on `GET /transfers/downloads` rows; absent on batch poll payloads.
    #[serde(default, deserialize_with = "null_as_default")]
    pub batch_id: String,
}

/// One peer's download tree from `GET /transfers/downloads` (attach an already-queued file).
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DownloadUser {
    #[serde(default, deserialize_with = "null_as_default")]
    pub username: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub directories: Vec<DownloadDirectory>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct DownloadDirectory {
    #[serde(default, deserialize_with = "null_as_default")]
    pub files: Vec<DownloadTransfer>,
}

/// slskd writes an error's reason as a JSON string; anything else is shown as sent, cut short.
pub(super) fn reason(body: &str) -> String {
    let text = serde_json::from_str::<String>(body).unwrap_or_else(|_| body.trim().to_owned());
    text.chars().take(300).collect()
}
