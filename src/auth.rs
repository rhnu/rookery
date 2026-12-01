use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use anyhow::{Result, anyhow};
use axum::http::{HeaderMap, header};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

const SESSION_TTL: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_SESSIONS: usize = 32;
const COOKIE: &str = "rookery_session";

#[derive(Clone)]
pub struct Auth(Arc<Credentials>);

struct Credentials {
    password: [u8; 32],
    token: [u8; 32],
    secure_cookie: bool,
    sessions: Mutex<HashMap<String, Instant>>,
}

impl Auth {
    pub fn new(password: &str, token: &str, secure_cookie: bool) -> Self {
        Self(Arc::new(Credentials {
            password: Sha256::digest(password.as_bytes()).into(),
            token: Sha256::digest(token.as_bytes()).into(),
            secure_cookie,
            sessions: Mutex::default(),
        }))
    }

    pub fn accepts_delivery(&self, headers: &HeaderMap) -> bool {
        headers
            .get(header::AUTHORIZATION)
            .and_then(|h| h.to_str().ok())
            .and_then(|v| v.strip_prefix("Bearer "))
            .is_some_and(|token| matches_secret(token, &self.0.token))
    }

    pub fn signed_in(&self, headers: &HeaderMap) -> bool {
        let Some(token) = session_token(headers) else {
            return false;
        };
        let mut sessions = self.0.sessions.lock().expect("session lock poisoned");
        match sessions.get(token) {
            Some(expires) if *expires > Instant::now() => true,
            Some(_) => {
                sessions.remove(token);
                false
            }
            None => false,
        }
    }

    /// Keep independent browser sessions. Restarting the service revokes them all.
    pub fn login(&self, password: &str) -> Result<Option<String>> {
        if !matches_secret(password, &self.0.password) {
            return Ok(None);
        }
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes)
            .map_err(|err| anyhow!(err).context("generate browser session"))?;
        let token = hex::encode(bytes);
        let now = Instant::now();
        let mut sessions = self.0.sessions.lock().expect("session lock poisoned");
        sessions.retain(|_, expires| *expires > now);
        if sessions.len() >= MAX_SESSIONS
            && let Some(oldest) = sessions
                .iter()
                .min_by_key(|(_, expiry)| **expiry)
                .map(|(k, _)| k.clone())
        {
            sessions.remove(&oldest);
        }
        sessions.insert(token.clone(), now + SESSION_TTL);
        Ok(Some(self.cookie(&token, SESSION_TTL.as_secs())))
    }

    pub fn logout(&self, headers: &HeaderMap) -> String {
        if let Some(token) = session_token(headers) {
            self.0
                .sessions
                .lock()
                .expect("session lock poisoned")
                .remove(token);
        }
        self.cookie("", 0)
    }

    fn cookie(&self, value: &str, max_age: u64) -> String {
        let secure = if self.0.secure_cookie { "; Secure" } else { "" };
        format!("{COOKIE}={value}; Path=/; Max-Age={max_age}; HttpOnly; SameSite=Strict{secure}")
    }
}

fn matches_secret(value: &str, expected: &[u8; 32]) -> bool {
    let observed: [u8; 32] = Sha256::digest(value.as_bytes()).into();
    bool::from(observed.ct_eq(expected))
}

fn session_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|line| line.split(';'))
        .filter_map(|pair| pair.trim().split_once('='))
        .find_map(|(name, value)| (name == COOKIE).then_some(value))
}
