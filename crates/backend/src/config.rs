use std::{fmt, net::SocketAddr, path::PathBuf, time::Duration};

use dass_protocol::ControlLimits;

use crate::auth::{InviteStore, MAX_USERS_FILE_BYTES};

/// Bounded, short-lived login handshakes; anonymous service access is never allowed.
pub const DEFAULT_MAX_LOGIN_HANDSHAKES: usize = 16;

/// Bounded service resources. Every queue, socket and worker pool has an
/// explicit limit so one account or one source cannot monopolize the service.
#[derive(Clone, Copy, Debug)]
pub struct ResourceLimits {
    /// Authenticated signaling sessions.
    pub max_sessions: usize,
    /// Signaling sessions that have not authenticated yet.
    pub max_login_handshakes: usize,
    /// Accepted TCP connections, including the ones still handshaking.
    pub max_tcp_connections: usize,
    /// Concurrent password verifications.
    pub max_password_verifications: usize,
}

impl Default for ResourceLimits {
    fn default() -> Self {
        Self {
            max_sessions: 128,
            max_login_handshakes: DEFAULT_MAX_LOGIN_HANDSHAKES,
            max_tcp_connections: 128,
            max_password_verifications: 2,
        }
    }
}

#[derive(Clone)]
pub struct Config {
    pub listen_addr: SocketAddr,
    /// Container-internal dass-web address for the UI relay fallback
    /// (`DASS_WEB_UPSTREAM_ADDR`). `None` keeps the discovery-only 404
    /// fallback; the shipped compose deployment sets it to loopback.
    pub web_ui_upstream: Option<SocketAddr>,
    pub limits: ControlLimits,
    pub resources: ResourceLimits,
    pub request_timeout: Duration,
    pub tls: Option<TlsFiles>,
    pub invite_file: Option<PathBuf>,
    pub users_json: Option<String>,
}

impl fmt::Debug for Config {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("Config")
            .field("listen_addr", &self.listen_addr)
            .field("web_ui_upstream", &self.web_ui_upstream)
            .field("limits", &self.limits)
            .field("resources", &self.resources)
            .field("request_timeout", &self.request_timeout)
            .field("tls", &self.tls)
            .field("invite_file", &self.invite_file)
            .field(
                "users_json",
                &self.users_json.as_ref().map(|_| "[REDACTED]"),
            )
            .finish()
    }
}

#[derive(Clone, Debug)]
pub struct TlsFiles {
    pub certificate: PathBuf,
    pub private_key: PathBuf,
}

impl Config {
    pub fn from_env() -> Result<Self, &'static str> {
        if std::env::var_os("DASS_USERS").is_some() && std::env::var("DASS_USERS").is_err() {
            return Err("DASS_USERS must be UTF-8 JSON");
        }
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    pub fn from_lookup(lookup: impl Fn(&str) -> Option<String>) -> Result<Self, &'static str> {
        // TLS is always required. There is no plaintext development mode and
        // no operator-selectable transport mode: production media admission
        // is the single observed-peer policy in `crate::transport`.
        let tls = match (lookup("DASS_TLS_CERT_FILE"), lookup("DASS_TLS_KEY_FILE")) {
            (Some(certificate), Some(private_key))
                if !certificate.is_empty() && !private_key.is_empty() =>
            {
                Some(TlsFiles {
                    certificate: certificate.into(),
                    private_key: private_key.into(),
                })
            }
            _ => {
                return Err("provide both TLS certificate and key files");
            }
        };

        let listen_addr: SocketAddr = lookup("DASS_LISTEN_ADDR")
            .unwrap_or_else(|| "127.0.0.1:8080".into())
            .parse()
            .map_err(|_| "DASS_LISTEN_ADDR must be an IP address and port")?;
        let web_ui_upstream = lookup("DASS_WEB_UPSTREAM_ADDR")
            .map(|value| value.trim().parse::<SocketAddr>())
            .transpose()
            .map_err(|_| "DASS_WEB_UPSTREAM_ADDR must be an IP address and port")?;
        let invite_file = lookup("DASS_INVITE_FILE").map(PathBuf::from);
        if invite_file
            .as_ref()
            .is_some_and(|path| path.as_os_str().is_empty())
        {
            return Err("empty invite file path");
        }
        let users_json = lookup("DASS_USERS");
        if users_json
            .as_ref()
            .is_some_and(|users| users.is_empty() || users.len() > MAX_USERS_FILE_BYTES)
        {
            return Err("DASS_USERS is empty or exceeds its size limit");
        }
        if let Some(users) = users_json.as_ref() {
            InviteStore::from_users_bytes(users.as_bytes())
                .map_err(|_| "invalid DASS_USERS configuration")?;
        }
        if invite_file.is_some() && users_json.is_some() {
            return Err("configure only one of DASS_INVITE_FILE or DASS_USERS");
        }
        if invite_file.is_none() && users_json.is_none() {
            return Err("TLS mode requires DASS_INVITE_FILE or DASS_USERS");
        }

        Ok(Self {
            listen_addr,
            web_ui_upstream,
            // Resource limits are compiled-in constants, not operator
            // settings: see `ResourceLimits::default` and the fixed control
            // limits below.
            limits: ControlLimits {
                max_concurrent_requests: 128,
                max_control_message_bytes: 16_384,
            },
            resources: ResourceLimits::default(),
            request_timeout: Duration::from_secs(5),
            tls,
            invite_file,
            users_json,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config_with(entries: &[(&str, &str)]) -> Result<Config, &'static str> {
        Config::from_lookup(|name| {
            entries
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).into())
        })
    }

    const TLS_AND_USERS: &[(&str, &str)] = &[
        ("DASS_TLS_CERT_FILE", "/run/secrets/cert.pem"),
        ("DASS_TLS_KEY_FILE", "/run/secrets/key.pem"),
        ("DASS_USERS", r#"{"version":2,"users":[]}"#),
    ];

    fn with_tls_and_users<'a>(entries: &'a [(&'a str, &'a str)]) -> Vec<(&'a str, &'a str)> {
        let mut all: Vec<(&str, &str)> = entries.to_vec();
        all.extend_from_slice(TLS_AND_USERS);
        all
    }

    #[test]
    fn tls_is_always_required() {
        assert!(config_with(&[]).is_err());
        // The old plaintext development flag no longer disables TLS.
        assert!(config_with(&[("DASS_INSECURE_LOCAL_DEV", "true")]).is_err());
        assert!(config_with(&TLS_AND_USERS[..1]).is_err());
        assert!(config_with(&TLS_AND_USERS[..2]).is_err());
        assert!(config_with(&with_tls_and_users(&[("DASS_TLS_CERT_FILE", "")])).is_err());
        let config =
            config_with(&with_tls_and_users(&[("DASS_INSECURE_LOCAL_DEV", "true")])).unwrap();
        assert!(config.tls.is_some());
    }

    #[test]
    fn defaults_are_bounded_and_loopback_only() {
        let config = config_with(&with_tls_and_users(&[])).unwrap();
        assert!(config.listen_addr.ip().is_loopback());
        assert_eq!(config.limits.max_concurrent_requests, 128);
        assert_eq!(config.limits.max_control_message_bytes, 16_384);
        assert_eq!(config.resources.max_sessions, 128);
        assert_eq!(config.resources.max_login_handshakes, 16);
        assert_eq!(config.resources.max_tcp_connections, 128);
        assert_eq!(config.resources.max_password_verifications, 2);
        assert_eq!(config.web_ui_upstream, None);
    }

    #[test]
    fn web_ui_upstream_parses_or_fails_closed() {
        let config = config_with(&with_tls_and_users(&[(
            "DASS_WEB_UPSTREAM_ADDR",
            "127.0.0.1:3000",
        )]))
        .unwrap();
        assert_eq!(
            config.web_ui_upstream,
            Some("127.0.0.1:3000".parse().unwrap())
        );
        let error = config_with(&with_tls_and_users(&[(
            "DASS_WEB_UPSTREAM_ADDR",
            "secret.invalid",
        )]))
        .unwrap_err();
        assert!(!error.contains("secret.invalid"));
    }

    #[test]
    fn rejects_invalid_addresses_without_echoing_input() {
        let error = config_with(&with_tls_and_users(&[(
            "DASS_LISTEN_ADDR",
            "secret.invalid",
        )]))
        .unwrap_err();
        assert!(!error.contains("secret.invalid"));
    }

    #[test]
    fn accepts_container_bind_and_ignores_limit_overrides() {
        // Limit-shaped environment variables are ignored entirely; the
        // compiled-in constants always apply.
        let config = config_with(&with_tls_and_users(&[
            ("DASS_LISTEN_ADDR", "0.0.0.0:8080"),
            ("DASS_MAX_CONCURRENT_REQUESTS", "32"),
            ("DASS_MAX_CONTROL_MESSAGE_BYTES", "8192"),
            ("DASS_MAX_SESSIONS", "0"),
            ("DASS_MAX_UNAUTHENTICATED_SESSIONS", "256"),
            ("DASS_TRANSPORT_MODE", "peer"),
        ]))
        .unwrap();
        assert!(config.listen_addr.ip().is_unspecified());
        assert_eq!(config.limits.max_concurrent_requests, 128);
        assert_eq!(config.limits.max_control_message_bytes, 16_384);
        assert_eq!(config.resources.max_sessions, 128);
    }

    #[test]
    fn tls_configuration_accepts_invite_or_users_but_not_both() {
        assert!(
            config_with(&[
                ("DASS_TLS_CERT_FILE", "/run/secrets/cert.pem"),
                ("DASS_TLS_KEY_FILE", "/run/secrets/key.pem"),
                ("DASS_INVITE_FILE", "/run/secrets/invites.json"),
            ])
            .unwrap()
            .tls
            .is_some()
        );
        assert!(config_with(TLS_AND_USERS).unwrap().users_json.is_some());
        // TLS without any account source is refused.
        assert!(
            config_with(&[
                ("DASS_TLS_CERT_FILE", "/run/secrets/cert.pem"),
                ("DASS_TLS_KEY_FILE", "/run/secrets/key.pem"),
            ])
            .is_err()
        );
    }

    #[test]
    fn user_env_is_validated_bounded_and_exclusive_with_invite_file() {
        let valid_users = r#"{"version":2,"users":[]}"#;
        assert!(
            config_with(&with_tls_and_users(&[("DASS_USERS", valid_users)]))
                .unwrap()
                .users_json
                .is_some()
        );
        for users in ["", "not-json", r#"{"version":1,"users":[]}"#] {
            assert!(
                config_with(&with_tls_and_users(&[("DASS_USERS", users)])).is_err(),
                "accepted users {users:?}"
            );
        }
        assert!(
            config_with(&with_tls_and_users(&[
                ("DASS_USERS", valid_users),
                ("DASS_INVITE_FILE", "/run/secrets/invites.json"),
            ]))
            .is_err()
        );
        assert!(
            config_with(&with_tls_and_users(&[(
                "DASS_USERS",
                &"x".repeat(MAX_USERS_FILE_BYTES + 1),
            )]))
            .is_err()
        );

        let secret_bearing_config =
            config_with(&with_tls_and_users(&[("DASS_USERS", valid_users)])).unwrap();
        assert!(!format!("{secret_bearing_config:?}").contains(valid_users));
    }
}
