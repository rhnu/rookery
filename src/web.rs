use std::borrow::Cow;

use axum::{
    Router,
    body::Bytes,
    http::{HeaderValue, header},
    routing::{MethodRouter, get},
};
use rust_embed::{Embed, EmbeddedFile};

#[derive(Embed)]
#[folder = "web/dist/"]
struct WebAssets;

/// Serve the inbox and each built asset at its exact URL.
pub fn routes() -> Router {
    WebAssets::iter().fold(Router::new(), |router, path| {
        let file = WebAssets::get(&path).expect("listed asset is embedded");
        let route = if path == "index.html" {
            "/".into()
        } else {
            format!("/{path}")
        };
        router.route(&route, asset(file, path.starts_with("assets/")))
    })
}

fn asset(file: EmbeddedFile, fingerprinted: bool) -> MethodRouter {
    let content_type = match file.metadata.mimetype() {
        "text/html" => "text/html; charset=utf-8",
        "text/css" => "text/css; charset=utf-8",
        "text/javascript" => "text/javascript; charset=utf-8",
        "image/x-icon" => "image/vnd.microsoft.icon",
        content_type => content_type,
    };
    let content_type =
        HeaderValue::from_str(content_type).expect("embedded MIME type is a valid header value");
    let bytes = match file.data {
        Cow::Borrowed(bytes) => Bytes::from_static(bytes),
        Cow::Owned(bytes) => Bytes::from(bytes),
    };
    // Vite fingerprints its JS, CSS and fonts. Entrypoints must pick up new builds.
    let cache_policy = if fingerprinted {
        "public, max-age=31536000, immutable"
    } else {
        "no-store"
    };
    get(move || async move {
        (
            [
                (header::CONTENT_TYPE, content_type),
                (
                    header::CACHE_CONTROL,
                    HeaderValue::from_static(cache_policy),
                ),
            ],
            bytes,
        )
    })
}
