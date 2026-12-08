use crate::auth::random_identifier;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::watch;

pub(crate) const COOKIE: &str = "__Secure-dass-session";
pub(crate) const COOKIE_AGE_SECONDS: u64 = 7 * 24 * 60 * 60;
const ACCESS_LIFETIME: Duration = Duration::from_secs(15 * 60);
const MAX_SESSIONS: usize = 512;

#[derive(Clone)]
pub(crate) struct WebGrant {
    pub username: String,
    pub password_hash: String,
    pub revoked: watch::Receiver<()>,
    pub expires: Instant,
}

struct Session {
    username: String,
    password_hash: String,
    expires: Instant,
    access: String,
    access_expires: Instant,
    revoked: watch::Sender<()>,
}

#[derive(Clone, Default)]
pub(crate) struct WebSessions(Arc<Mutex<HashMap<String, Session>>>);

impl WebSessions {
    pub fn create(
        &self,
        username: String,
        password_hash: String,
    ) -> Result<(String, String), &'static str> {
        let mut sessions = self.0.lock().map_err(|_| "web sessions unavailable")?;
        let now = Instant::now();
        sessions.retain(|_, session| session.expires > now);
        if sessions.len() >= MAX_SESSIONS {
            return Err("web session limit reached");
        }
        let cookie = random_identifier()?;
        let access = random_identifier()?;
        sessions.insert(
            cookie.clone(),
            Session {
                username,
                password_hash,
                expires: now + Duration::from_secs(COOKIE_AGE_SECONDS),
                access: access.clone(),
                access_expires: now + ACCESS_LIFETIME,
                revoked: watch::channel(()).0,
            },
        );
        Ok((cookie, access))
    }

    pub fn resume(&self, cookie: &str) -> Option<(WebGrant, String)> {
        let mut sessions = self.0.lock().ok()?;
        let now = Instant::now();
        sessions.retain(|_, session| session.expires > now);
        let session = sessions.get_mut(cookie)?;
        if session.access_expires <= now + Duration::from_secs(15) {
            session.access = random_identifier().ok()?;
            session.access_expires = now + ACCESS_LIFETIME;
        }
        Some((session.grant(), session.access.clone()))
    }

    pub fn authorize(&self, access: &str) -> Option<WebGrant> {
        if access.len() != 64 {
            return None;
        }
        let sessions = self.0.lock().ok()?;
        let now = Instant::now();
        sessions
            .values()
            .find(|session| {
                session.expires > now && session.access_expires > now && session.access == access
            })
            .map(Session::grant)
    }

    pub fn revoke(&self, cookie: &str) {
        if let Ok(mut sessions) = self.0.lock() {
            sessions.remove(cookie);
        }
    }
}

impl Session {
    fn grant(&self) -> WebGrant {
        WebGrant {
            username: self.username.clone(),
            password_hash: self.password_hash.clone(),
            revoked: self.revoked.subscribe(),
            expires: self.expires,
        }
    }
}
