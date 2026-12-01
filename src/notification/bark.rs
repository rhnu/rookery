use std::time::{Duration, SystemTime};

use anyhow::{Context, Result, anyhow, ensure};
use reqwest::{
    Client, Response, Url,
    header::{CONTENT_TYPE, RETRY_AFTER},
};
use serde::Serialize;
use sha2::{Digest, Sha256};

use super::{NewMail, NotificationBackend, SendFailure, SendFuture};

#[cfg(test)]
mod tests;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
const RESPONSE_LIMIT: usize = 8 * 1024;
const APNS_PAYLOAD_LIMIT: usize = 4096;
const APNS_ENVELOPE_ALLOWANCE: usize = 256;
const SUBJECT_LIMIT: usize = 320;
const SENDER_LIMIT: usize = 480;
// Accommodates an SMTP envelope address even if its local part needs JSON escapes.
const RECIPIENT_LIMIT: usize = 768;
const PREVIEW_LIMIT: usize = 896;

pub(crate) struct Bark {
    client: Client,
    endpoint: Url,
    origin: String,
    instance_id: String,
    icon: String,
    device_key: String,
    group: String,
    sound: Option<String>,
    level: Option<String>,
}

#[derive(Serialize)]
struct Push<'a> {
    device_key: &'a str,
    id: String,
    title: String,
    subtitle: String,
    body: String,
    url: String,
    icon: &'a str,
    group: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    sound: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    level: Option<&'a str>,
}

impl Bark {
    /// Creates a Bark API client for a configured server and Rookery public origin.
    pub(crate) fn new(
        origin: &str,
        server_url: &str,
        device_key: String,
        group: String,
        sound: Option<String>,
        level: Option<String>,
    ) -> Result<Self> {
        ensure!(
            !device_key.is_empty() && device_key.bytes().all(|byte| byte.is_ascii_graphic()),
            "Bark device key must be printable ASCII without spaces"
        );
        ensure!(
            matches!(
                level.as_deref(),
                None | Some("active" | "timeSensitive" | "passive")
            ),
            "Bark level must be active, timeSensitive, or passive"
        );
        let endpoint = push_endpoint(server_url, &device_key)?;
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(REQUEST_TIMEOUT)
            .build()
            .context("build Bark HTTP client")?;

        // Use 128 bits of the origin hash to leave room for the mail ID within APNs' 64-byte limit.
        let origin_hash = Sha256::digest(origin.as_bytes());
        Ok(Self {
            client,
            endpoint,
            origin: origin.to_owned(),
            instance_id: hex::encode(&origin_hash[..16]),
            icon: format!("{origin}/icons/rookery-192.png"),
            device_key,
            group,
            sound,
            level,
        })
    }

    fn encode_push(&self, message: &NewMail) -> Result<String> {
        let subject = message.subject.trim();
        let sender = message.sender.trim();
        let recipient = bounded_text(message.recipient.trim(), RECIPIENT_LIMIT);
        let mut body = format!("To: {recipient}");
        if let Some(preview) = message.preview.as_deref().map(str::trim)
            && !preview.is_empty()
        {
            body.push('\n');
            body.push_str(&bounded_text(preview, PREVIEW_LIMIT));
        }

        let title = if subject.is_empty() {
            "No subject"
        } else {
            subject
        };
        let subtitle = if sender.is_empty() {
            "Unknown sender"
        } else {
            sender
        };
        let push = Push {
            device_key: &self.device_key,
            id: format!("rookery-{}-{}", self.instance_id, message.id),
            title: bounded_text(title, SUBJECT_LIMIT),
            subtitle: bounded_text(subtitle, SENDER_LIMIT),
            body,
            url: format!("{}/#/inbox/{}", self.origin, message.id),
            icon: &self.icon,
            group: &self.group,
            sound: self.sound.as_deref(),
            level: self.level.as_deref(),
        };
        let json = serde_json::to_string(&push).context("encode Bark push")?;
        // Bark's Go encoder also escapes HTML characters and Unicode line separators.
        // The APNs payload omits the device key, adds the aps envelope, and repeats group.
        let go_escaped_length = json.len() + json.chars().map(go_json_extra).sum::<usize>();
        let group_length = self.group.chars().map(json_string_width).sum::<usize>();
        ensure!(
            go_escaped_length + group_length + APNS_ENVELOPE_ALLOWANCE <= APNS_PAYLOAD_LIMIT,
            "Bark push exceeds the APNs payload budget"
        );
        Ok(json)
    }

    async fn push(&self, message: &NewMail) -> Result<(), SendFailure> {
        let payload = self.encode_push(message).map_err(SendFailure::permanent)?;
        let response = self
            .client
            .post(self.endpoint.clone())
            .header(CONTENT_TYPE, "application/json")
            .body(payload)
            .send()
            .await
            .map_err(transport_failure)?;

        let status = response.status();
        let retry_after = response
            .headers()
            .get(RETRY_AFTER)
            .and_then(|value| value.to_str().ok())
            .and_then(|value| parse_retry_after(value, SystemTime::now()));
        let body = read_response(response).await.map_err(|cause| {
            if status.is_success() {
                SendFailure::temporary(cause, retry_after)
            } else {
                classify_failure(
                    cause.context(format!("Bark HTTP {status}")),
                    status.as_u16(),
                    retry_after,
                )
            }
        })?;
        check_push_response(status, &body, &self.device_key, retry_after)
    }
}

impl NotificationBackend for Bark {
    fn send<'a>(&'a self, message: &'a NewMail) -> SendFuture<'a> {
        Box::pin(self.push(message))
    }
}

fn push_endpoint(server_url: &str, device_key: &str) -> Result<Url> {
    let mut endpoint = Url::parse(server_url).context("invalid Bark server URL")?;
    ensure!(
        matches!(endpoint.scheme(), "http" | "https") && endpoint.has_host(),
        "Bark server URL must use HTTP or HTTPS and include a host"
    );
    ensure!(
        endpoint.username().is_empty()
            && endpoint.password().is_none()
            && endpoint.query().is_none()
            && endpoint.fragment().is_none(),
        "Bark server URL cannot contain user information, a query, or a fragment"
    );
    ensure!(
        !endpoint
            .path_segments()
            .into_iter()
            .flatten()
            .any(|segment| {
                segment == device_key
                    || percent_encoding::percent_decode_str(segment).eq(device_key.bytes())
            }),
        "Bark server URL cannot contain the device key"
    );
    endpoint
        .path_segments_mut()
        .map_err(|()| anyhow!("Bark server URL must have a hierarchical path"))?
        .pop_if_empty()
        .push("push");
    Ok(endpoint)
}

fn bounded_text(text: &str, budget: usize) -> String {
    let mut result = String::new();
    let mut width = 0;
    let mut ellipsis_at = 0;
    for character in text.chars() {
        let character = if character.is_control() {
            ' '
        } else {
            character
        };
        width += json_string_width(character);
        if width > budget {
            result.truncate(ellipsis_at);
            result.push('…');
            break;
        }
        result.push(character);
        if width + '…'.len_utf8() <= budget {
            ellipsis_at = result.len();
        }
    }
    result
}

fn json_string_width(character: char) -> usize {
    match character {
        '"' | '\\' | '\x08' | '\t' | '\n' | '\x0c' | '\r' => 2,
        '\x00'..='\x1f' => 6,
        _ => character.len_utf8() + go_json_extra(character),
    }
}

fn go_json_extra(character: char) -> usize {
    match character {
        '<' | '>' | '&' => 5,
        '\u{2028}' | '\u{2029}' => 3,
        _ => 0,
    }
}

fn parse_retry_after(value: &str, now: SystemTime) -> Option<Duration> {
    let value = value.trim();
    if value.bytes().all(|byte| byte.is_ascii_digit()) {
        return value.parse().ok().map(Duration::from_secs);
    }
    let time = httpdate::parse_http_date(value).ok()?;
    Some(time.duration_since(now).unwrap_or_default())
}

async fn read_response(mut response: Response) -> Result<Vec<u8>> {
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(reqwest::Error::without_url)
        .context("read Bark response")?
    {
        ensure!(
            chunk.len() <= RESPONSE_LIMIT - body.len(),
            "Bark response is too large"
        );
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn check_push_response(
    status: reqwest::StatusCode,
    body: &[u8],
    device_key: &str,
    retry_after: Option<Duration>,
) -> Result<(), SendFailure> {
    // Read the response as JSON before inspecting its fields. A type mismatch can otherwise
    // include a server-supplied string (and potentially the device key) in a serde error.
    let response: serde_json::Value = serde_json::from_slice(body).map_err(|error| {
        classify_failure(
            anyhow::Error::new(error)
                .context(format!("invalid JSON in Bark HTTP {status} response")),
            status.as_u16(),
            retry_after,
        )
    })?;
    let code = response["code"]
        .as_u64()
        .and_then(|value| u16::try_from(value).ok());
    if status.is_success() && code == Some(200) {
        return Ok(());
    }
    let reason = response["message"]
        .as_str()
        .unwrap_or("no error message")
        .replace(device_key, "[REDACTED]");
    let failure_code = if status.is_success() {
        code.unwrap_or(0)
    } else {
        status.as_u16()
    };
    Err(classify_failure(
        anyhow!("Bark HTTP {status}, provider code {code:?}: {reason}"),
        failure_code,
        retry_after,
    ))
}

fn classify_failure(error: anyhow::Error, code: u16, retry_after: Option<Duration>) -> SendFailure {
    match code {
        408 | 429 | 500..=599 => SendFailure::temporary(error, retry_after),
        _ => SendFailure::permanent(error),
    }
}

fn transport_failure(error: reqwest::Error) -> SendFailure {
    let permanent = error.is_builder();
    let error = anyhow::Error::new(error.without_url()).context("send Bark push");
    if permanent {
        SendFailure::permanent(error)
    } else {
        SendFailure::temporary(error, None)
    }
}
