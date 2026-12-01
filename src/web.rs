use axum::{
    Router,
    http::header,
    routing::{MethodRouter, get},
};

/// Serve the inbox and its installable web assets from the application binary.
pub fn routes() -> Router {
    const HTML: &str = "text/html; charset=utf-8";
    const JS: &str = "text/javascript; charset=utf-8";
    const PNG: &str = "image/png";

    Router::new()
        .route("/", asset(HTML, include_bytes!("../web/index.html")))
        .route("/app.js", asset(JS, include_bytes!("../web/app.js")))
        .route(
            "/style.css",
            asset(
                "text/css; charset=utf-8",
                include_bytes!("../web/style.css"),
            ),
        )
        .route("/sw.js", asset(JS, include_bytes!("../web/sw.js")))
        .route(
            "/offline.html",
            asset(HTML, include_bytes!("../web/offline.html")),
        )
        .route(
            "/manifest.webmanifest",
            asset(
                "application/manifest+json",
                include_bytes!("../web/manifest.webmanifest"),
            ),
        )
        .route(
            "/favicon.ico",
            asset(
                "image/vnd.microsoft.icon",
                include_bytes!("../web/icons/favicon.ico"),
            ),
        )
        .route(
            "/icons/rookery.svg",
            asset("image/svg+xml", include_bytes!("../web/icons/rookery.svg")),
        )
        .route(
            "/icons/rookery-192.png",
            asset(PNG, include_bytes!("../web/icons/rookery-192.png")),
        )
        .route(
            "/icons/rookery-512.png",
            asset(PNG, include_bytes!("../web/icons/rookery-512.png")),
        )
        .route(
            "/icons/rookery-maskable.png",
            asset(PNG, include_bytes!("../web/icons/rookery-maskable.png")),
        )
        .route(
            "/icons/apple-touch-icon-152.png",
            asset(PNG, include_bytes!("../web/icons/apple-touch-icon-152.png")),
        )
        .route(
            "/icons/apple-touch-icon-167.png",
            asset(PNG, include_bytes!("../web/icons/apple-touch-icon-167.png")),
        )
        .route(
            "/apple-touch-icon.png",
            asset(PNG, include_bytes!("../web/icons/apple-touch-icon.png")),
        )
}

fn asset(content_type: &'static str, bytes: &'static [u8]) -> MethodRouter {
    get(move || async move { ([(header::CONTENT_TYPE, content_type)], bytes) })
}
