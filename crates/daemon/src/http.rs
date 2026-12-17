//! The HTTP surface: one POST per command, a login, and the session cookie that gates both.
//!
//! The routes are generated from the same `dss-api` functions the Tauri wrappers call, and
//! `scripts/check-route-parity.sh` fails the gate when one transport gains a command the other lacks.

#![expect(
    clippy::disallowed_types,
    reason = "the HTTP edge parses untyped command arguments, the way the IPC edge does"
)]

use std::convert::Infallible;
use std::sync::Arc;

use std::path::Path;

use axum::extract::{ConnectInfo, Query, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::Next;
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, middleware};
use dss_api::auto::ScheduleDto;
use dss_api::engine::EngineStatusDto;
use dss_api::legacy::LegacyStatusDto;
use dss_api::library::ListRequest;
use dss_api::maintenance::AppInfoDto;
use dss_api::manual::LookupDto;
use dss_api::release::PickDto;
use dss_api::settings::{AutoScopeDto, FoldersDto, PreferencesDto};
use dss_api::tools::BatchRowDto;
use dss_api::update::{MANIFEST_URL, UpdateChannel, UpdateCheckDto, UpdateStatusDto, evaluate};
use dss_api::{Api, CommandError};
use dss_core::collection::HttpDiscogs;
use dss_core::engine::{EngineSlskd, HttpConnect};
use dss_core::slskd::HttpSlskd;
use futures_util::stream::{Stream, StreamExt as _};
use serde::Deserialize;
use serde_json::Value;
use tokio::sync::broadcast;
use tokio_stream::wrappers::BroadcastStream;

use crate::assets;
use crate::auth::{Auth, Login, Status};
use crate::cidr::Cidr;
use crate::events;

/// The daemon's command surface: the same `Api` the desktop manages, with the real clients.
pub(crate) type DaemonApi = Api<HttpDiscogs, EngineSlskd<HttpSlskd>, HttpConnect>;

/// What every route needs: the commands, and the login that gates them.
#[derive(Clone)]
pub(crate) struct Ctx {
    pub(crate) api: Arc<DaemonApi>,
    pub(crate) auth: Arc<Auth>,
    pub(crate) events: broadcast::Sender<events::Streamed>,
    /// The built SPA, when the operator pointed the daemon at one.
    pub(crate) assets: Option<std::path::PathBuf>,
    /// The networks whose `X-Forwarded-Proto` may be believed.
    pub(crate) trusted_proxies: Vec<Cidr>,
}

impl Ctx {
    pub(crate) fn new(
        api: DaemonApi,
        auth: Arc<Auth>,
        events: broadcast::Sender<events::Streamed>,
        assets: Option<std::path::PathBuf>,
        trusted_proxies: Vec<Cidr>,
    ) -> Self {
        Self {
            api: Arc::new(api),
            auth,
            events,
            assets,
            trusted_proxies,
        }
    }
}

/// One JSON error shape for both transports: `{ code, message }`.
#[derive(Debug)]
pub(crate) struct ApiError {
    status: StatusCode,
    code: &'static str,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
        }
    }

    fn invalid(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, "invalid", message)
    }

    fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, "unauthorized", message)
    }

    fn too_many_requests(message: impl Into<String>) -> Self {
        Self::new(StatusCode::TOO_MANY_REQUESTS, "throttled", message)
    }

    fn internal(message: impl Into<String>) -> Self {
        Self::new(StatusCode::INTERNAL_SERVER_ERROR, "internal", message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            self.status,
            Json(serde_json::json!({ "code": self.code, "message": self.message })),
        )
            .into_response()
    }
}

impl From<CommandError> for ApiError {
    fn from(error: CommandError) -> Self {
        match error {
            CommandError::Invalid { message } => Self::invalid(message),
            CommandError::Unavailable { message } => {
                Self::new(StatusCode::SERVICE_UNAVAILABLE, "unavailable", message)
            }
            CommandError::Internal { message } => Self::internal(message),
        }
    }
}

/// The whole router: health and login are open, everything under `/api` needs a session.
pub(crate) fn router(ctx: Ctx) -> axum::Router {
    let protected = generated_routes()
        .route("/api/get_app_info", post(app_info))
        .route("/api/check_for_update", post(check_for_update))
        .route("/api/lookup_soulseek", post(lookup))
        .route("/api/library_maintenance", post(library_maintenance))
        .route(
            "/api/apply_library_maintenance",
            post(apply_library_maintenance),
        )
        .route("/api/logout", post(logout))
        .route("/api/change_credentials", post(change_credentials))
        .route("/events", get(events))
        .route("/library/audio", get(library_audio));
    axum::Router::new()
        .route("/healthz", get(healthz))
        .route("/auth/status", get(auth_status))
        .route("/register", post(register))
        .route("/login", post(login))
        .merge(protected.layer(middleware::from_fn_with_state(ctx.clone(), require_session)))
        // An unknown command is a JSON 404, not the SPA shell.
        .route("/api/{*rest}", axum::routing::any(no_command))
        .fallback(get(assets::serve))
        .layer(middleware::from_fn(security_headers))
        .with_state(ctx)
}

/// The headers a browser needs to treat this origin as an app and not as a document that may be framed, sniffed or
/// loaded from anywhere else. The CSP names the only sources the bundle uses.
async fn security_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(
        header::HeaderName::from_static("x-content-type-options"),
        header::HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        header::HeaderValue::from_static("same-origin"),
    );
    headers.insert(
        header::HeaderName::from_static("content-security-policy"),
        header::HeaderValue::from_static(
            // Covers are Discogs' own images (i.discogs.com); data: is the inline placeholder. `https:` alone would
            // let any origin serve an image into the page, so the host is named. Everything else stays same-origin.
            "default-src 'self'; img-src 'self' data: https://*.discogs.com; style-src 'self' 'unsafe-inline'; \
             script-src 'self'; worker-src 'self'; manifest-src 'self'; connect-src 'self'; media-src 'self'; \
             frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        ),
    );
    response
}

async fn no_command() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not_found", "no such command")
}

#[derive(Deserialize)]
struct LibraryAudioQuery {
    path: String,
}

fn audio_mime(path: &Path) -> &'static str {
    let Some(ext) = path.extension().and_then(|extension| extension.to_str()) else {
        return "application/octet-stream";
    };
    if ext == "mp3" {
        "audio/mpeg"
    } else if ext == "flac" {
        "audio/flac"
    } else if ext == "ogg" || ext == "oga" {
        "audio/ogg"
    } else if ext == "m4a" {
        "audio/mp4"
    } else {
        "application/octet-stream"
    }
}

async fn library_audio(
    State(ctx): State<Ctx>,
    Query(query): Query<LibraryAudioQuery>,
) -> Result<Response, ApiError> {
    let path = dss_api::tools::resolve_library_audio_path(&ctx.api, &query.path)
        .await
        .map_err(ApiError::from)?;
    let bytes = tokio::fs::read(&path)
        .await
        .map_err(|error| ApiError::internal(error.to_string()))?;
    Ok(([(header::CONTENT_TYPE, audio_mime(&path))], bytes).into_response())
}

async fn healthz() -> Json<Health> {
    Json(Health {
        status: "ok",
        version: env!("CARGO_PKG_VERSION"),
    })
}

#[derive(serde::Serialize)]
struct Health {
    status: &'static str,
    version: &'static str,
}

#[derive(Deserialize)]
struct Credentials {
    username: String,
    password: String,
}

fn credentials(body: &axum::body::Bytes) -> Result<Credentials, ApiError> {
    let body = decode(body)?;
    Ok(Credentials {
        username: take(&body, "username")?,
        password: take(&body, "password")?,
    })
}

/// Whether the first account exists yet: the login page draws "Create account" until it does.
async fn auth_status(State(ctx): State<Ctx>) -> Json<Status> {
    Json(ctx.auth.status())
}

/// First run: create the one account. Refused once it exists, so the network cannot take a configured box.
async fn register(
    State(ctx): State<Ctx>,
    ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let credentials = match credentials(&body) {
        Ok(credentials) => credentials,
        Err(error) => return error.into_response(),
    };
    if !origin_ok(&headers) {
        return ApiError::new(
            StatusCode::FORBIDDEN,
            "cross_origin",
            "cross-origin requests are refused",
        )
        .into_response();
    }
    if ctx.auth.is_configured() {
        return ApiError::new(
            StatusCode::CONFLICT,
            "configured",
            "An account already exists. Sign in instead.",
        )
        .into_response();
    }
    if let Err(error) = ctx
        .auth
        .set_account(&credentials.username, &credentials.password)
    {
        return ApiError::invalid(error.to_string()).into_response();
    }
    match ctx.auth.login(&credentials.username, &credentials.password) {
        Ok(Login::Accepted(token)) => signed_in(&ctx, peer, &headers, &token),
        Ok(_) => ApiError::internal("the account was created but not signed in").into_response(),
        Err(error) => ApiError::internal(error.to_string()).into_response(),
    }
}

/// The cookie that carries a token, `Secure` only where TLS is real and the proxy is one this deployment named.
fn signed_in(ctx: &Ctx, peer: std::net::SocketAddr, headers: &HeaderMap, token: &str) -> Response {
    let trusted = ctx
        .trusted_proxies
        .iter()
        .any(|network| network.contains(peer.ip()));
    let secure = trusted
        && headers
            .get("x-forwarded-proto")
            .and_then(|value| value.to_str().ok())
            .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https"));
    let mut cookie = format!("session={token}; HttpOnly; SameSite=Strict; Path=/");
    if secure {
        cookie.push_str("; Secure");
    }
    ([(header::SET_COOKIE, cookie)], StatusCode::NO_CONTENT).into_response()
}

async fn login(
    State(ctx): State<Ctx>,
    ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let credentials = match credentials(&body) {
        Ok(credentials) => credentials,
        Err(error) => return error.into_response(),
    };
    match ctx.auth.login(&credentials.username, &credentials.password) {
        Ok(Login::Accepted(token)) => signed_in(&ctx, peer, &headers, &token),
        Ok(Login::WrongPassword) => {
            ApiError::unauthorized("wrong name or password").into_response()
        }
        Ok(Login::Throttled) => {
            ApiError::too_many_requests("too many attempts; wait a few minutes").into_response()
        }
        Err(error) => ApiError::internal(error.to_string()).into_response(),
    }
}

/// Signed-in credential change: the first-run `admin`/`admin` becomes the user's own name and password, and the
/// Settings profile uses the same route later. The current password is required, every session is ended, and the
/// caller is signed back in under the new account so the page does not bounce to the login form.
async fn change_credentials(
    State(ctx): State<Ctx>,
    ConnectInfo(peer): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let body = match decode(&body) {
        Ok(body) => body,
        Err(error) => return error.into_response(),
    };
    let current: String = match take(&body, "current_password") {
        Ok(value) => value,
        Err(error) => return error.into_response(),
    };
    let username: String = match take(&body, "username") {
        Ok(value) => value,
        Err(error) => return error.into_response(),
    };
    let password: String = match take(&body, "password") {
        Ok(value) => value,
        Err(error) => return error.into_response(),
    };
    match ctx.auth.verify_current(&current) {
        Ok(true) => {}
        Ok(false) => {
            return ApiError::unauthorized("the current password is wrong").into_response();
        }
        Err(error) => return ApiError::internal(error.to_string()).into_response(),
    }
    if let Err(error) = ctx.auth.set_account(&username, &password) {
        return ApiError::invalid(error.to_string()).into_response();
    }
    match ctx.auth.login(&username, &password) {
        Ok(Login::Accepted(token)) => signed_in(&ctx, peer, &headers, &token),
        Ok(_) => {
            ApiError::internal("the account changed but could not be signed in").into_response()
        }
        Err(error) => ApiError::internal(error.to_string()).into_response(),
    }
}

async fn logout(State(ctx): State<Ctx>, headers: HeaderMap) -> Response {
    if let Some(token) = session_token(&headers) {
        ctx.auth.logout(token);
    }
    (
        [(
            header::SET_COOKIE,
            "session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0".to_owned(),
        )],
        StatusCode::NO_CONTENT,
    )
        .into_response()
}

/// Every `/api` route: a live session, and an origin that matches this host. While the account is still the deployed
/// `admin`/`admin`, only the commands the setup screen needs are allowed: the app is unusable until the user chooses
/// their own credentials, even if someone skips the UI and calls the API directly.
async fn require_session(State(ctx): State<Ctx>, request: Request, next: Next) -> Response {
    if !same_origin(&request) {
        return ApiError::new(
            StatusCode::FORBIDDEN,
            "cross_origin",
            "cross-origin requests are refused",
        )
        .into_response();
    }
    match session_token(request.headers()).filter(|token| ctx.auth.valid(token)) {
        Some(_) => {
            let path = request.uri().path();
            let setup_command = matches!(
                path,
                "/api/get_app_info" | "/api/logout" | "/api/change_credentials"
            );
            if ctx.auth.status().default_account && !setup_command {
                return ApiError::new(
                    StatusCode::FORBIDDEN,
                    "setup_required",
                    "choose your own username and password first",
                )
                .into_response();
            }
            next.run(request).await
        }
        None => ApiError::unauthorized("log in first").into_response(),
    }
}

/// A browser sends `Origin` on cross-origin requests, and `Sec-Fetch-Site` on all of them. A matching origin is the
/// only one allowed; a request with neither is a local client (the CLI) or a same-origin navigation.
fn same_origin(request: &Request) -> bool {
    origin_ok(request.headers())
}

fn origin_ok(headers: &HeaderMap) -> bool {
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if let Some(fetch_site) = headers.get("sec-fetch-site")
        && let Ok(site) = fetch_site.to_str()
        && site != "same-origin"
        && site != "none"
    {
        return false;
    }
    match headers.get(header::ORIGIN) {
        None => true,
        Some(origin) => origin
            .to_str()
            .ok()
            .and_then(|origin| origin.split_once("://").map(|(_, authority)| authority))
            .is_some_and(|authority| authority == host),
    }
}

fn session_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|pair| pair.trim().strip_prefix("session="))
}

/// A command argument: the `camelCase` key the generated bindings send, or the `snake_case` one the Rust name
/// suggests.
/// A missing key is `null`, which deserializes to `None` for an optional argument and fails loudly for a required one.
fn take<T: serde::de::DeserializeOwned>(body: &Value, key: &str) -> Result<T, ApiError> {
    let camel = camel(key);
    let value = body
        .get(key)
        .or_else(|| body.get(&camel))
        .cloned()
        .unwrap_or(Value::Null);
    serde_json::from_value(value).map_err(|error| ApiError::invalid(format!("`{key}`: {error}")))
}

fn camel(snake: &str) -> String {
    let mut out = String::new();
    for (index, part) in snake.split('_').enumerate() {
        if index == 0 {
            out.push_str(part);
            continue;
        }
        let mut chars = part.chars();
        if let Some(first) = chars.next() {
            out.extend(first.to_uppercase());
            out.push_str(chars.as_str());
        }
    }
    out
}

/// The notice stream. Forwards each notice; a subscriber that falls behind is told to reset rather than being
/// handed a gap. There is no hello `invalidate_all`: a fresh browser already fetches once on mount, and a second
/// wave on connect duplicated every query (issue #78). The browser transport re-invalidates on SSE *reconnect*
/// so a late mid-session reset still lands.
async fn events(State(ctx): State<Ctx>) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let live = BroadcastStream::new(ctx.events.subscribe()).map(|received| {
        let streamed =
            received.unwrap_or_else(|_| events::Streamed::notice(events::invalidate_all()));
        Ok(Event::default()
            .event(streamed.name)
            .data(streamed.data.to_string()))
    });
    Sse::new(live).keep_alive(KeepAlive::default())
}

/// Decodes a command body: an empty body is "no arguments", anything else must be JSON.
fn decode(body: &axum::body::Bytes) -> Result<Value, ApiError> {
    if body.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(body)
        .map_err(|error| ApiError::invalid(format!("the arguments are not JSON: {error}")))
}

/// The build, for the Help page and the dev badge. The daemon's version is its own crate, not a bundle's.
async fn app_info(State(ctx): State<Ctx>) -> Json<AppInfoDto> {
    Json(dss_api::maintenance::get_app_info(
        env!("CARGO_PKG_VERSION"),
        ctx.api.paths.data_dir(),
    ))
}

/// Soft check against the published dist manifest. Offline or a bad body → `unknown`, never an error.
async fn check_for_update() -> Json<UpdateCheckDto> {
    let current = env!("CARGO_PKG_VERSION");
    let dto = match fetch_manifest().await {
        Ok(body) => evaluate(current, daemon_channel(), &body),
        Err(detail) => UpdateCheckDto {
            status: UpdateStatusDto::Unknown,
            current: current.to_owned(),
            latest: None,
            notes_url: None,
            action: None,
            detail: Some(detail),
        },
    };
    Json(dto)
}

fn daemon_channel() -> UpdateChannel {
    if Path::new("/.dockerenv").exists() {
        return UpdateChannel::ServerGhcr;
    }
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    {
        UpdateChannel::DaemonLinuxX64
    }
    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        UpdateChannel::DaemonMacosArm64
    }
    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        UpdateChannel::DaemonMacosX64
    }
    #[cfg(all(target_os = "windows", target_arch = "x86_64"))]
    {
        UpdateChannel::DaemonWindowsX64
    }
    #[cfg(not(any(
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "macos", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "x86_64"),
        all(target_os = "windows", target_arch = "x86_64"),
    )))]
    {
        UpdateChannel::ServerGhcr
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "update check is shell ops against GitHub Releases, not a domain adapter"
)]
async fn fetch_manifest() -> Result<String, String> {
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .get(MANIFEST_URL)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("manifest HTTP {}", response.status()));
    }
    response.text().await.map_err(|error| error.to_string())
}

/// The manual search. Each partial answer is pushed as a `lookup-progress` event while the final one comes back
/// here.
async fn lookup(
    State(ctx): State<Ctx>,
    body: axum::body::Bytes,
) -> Result<Json<LookupDto>, ApiError> {
    let body = decode(&body)?;
    let events = ctx.events.clone();
    let out = dss_api::manual::lookup_soulseek(
        &ctx.api,
        take(&body, "request_id")?,
        take(&body, "artist")?,
        take(&body, "title")?,
        take(&body, "track")?,
        take(&body, "discogs_release")?,
        |progress| {
            // The page filters by request id, so a second client's search never lands in this one's list.
            if let Ok(data) = serde_json::to_value(progress) {
                events
                    .send(events::Streamed {
                        name: "lookup-progress",
                        data,
                    })
                    .ok();
            }
        },
    )
    .await?;
    Ok(Json(out))
}

/// One library maintenance scan. Progress ticks go out as `maintenance-progress` on the SSE stream.
async fn library_maintenance(
    State(ctx): State<Ctx>,
    body: axum::body::Bytes,
) -> Result<Json<dss_api::tools::MaintenanceDto>, ApiError> {
    let body = decode(&body)?;
    let events = ctx.events.clone();
    let out =
        dss_api::tools::library_maintenance(&ctx.api, take(&body, "release")?, move |progress| {
            if let Ok(data) = serde_json::to_value(progress) {
                events
                    .send(events::Streamed {
                        name: "maintenance-progress",
                        data,
                    })
                    .ok();
            }
        })
        .await?;
    Ok(Json(out))
}

/// Bulk apply from a saved maintenance report. Progress ticks go out as `maintenance-progress` on the SSE stream.
async fn apply_library_maintenance(
    State(ctx): State<Ctx>,
    body: axum::body::Bytes,
) -> Result<Json<dss_api::tools::EnrichReportDto>, ApiError> {
    let body = decode(&body)?;
    let events = ctx.events.clone();
    let out = dss_api::tools::apply_library_maintenance(
        &ctx.api,
        take(&body, "json_path")?,
        take(&body, "options")?,
        move |progress| {
            if let Ok(data) = serde_json::to_value(progress) {
                events
                    .send(events::Streamed {
                        name: "maintenance-progress",
                        data,
                    })
                    .ok();
            }
        },
    )
    .await?;
    Ok(Json(out))
}

/// The cleanup stop is synchronous: it flips a flag, so the running pass sees it at its next file.
async fn cancel_cleanup(api: &DaemonApi) -> Result<(), CommandError> {
    dss_api::tools::cancel_cleanup(api);
    Ok(())
}

/// Two commands in `dss-api` are synchronous; the macro only calls `async` functions.
async fn get_engine_status(api: &DaemonApi) -> Result<EngineStatusDto, CommandError> {
    Ok(dss_api::engine::get_engine_status(api))
}

async fn get_legacy_status(api: &DaemonApi) -> Result<LegacyStatusDto, CommandError> {
    dss_api::legacy::get_legacy_status(api)
}

/// Declares the command routes: `"name" => function (arg: Type, ...)`. The arguments are the command's user-facing
/// ones, exactly as the Tauri wrapper takes them.
macro_rules! commands {
    ($( $name:literal => $function:path, ( $( $arg:ident : $ty:ty ),* ) ),* $(,)?) => {
        fn generated_routes() -> axum::Router<Ctx> {
            let mut router = axum::Router::new();
            $(
                router = router.route(
                    concat!("/api/", $name),
                    axum::routing::post(
                        |axum::extract::State(ctx): axum::extract::State<Ctx>,
                         body: axum::body::Bytes| async move {
                            let _body: Value = decode(&body)?;
                            $( let $arg: $ty = take(&_body, stringify!($arg))?; )*
                            let out = $function(&ctx.api, $($arg),*).await?;
                            Ok::<_, ApiError>(axum::Json(
                                serde_json::to_value(out)
                                    .map_err(|error| ApiError::internal(error.to_string()))?,
                            ))
                        },
                    ),
                );
            )*
            router
        }
    };
}

commands! {
    "get_auto" => dss_api::auto::get_auto, (),
    "save_schedule" => dss_api::auto::save_schedule, (schedule: ScheduleDto),
    "run_auto_pass" => dss_api::auto::run_auto_pass, (),
    "get_statistics" => dss_api::diagnostics::get_statistics, (),
    "get_diagnostics" => dss_api::diagnostics::get_diagnostics, (),
    "get_jobs" => dss_api::diagnostics::get_jobs, (),
    "clear_failed_jobs" => dss_api::diagnostics::clear_failed_jobs, (),
    "repair_rollups" => dss_api::diagnostics::repair_rollups, (),
    "write_diagnostics" => dss_api::diagnostics::write_diagnostics, (),
    "get_live" => dss_api::diagnostics::get_live, (areas: Vec<String>, level: Option<String>, limit: Option<u32>),
    "get_engine_status" => get_engine_status, (),
    "save_soulseek_account" => dss_api::engine::save_soulseek_account, (username: String, password: String, confirm_swap: bool),
    "use_external_engine" => dss_api::engine::use_external_engine, (url: String, api_key: String),
    "use_bundled_engine" => dss_api::engine::use_bundled_engine, (),
    "check_listen_port" => dss_api::engine::check_listen_port, (),
    "get_legacy_status" => get_legacy_status, (),
    "import_legacy" => dss_api::legacy::import_legacy, (),
    "list_releases" => dss_api::library::list_releases, (request: ListRequest),
    "list_active_transfers" => dss_api::release::list_active_transfers, (),
    "get_running" => dss_api::maintenance::get_running, (),
    "clear_search_queue" => dss_api::maintenance::clear_search_queue, (),
    "cancel_all_downloads" => dss_api::maintenance::cancel_all_downloads, (),
    "stop_all_automation" => dss_api::maintenance::stop_all_automation, (cancel_downloads: bool),
    "get_connections" => dss_api::maintenance::get_connections, (),
    "search_discogs" => dss_api::manual::search_discogs, (query: String, limit: Option<u32>),
    "keep_manual_release" => dss_api::manual::keep_manual_release, (discogs_release: u32),
    "repick_manual_release" => dss_api::manual::repick_manual_release, (release: u32, discogs_release: u32),
    "apply_discogs_metadata" => dss_api::manual::apply_discogs_metadata, (release: u32, discogs_release: u32),
    "download_suggestion" => dss_api::manual::download_suggestion, (search_id: u32, rank: u32, positions: Option<Vec<String>>),
    "download_suggestion_unverified" => dss_api::manual::download_suggestion_unverified, (search_id: u32, rank: u32),
    "get_needs_you" => dss_api::needs_you::get_needs_you, (),
    "palette_hits" => dss_api::palette::palette_hits, (text: String, limit: Option<u32>),
    "get_release" => dss_api::release::get_release, (release_id: u32),
    "hunt_release" => dss_api::release::hunt_release, (release_id: u32),
    "stop_hunt" => dss_api::release::stop_hunt, (release_id: u32),
    "skip_release" => dss_api::release::skip_release, (release_id: u32),
    "unskip_release" => dss_api::release::unskip_release, (release_id: u32),
    "remove_release" => dss_api::release::remove_release, (release_id: u32),
    "apply_discogs_cover_art" => dss_api::release::apply_discogs_cover_art, (release_id: u32),
    "scan_release_artwork" => dss_api::release::scan_release_artwork, (release_id: u32),
    "apply_on_disk_artwork_variant" => dss_api::release::apply_on_disk_artwork_variant, (release_id: u32, fingerprint: String),
    "download_best" => dss_api::release::download_best, (release_id: u32),
    "download_best_unverified" => dss_api::release::download_best_unverified, (release_id: u32),
    "download_tracks" => dss_api::release::download_tracks, (release_id: u32, positions: Vec<String>),
    "download_picks" => dss_api::release::download_picks, (release_id: u32, picks: Vec<PickDto>, whole_release: bool),
    "search_track_now" => dss_api::release::search_track_now, (release_id: u32, position: String),
    "set_track_wanted" => dss_api::release::set_track_wanted, (release_id: u32, position: String, wanted: bool),
    "hunt_track" => dss_api::release::hunt_track, (release_id: u32, position: String),
    "cancel_transfers" => dss_api::release::cancel_transfers, (release_id: u32),
    "cancel_transfer" => dss_api::release::cancel_transfer, (release_id: u32, position: String),
    "get_handling" => dss_api::release::get_handling, (),
    "retry_release" => dss_api::release::retry_release, (release_id: u32),
    "retry_matching" => dss_api::release::retry_matching, (request: ListRequest),
    "hunt_matching" => dss_api::release::hunt_matching, (request: ListRequest),
    "hunt_selected" => dss_api::release::hunt_selected, (release_ids: Vec<u32>),
    "save_library_report" => dss_api::report::save_library_report, (markdown: String, json: String),
    "list_library_reports" => dss_api::report::list_library_reports, (),
    "clear_library_reports" => dss_api::report::clear_library_reports, (),
    "save_report_copy" => dss_api::report::save_report_copy, (id: String, format: String, destination: String),
    "read_library_report" => dss_api::report::read_library_report, (id: String, format: String),
    "get_settings" => dss_api::settings::get_settings, (),
    "save_folders" => dss_api::settings::save_folders, (folders: FoldersDto),
    "connect_discogs" => dss_api::settings::connect_discogs, (token: String),
    "disconnect_discogs" => dss_api::settings::disconnect_discogs, (),
    "sync_discogs" => dss_api::settings::sync_discogs, (full: bool),
    "save_preferences" => dss_api::settings::save_preferences, (preferences: PreferencesDto),
    "save_auto_scope" => dss_api::settings::save_auto_scope, (scope: AutoScopeDto),
    "finish_onboarding" => dss_api::settings::finish_onboarding, (),
    "load_library_maintenance" => dss_api::tools::load_library_maintenance, (json_path: Option<String>),
    "rename_track" => dss_api::tools::rename_track, (release: u32, position: String),
    "rename_tracks" => dss_api::tools::rename_tracks, (rows: Vec<BatchRowDto>),
    "file_tracks" => dss_api::tools::file_tracks, (rows: Vec<BatchRowDto>),
    "clear_stale_filed" => dss_api::tools::clear_stale_filed, (release: u32, position: String),
    "drop_duplicate_copy" => dss_api::tools::drop_duplicate_copy, (release: u32, keeper_path: String, drop_path: String),
    "write_track_tags" => dss_api::tools::write_track_tags, (release: u32, position: String),
    "delete_untracked" => dss_api::tools::delete_untracked, (path: String),
    "delete_filed_track" => dss_api::tools::delete_filed_track, (release: u32, position: String),
    "remove_track" => dss_api::tools::remove_track, (release: u32, position: String),
    "delete_release_files" => dss_api::tools::delete_release_files, (release: u32),
    "read_library_path_log" => dss_api::tools::read_library_path_log, (kind: String),
    "check_tracklist" => dss_api::tools::check_tracklist, (release: u32),
    "refresh_tracklist" => dss_api::tools::refresh_tracklist, (release: u32),
    "file_local_file" => dss_api::tools::file_local_file, (release: u32, position: String, path: String),
    "adopt_orphan_folder" => dss_api::tools::adopt_orphan_folder, (folder: String, discogs_release: u32, scope: dss_api::library::ScopeDto),
    "repoint_preview" => dss_api::tools::repoint_preview, (from: String),
    "repoint_library_root" => dss_api::tools::repoint_library_root, (from: String, to: String),
    "cancel_cleanup" => cancel_cleanup, (),
}
