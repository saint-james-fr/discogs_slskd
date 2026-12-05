//! The built SPA: the folder a container image copies in, served as the app's own origin.
//!
//! Everything here is public, because the login page has to load before there is a session. The API stays behind
//! `/api`, which this never answers for.

use std::path::Path;

use axum::extract::State;
use axum::http::{StatusCode, Uri, header};
use axum::response::{IntoResponse, Response};

use crate::http::Ctx;

/// Serves a file, or `index.html` for a client-side route. Hashed assets are immutable; the shell is not.
pub(crate) async fn serve(State(ctx): State<Ctx>, uri: Uri) -> Response {
    let Some(dir) = ctx.assets.as_deref() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            "This daemon has no web assets. Start it with `--assets <dir>` pointing at the built web folder.",
        )
            .into_response();
    };
    let requested = uri.path().trim_start_matches('/');
    let requested = if requested.is_empty() {
        "index.html"
    } else {
        requested
    };
    if !safe(requested) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let file = dir.join(requested);
    let (file, cache) = if file.is_file() {
        let cache = if requested.starts_with("assets/") {
            "public, max-age=31536000, immutable"
        } else {
            "no-cache"
        };
        (file, cache)
    } else if has_extension(requested) {
        return StatusCode::NOT_FOUND.into_response();
    } else {
        (dir.join("index.html"), "no-cache")
    };
    match tokio::fs::read(&file).await {
        Ok(bytes) => (
            [
                (header::CONTENT_TYPE, content_type(&file).to_owned()),
                (header::CACHE_CONTROL, cache.to_owned()),
            ],
            bytes,
        )
            .into_response(),
        Err(error) => {
            tracing::warn!(%error, path = %file.display(), "could not read a web asset");
            StatusCode::NOT_FOUND.into_response()
        }
    }
}

/// A request path is safe when it is made of plain segments: no climbing out of the asset folder.
fn safe(path: &str) -> bool {
    path.split('/')
        .all(|segment| !segment.is_empty() && segment != ".." && !segment.contains('\\'))
}

fn has_extension(path: &str) -> bool {
    Path::new(path).extension().is_some()
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|extension| extension.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("webmanifest") => "application/manifest+json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        _ => "application/octet-stream",
    }
}
