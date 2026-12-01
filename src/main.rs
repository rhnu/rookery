mod api;
mod auth;
mod config;
mod mime;
mod origin;
mod store;
mod web;

use std::sync::Arc;

use anyhow::{Context, Result};
use tokio::{net::TcpListener, sync::Notify};
use tracing::{error, info};
use tracing_subscriber::EnvFilter;

use crate::{api::App, auth::Auth, config::Config, store::Store};

#[tokio::main]
async fn main() -> Result<()> {
    let filter = match std::env::var("RUST_LOG") {
        Ok(value) => EnvFilter::try_new(value).context("invalid RUST_LOG filter")?,
        Err(std::env::VarError::NotPresent) => EnvFilter::new("info"),
        Err(source) => return Err(source).context("read RUST_LOG"),
    };
    tracing_subscriber::fmt().with_env_filter(filter).init();

    let config = Config::from_env()?;
    let store = Store::open(&config.database).context("open mailbox")?;
    let notify = Arc::new(Notify::new());
    let app = App {
        auth: Auth::new(&config.password, &config.token, config.origin.is_https()),
        origin: config.origin,
        store: store.clone(),
        pending: notify.clone(),
        log_requests: config.log_requests,
    };
    let listener = TcpListener::bind(config.bind)
        .await
        .context("bind HTTP listener")?;
    info!(address = %listener.local_addr()?, database = %config.database.display(), "starting Rookery");
    let parser = tokio::spawn(parse_pending(store, notify));
    let result = axum::serve(listener, api::router(app))
        .with_graceful_shutdown(shutdown_signal())
        .await;
    parser.abort();
    result.context("serve HTTP")
}

/// Work starts from committed records, including any left by the previous process.
async fn parse_pending(store: Store, notify: Arc<Notify>) {
    loop {
        let store = store.clone();
        match tokio::task::spawn_blocking(move || store.process_next()).await {
            Ok(Ok(true)) => continue,
            Ok(Ok(false)) => notify.notified().await,
            Ok(Err(cause)) => {
                error!(?cause, "could not process the next stored message");
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            }
            Err(cause) => {
                error!(?cause, "mail processing task stopped unexpectedly");
                tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            }
        }
    }
}

async fn shutdown_signal() {
    #[cfg(unix)]
    {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => tokio::select! {
                result = tokio::signal::ctrl_c() => if let Err(cause) = result { error!(?cause, "interrupt signal failed"); },
                _ = signal.recv() => {},
            },
            Err(cause) => error!(?cause, "could not install termination signal handler"),
        }
    }
    #[cfg(not(unix))]
    if let Err(cause) = tokio::signal::ctrl_c().await {
        error!(?cause, "interrupt signal failed");
    }
}
