use std::sync::Arc;

use anyhow::{Context, Result};
use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, FromRequest, Path, Query, Request, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use percent_encoding::{NON_ALPHANUMERIC, percent_decode_str, utf8_percent_encode};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio::sync::Notify;
use tracing::{debug, error, info};

#[cfg(test)]
mod tests;

use crate::{
    auth::Auth,
    mime::MAX_EMAIL_BYTES,
    origin::SiteOrigin,
    store::{ListQuery, MailSettings, MessageChange, Store, StoreError},
};

const PAGE_POLICY: &str = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'self' about:; manifest-src 'self'; worker-src 'self'; base-uri 'none'; object-src 'none'; form-action 'self'; frame-ancestors 'none'";
const BODY_POLICY: &str = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-popups allow-popups-to-escape-sandbox";

#[derive(Clone)]
pub struct App {
    pub auth: Auth,
    pub origin: SiteOrigin,
    pub store: Store,
    pub pending: Arc<Notify>,
    pub log_requests: bool,
}

impl App {
    /// Keep blocking SQLite work off the asynchronous HTTP executor.
    async fn database<T: Send + 'static>(
        &self,
        operation: impl FnOnce(Store) -> Result<T> + Send + 'static,
    ) -> ApiResult<T> {
        let store = self.store.clone();
        Ok(tokio::task::spawn_blocking(move || operation(store))
            .await
            .context("mailbox task did not finish")??)
    }
}

pub fn router(app: App) -> Router {
    let mailbox = Router::new()
        .route("/api/logout", post(logout))
        .route("/api/settings", get(settings).post(save_settings))
        .route("/api/folders", get(folders).post(create_folder))
        .route("/api/messages", get(list))
        .route("/api/messages/{id}", get(detail).post(update))
        .route("/api/messages/{id}/body", get(html_body))
        .route("/api/messages/{id}/attachments/{part}", get(attachment))
        .route_layer(middleware::from_fn_with_state(app.clone(), require_session));
    let inbound = Router::new()
        .route("/api/deliveries", post(deliver))
        .layer(DefaultBodyLimit::max(MAX_EMAIL_BYTES))
        .route_layer(middleware::from_fn_with_state(app.clone(), require_worker));
    Router::new()
        .route("/api/session", get(session))
        .route("/api/login", post(login))
        .merge(mailbox)
        .route_layer(middleware::from_fn_with_state(
            app.origin.clone(),
            require_browser_origin,
        ))
        .layer(DefaultBodyLimit::max(16 * 1024))
        .merge(inbound)
        .with_state(app)
        .merge(crate::web::routes())
        .layer(middleware::from_fn(response_headers))
}

async fn response_headers(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    // Some browsers suppress the Origin on same-origin POSTs under no-referrer.
    headers
        .entry(header::REFERRER_POLICY)
        .or_insert(HeaderValue::from_static("same-origin"));
    headers
        .entry(header::CONTENT_SECURITY_POLICY)
        .or_insert(HeaderValue::from_static(PAGE_POLICY));
    response
}

async fn require_session(
    State(app): State<App>,
    request: Request,
    next: Next,
) -> ApiResult<Response> {
    if !app.auth.signed_in(request.headers()) {
        return Err(ApiError::client(
            StatusCode::UNAUTHORIZED,
            "Sign in to open your inbox.",
        ));
    }
    Ok(next.run(request).await)
}

async fn require_browser_origin(
    State(origin): State<SiteOrigin>,
    request: Request,
    next: Next,
) -> ApiResult<Response> {
    if !request.method().is_safe() && !origin.matches(request.headers()) {
        return Err(ApiError::client(
            StatusCode::FORBIDDEN,
            "Invalid browser request origin.",
        ));
    }
    Ok(next.run(request).await)
}

async fn require_worker(
    State(app): State<App>,
    request: Request,
    next: Next,
) -> ApiResult<Response> {
    if !app.auth.accepts_delivery(request.headers()) {
        return Err(ApiError::client(
            StatusCode::UNAUTHORIZED,
            "Invalid delivery credential.",
        ));
    }
    Ok(next.run(request).await)
}

async fn session(State(app): State<App>, headers: HeaderMap) -> Json<Value> {
    Json(json!({ "authenticated": app.auth.signed_in(&headers) }))
}

#[derive(Deserialize)]
struct Login {
    password: String,
}

async fn login(State(app): State<App>, Input(input): Input<Login>) -> ApiResult<impl IntoResponse> {
    let cookie = app
        .auth
        .login(&input.password)?
        .ok_or_else(|| ApiError::client(StatusCode::UNAUTHORIZED, "Incorrect password."))?;
    info!("browser session opened");
    Ok((StatusCode::NO_CONTENT, [(header::SET_COOKIE, cookie)]))
}

async fn logout(
    State(app): State<App>,
    headers: HeaderMap,
    Input(_): Input<serde_json::Map<String, Value>>,
) -> impl IntoResponse {
    info!("browser session closed");
    (
        StatusCode::NO_CONTENT,
        [(header::SET_COOKIE, app.auth.logout(&headers))],
    )
}

async fn deliver(State(app): State<App>, headers: HeaderMap, body: Bytes) -> ApiResult<StatusCode> {
    if headers
        .get(header::CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .and_then(|v| v.split(';').next())
        .is_none_or(|v| !v.trim().eq_ignore_ascii_case("message/rfc822"))
    {
        return Err(ApiError::client(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "Expected message/rfc822.",
        ));
    }
    let sender = envelope_value(&headers, "x-envelope-from")?;
    let recipient = envelope_value(&headers, "x-envelope-to")?;
    if recipient.is_empty() {
        return Err(ApiError::client(
            StatusCode::BAD_REQUEST,
            "Missing envelope recipient.",
        ));
    }
    let size = body.len();
    if app.log_requests {
        debug!(%sender, %recipient, size, "received delivery request");
    }
    let id = app
        .database(move |store| store.ingest(&sender, &recipient, &body))
        .await?;
    app.pending.notify_one();
    info!(id, size, "saved incoming message");
    Ok(StatusCode::CREATED)
}

/// The Worker encodes UTF-8 addresses as ASCII header values before transmission.
fn envelope_value(headers: &HeaderMap, key: &'static str) -> ApiResult<String> {
    let invalid = || ApiError::client(StatusCode::BAD_REQUEST, format!("Invalid {key} header."));
    let field = headers
        .get(key)
        .and_then(|h| h.to_str().ok())
        .ok_or_else(invalid)?;
    let value = percent_decode_str(field)
        .decode_utf8()
        .map_err(|_| invalid())?;
    if value.chars().any(char::is_control) {
        return Err(invalid());
    }
    Ok(value.into_owned())
}

async fn folders(State(app): State<App>) -> ApiResult<impl IntoResponse> {
    Ok(Json(app.database(|store| store.folders()).await?))
}

async fn settings(State(app): State<App>) -> ApiResult<impl IntoResponse> {
    Ok(Json(app.database(|store| store.settings()).await?))
}

async fn save_settings(
    State(app): State<App>,
    Input(settings): Input<MailSettings>,
) -> ApiResult<impl IntoResponse> {
    let settings = app
        .database(move |store| store.save_settings(settings))
        .await?;
    info!(
        auto_load_remote_content = settings.auto_load_remote_content,
        "updated mailbox settings"
    );
    Ok(Json(settings))
}

#[derive(Deserialize)]
struct NewFolder {
    name: String,
}

async fn create_folder(
    State(app): State<App>,
    Input(input): Input<NewFolder>,
) -> ApiResult<impl IntoResponse> {
    if app.log_requests {
        debug!(name = %input.name, "create folder");
    }
    let folder = app
        .database(move |store| store.create_folder(&input.name))
        .await?;
    Ok((StatusCode::CREATED, Json(folder)))
}

async fn list(
    State(app): State<App>,
    Query(query): Query<ListQuery>,
) -> ApiResult<impl IntoResponse> {
    if app.log_requests {
        debug!(folder = ?query.folder, recipient = ?query.recipient, unread = ?query.unread, search = ?query.q, before = ?query.before, "list messages");
    }
    Ok(Json(app.database(move |store| store.list(&query)).await?))
}

async fn detail(State(app): State<App>, Path(id): Path<i64>) -> ApiResult<impl IntoResponse> {
    let message = app
        .database(move |store| store.detail(id))
        .await?
        .ok_or_else(ApiError::missing)?;
    Ok(Json(message))
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "lowercase")]
enum RemoteContent {
    #[default]
    Block,
    Auto,
    Once,
}

#[derive(Deserialize)]
struct BodyQuery {
    #[serde(default)]
    remote: RemoteContent,
}

impl RemoteContent {
    fn policy(&self, auto_load: bool, headers: &HeaderMap) -> String {
        // A direct navigation to a copied reader URL must not grant permission.
        let in_reader = headers
            .get("sec-fetch-dest")
            .is_some_and(|value| value == "iframe")
            && headers
                .get("sec-fetch-site")
                .is_some_and(|value| value == "same-origin");
        let remote = in_reader
            && match self {
                Self::Block => false,
                Self::Auto => auto_load,
                Self::Once => true,
            };
        let https = if remote { " https:" } else { "" };
        format!(
            "{BODY_POLICY}; img-src data:{https}; style-src 'unsafe-inline'{https}; font-src data:{https}"
        )
    }
}

/// The mailbox CSP would also apply to srcdoc. A separate response lets this
/// sandbox display the sender's CSS without granting that permission to the app.
async fn html_body(
    State(app): State<App>,
    Path(id): Path<i64>,
    Query(query): Query<BodyQuery>,
    headers: HeaderMap,
) -> ApiResult<impl IntoResponse> {
    let (document, auto_load) = app
        .database(move |store| store.html_body(id))
        .await?
        .ok_or_else(ApiError::missing)?;
    let policy = query.remote.policy(auto_load, &headers);
    debug!(message_id = id, %policy, "serving sandboxed HTML body");
    Ok((
        [
            (header::CONTENT_TYPE, "text/html; charset=utf-8".to_owned()),
            (header::CONTENT_SECURITY_POLICY, policy),
            (header::REFERRER_POLICY, "no-referrer".to_owned()),
            (
                header::HeaderName::from_static("x-dns-prefetch-control"),
                "off".to_owned(),
            ),
        ],
        document,
    ))
}

async fn update(
    State(app): State<App>,
    Path(id): Path<i64>,
    Input(change): Input<MessageChange>,
) -> ApiResult<StatusCode> {
    if app.log_requests {
        debug!(id, ?change, "update message");
    }
    if !app.database(move |store| store.update(id, &change)).await? {
        return Err(ApiError::missing());
    }
    Ok(StatusCode::NO_CONTENT)
}

async fn attachment(
    State(app): State<App>,
    Path((id, part)): Path<(i64, i64)>,
) -> ApiResult<impl IntoResponse> {
    let attachment = app
        .database(move |store| store.attachment(id, part))
        .await?
        .ok_or_else(ApiError::missing)?;
    let suggested = attachment
        .name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or_default();
    let filename = suggested.trim_matches([' ', '.']);
    let filename = if filename.is_empty() {
        "attachment"
    } else {
        filename
    };
    let disposition = format!(
        "attachment; filename*=UTF-8''{}",
        utf8_percent_encode(filename, NON_ALPHANUMERIC)
    );
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_owned()),
            (header::CONTENT_DISPOSITION, disposition),
        ],
        attachment.data,
    ))
}

/// Requiring a JSON content type on mutations also prevents cross-origin form submits.
struct Input<T>(T);

impl<S: Send + Sync, T: DeserializeOwned> FromRequest<S> for Input<T> {
    type Rejection = ApiError;

    async fn from_request(req: Request, state: &S) -> ApiResult<Self> {
        Json::<T>::from_request(req, state)
            .await
            .map(|Json(value)| Self(value))
            .map_err(|rejection| {
                ApiError::client(rejection.status(), "Expected a valid JSON request.")
            })
    }
}

type ApiResult<T> = std::result::Result<T, ApiError>;

enum ApiError {
    Client(StatusCode, String),
    Internal(anyhow::Error),
}

impl ApiError {
    fn client(status: StatusCode, message: impl Into<String>) -> Self {
        Self::Client(status, message.into())
    }
    fn missing() -> Self {
        Self::client(StatusCode::NOT_FOUND, "Message or attachment not found.")
    }
}

impl From<anyhow::Error> for ApiError {
    fn from(error: anyhow::Error) -> Self {
        match error.downcast_ref::<StoreError>() {
            Some(StoreError::InvalidInput(message)) => {
                Self::client(StatusCode::BAD_REQUEST, message)
            }
            Some(StoreError::Conflict(message)) => Self::client(StatusCode::CONFLICT, message),
            None => Self::Internal(error),
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, message) = match self {
            Self::Client(status, message) => (status, message),
            Self::Internal(cause) => {
                error!(?cause, "request could not be completed");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "The server could not complete the request.".into(),
                )
            }
        };
        (status, Json(json!({ "error": message }))).into_response()
    }
}
