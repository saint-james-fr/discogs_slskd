//! The HTTP surface: one POST per command, a login, and the session cookie that gates both.
//!
//! The routes are generated from the same `dss-api` functions the Tauri wrappers call, so a command cannot exist in
//! one transport and not the other.

#![expect(
    clippy::disallowed_types,
    reason = "the HTTP edge parses untyped command arguments, the way the IPC edge does"
)]

use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, middleware};
use dss_api::library::ListRequest;
use dss_api::{Api, CommandError};
use dss_core::collection::HttpDiscogs;
use dss_core::engine::{EngineSlskd, HttpConnect};
use dss_core::slskd::HttpSlskd;
use serde::Deserialize;
use serde_json::Value;

use crate::auth::{Auth, Login};

/// The daemon's command surface: the same `Api` the desktop manages, with the real clients.
pub(crate) type DaemonApi = Api<HttpDiscogs, EngineSlskd<HttpSlskd>, HttpConnect>;

/// What every route needs: the commands, and the login that gates them.
#[derive(Clone)]
pub(crate) struct Ctx {
    pub(crate) api: Arc<DaemonApi>,
    pub(crate) auth: Arc<Auth>,
}

impl Ctx {
    pub(crate) fn new(api: DaemonApi, auth: Arc<Auth>) -> Self {
        Self {
            api: Arc::new(api),
            auth,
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
    let protected = command_routes().route("/api/logout", post(logout));
    axum::Router::new()
        .route("/healthz", get(healthz))
        .route("/login", post(login))
        .merge(protected.layer(middleware::from_fn_with_state(ctx.clone(), require_session)))
        .with_state(ctx)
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
    password: String,
}

async fn login(
    State(ctx): State<Ctx>,
    headers: HeaderMap,
    Json(credentials): Json<Credentials>,
) -> Response {
    match ctx.auth.login(&credentials.password) {
        Ok(Login::Accepted(token)) => {
            let secure = headers
                .get("x-forwarded-proto")
                .and_then(|value| value.to_str().ok())
                .is_some_and(|scheme| scheme.eq_ignore_ascii_case("https"));
            let mut cookie = format!("session={token}; HttpOnly; SameSite=Strict; Path=/");
            if secure {
                cookie.push_str("; Secure");
            }
            ([(header::SET_COOKIE, cookie)], StatusCode::NO_CONTENT).into_response()
        }
        Ok(Login::WrongPassword) => ApiError::unauthorized("wrong password").into_response(),
        Ok(Login::Throttled) => {
            ApiError::too_many_requests("too many attempts; wait a few minutes").into_response()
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

/// Every `/api` route: a live session, and an origin that matches this host.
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
        Some(_) => next.run(request).await,
        None => ApiError::unauthorized("log in first").into_response(),
    }
}

/// A browser sends `Origin` on cross-origin requests, and `Sec-Fetch-Site` on all of them. A matching origin is the
/// only one allowed; a request with neither is a local client (the CLI) or a same-origin navigation.
fn same_origin(request: &Request) -> bool {
    let host = request
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if let Some(fetch_site) = request.headers().get("sec-fetch-site")
        && let Ok(site) = fetch_site.to_str()
        && site != "same-origin"
        && site != "none"
    {
        return false;
    }
    match request.headers().get(header::ORIGIN) {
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

/// Declares the command routes: `"name" => function (arg: Type, ...)`. The arguments are the command's user-facing
/// ones, exactly as the Tauri wrapper takes them.
macro_rules! commands {
    ($( $name:literal => $function:path, ( $( $arg:ident : $ty:ty ),* ) ),* $(,)?) => {
        fn command_routes() -> axum::Router<Ctx> {
            let mut router = axum::Router::new();
            $(
                router = router.route(
                    concat!("/api/", $name),
                    axum::routing::post(
                        |axum::extract::State(ctx): axum::extract::State<Ctx>,
                         body: axum::body::Bytes| async move {
                            let _body: Value = if body.is_empty() {
                                Value::Null
                            } else {
                                serde_json::from_slice(&body).map_err(|error| {
                                    ApiError::invalid(format!("the arguments are not JSON: {error}"))
                                })?
                            };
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
    "get_settings" => dss_api::settings::get_settings, (),
    "get_statistics" => dss_api::diagnostics::get_statistics, (),
    "get_release" => dss_api::release::get_release, (release_id: u32),
    "list_releases" => dss_api::library::list_releases, (request: ListRequest),
    "get_auto" => dss_api::auto::get_auto, (),
}
