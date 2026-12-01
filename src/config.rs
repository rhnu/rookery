use std::{env, net::SocketAddr, path::PathBuf};

use anyhow::{Context, Result, ensure};

pub struct Config {
    pub bind: SocketAddr,
    pub database: PathBuf,
    pub password: String,
    pub token: String,
    pub secure_cookie: bool,
    pub log_requests: bool,
}

impl Config {
    pub fn from_env() -> Result<Self> {
        let password = required("ROOKERY_PASSWORD")?;
        let token = required("ROOKERY_INGEST_TOKEN")?;
        ensure!(
            password != token,
            "set distinct values for ROOKERY_PASSWORD and ROOKERY_INGEST_TOKEN"
        );
        ensure!(
            token.bytes().all(|b| b.is_ascii_graphic()),
            "ROOKERY_INGEST_TOKEN must be printable ASCII without spaces"
        );
        Ok(Self {
            bind: setting("ROOKERY_BIND", "127.0.0.1:8080")?
                .parse()
                .context("invalid ROOKERY_BIND")?,
            database: setting("ROOKERY_DB", "data/rookery.sqlite3")?.into(),
            password,
            token,
            secure_cookie: setting("ROOKERY_COOKIE_SECURE", "true")?
                .parse()
                .context("invalid ROOKERY_COOKIE_SECURE")?,
            log_requests: setting("ROOKERY_LOG_REQUESTS", "true")?
                .parse()
                .context("invalid ROOKERY_LOG_REQUESTS")?,
        })
    }
}

fn required(name: &str) -> Result<String> {
    let value = env::var(name).with_context(|| format!("read {name}"))?;
    ensure!(!value.trim().is_empty(), "{name} cannot be empty");
    Ok(value)
}

fn setting(name: &str, default: &str) -> Result<String> {
    match env::var(name) {
        Ok(value) => Ok(value),
        Err(env::VarError::NotPresent) => Ok(default.to_owned()),
        Err(source) => Err(source).with_context(|| format!("read {name}")),
    }
}
