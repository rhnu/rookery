use anyhow::{Context, Result, ensure};
use axum::http::{HeaderMap, header};
use url::{Host, Url};

/// The browser-visible origin configured for the inbox.
#[derive(Clone)]
pub struct SiteOrigin(String);

impl SiteOrigin {
    pub fn parse(input: &str) -> Result<Self> {
        let (_, authority) = input
            .split_once("://")
            .context("expected an absolute origin")?;
        let authority = authority.strip_suffix('/').unwrap_or(authority);
        // Check the input before URL parsing can normalize away credentials or path segments.
        ensure!(
            !authority.is_empty()
                && !authority.contains(['/', '\\', '@', '?', '#'])
                && !input
                    .bytes()
                    .any(|byte| byte.is_ascii_whitespace() || byte.is_ascii_control()),
            "expected only a scheme, host and optional port"
        );

        let url = Url::parse(input).context("invalid origin URL")?;
        let host = url.host().context("expected an origin host")?;
        let loopback = match host {
            Host::Domain(domain) => domain == "localhost",
            Host::Ipv4(address) => address.is_loopback(),
            Host::Ipv6(address) => address.is_loopback(),
        };
        ensure!(
            url.scheme() == "https" || (url.scheme() == "http" && loopback),
            "expected HTTPS or a loopback HTTP origin"
        );
        Ok(Self(url.origin().ascii_serialization()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }

    pub fn is_https(&self) -> bool {
        self.as_str().starts_with("https://")
    }

    /// Browsers send the serialized origin as a single header value.
    pub fn matches(&self, headers: &HeaderMap) -> bool {
        let mut origins = headers.get_all(header::ORIGIN).iter();
        origins
            .next()
            .is_some_and(|value| value.as_bytes() == self.as_str().as_bytes())
            && origins.next().is_none()
    }
}

#[cfg(test)]
mod tests;
