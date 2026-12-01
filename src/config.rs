use std::{env, net::SocketAddr, path::PathBuf};

use anyhow::{Context, Result, ensure};

use crate::{
    notification::{NotificationBackend, Notifications, bark::Bark},
    origin::SiteOrigin,
};

pub struct Config {
    pub bind: SocketAddr,
    pub origin: SiteOrigin,
    pub notifications: Option<Notifications>,
    pub database: PathBuf,
    pub password: String,
    pub token: String,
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
        let origin =
            SiteOrigin::parse(&required("ROOKERY_ORIGIN")?).context("invalid ROOKERY_ORIGIN")?;
        Ok(Self {
            notifications: notifications(&origin)?,
            origin,
            bind: setting("ROOKERY_BIND", "127.0.0.1:8080")?
                .parse()
                .context("invalid ROOKERY_BIND")?,
            database: setting("ROOKERY_DB", "data/rookery.sqlite3")?.into(),
            password,
            token,
            log_requests: setting("ROOKERY_LOG_REQUESTS", "true")?
                .parse()
                .context("invalid ROOKERY_LOG_REQUESTS")?,
        })
    }
}

fn notifications(origin: &SiteOrigin) -> Result<Option<Notifications>> {
    let name = setting("ROOKERY_NOTIFICATION_BACKEND", "disabled")?;
    let backend: Box<dyn NotificationBackend> = match name.as_str() {
        "disabled" => return Ok(None),
        "bark" => Box::new(Bark::new(
            origin.as_str(),
            &setting("ROOKERY_BARK_SERVER_URL", "https://api.day.app")?,
            required("ROOKERY_BARK_DEVICE_KEY")?,
            setting("ROOKERY_BARK_GROUP", "Rookery")?,
            optional("ROOKERY_BARK_SOUND")?,
            optional("ROOKERY_BARK_LEVEL")?,
        )?),
        _ => anyhow::bail!("ROOKERY_NOTIFICATION_BACKEND must be disabled or bark"),
    };
    let include_preview = setting("ROOKERY_NOTIFICATION_PREVIEW", "false")?
        .parse()
        .context("invalid ROOKERY_NOTIFICATION_PREVIEW")?;
    tracing::info!(backend = %name, preview = include_preview, "mail notifications enabled");
    Ok(Some(Notifications {
        backend,
        include_preview,
    }))
}

fn optional(name: &str) -> Result<Option<String>> {
    let value = setting(name, "")?;
    Ok((!value.is_empty()).then_some(value))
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
