//! Loopback-only static server for the Kewas browser build.
#![forbid(unsafe_code)]
use axum::{Router, http::HeaderValue, response::Redirect, routing::get};
use std::{io, path::Path};
use tower_http::{services::ServeDir, set_header::SetResponseHeaderLayer};

#[tokio::main(flavor = "current_thread")]
async fn main() -> io::Result<()> {
    let site = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../dist")
        .canonicalize()?;
    for required in [
        "index.html",
        "models/manifest.json",
        "assets/capture-processor.js",
    ] {
        if !site.join(required).is_file() {
            return Err(io::Error::other("Missing browser build. Run npm run dev."));
        }
    }
    let app = Router::new()
        .route("/", get(|| async { Redirect::temporary("/kewas/") }))
        .nest_service("/kewas", ServeDir::new(site))
        .layer(SetResponseHeaderLayer::overriding(
            axum::http::header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            axum::http::HeaderName::from_static("cross-origin-opener-policy"),
            HeaderValue::from_static("same-origin"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            axum::http::HeaderName::from_static("cross-origin-embedder-policy"),
            HeaderValue::from_static("require-corp"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            axum::http::HeaderName::from_static("x-content-type-options"),
            HeaderValue::from_static("nosniff"),
        ));
    let socket = tokio::net::TcpListener::bind(("127.0.0.1", 5174)).await?;
    println!("Kewas http://{}/kewas/", socket.local_addr()?);
    axum::serve(socket, app).await
}
