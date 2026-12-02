//! The daemon's account: one username and password, hashed on disk, and sessions held in memory.
//!
//! There is no user table and no email: this is one person's tool on one person's box. The first account is created
//! from the browser on first run (or by `darksoulseekd passwd` before the port is published); after that the login
//! page only signs in. Sessions die with the process, so a restart logs every browser out.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use anyhow::Context as _;
use argon2::Argon2;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use rand_core::OsRng;
use serde::{Deserialize, Serialize};

/// The file the account lives in, inside the data directory.
const FILE: &str = "password";

/// The name a legacy hash-only file (and `passwd` without a name) uses.
pub(crate) const DEFAULT_USERNAME: &str = "admin";

/// How long a browser stays logged in. Restarting the daemon ends every session regardless.
const SESSION_TTL: Duration = Duration::from_hours(12);

/// How many failed attempts in the window before the daemon refuses to try, and for how long.
const FAILURE_LIMIT: usize = 5;
const FAILURE_WINDOW: Duration = Duration::from_mins(5);

/// What is stored: the name and the argon2 hash. The file is 0600.
#[derive(Debug, Serialize, Deserialize)]
struct Stored {
    username: String,
    hash: String,
    /// Written only by the `--bootstrap-admin` first start. The UI forces a credential change while it is true.
    #[serde(default)]
    default: bool,
}

/// What a login attempt did.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Login {
    /// The session token to put in the cookie.
    Accepted(String),
    WrongPassword,
    /// Too many wrong passwords too recently: the caller answers 429 and tries later.
    Throttled,
}

/// What the login page needs to know before it draws a form.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    pub configured: bool,
    pub username: Option<String>,
    /// True while the account is still the deployed `admin`/`admin` bootstrap, so the UI can refuse the app.
    pub default_account: bool,
}

#[derive(Debug)]
pub(crate) struct Auth {
    path: PathBuf,
    sessions: Mutex<HashMap<String, Instant>>,
    failures: Mutex<Vec<Instant>>,
}

impl Auth {
    pub(crate) fn new(data_dir: &Path) -> Self {
        Self {
            path: data_dir.join(FILE),
            sessions: Mutex::new(HashMap::new()),
            failures: Mutex::new(Vec::new()),
        }
    }

    /// Whether an account exists at all. The daemon refuses to serve without one.
    pub(crate) fn is_configured(&self) -> bool {
        self.read().ok().flatten().is_some()
    }

    pub(crate) fn status(&self) -> Status {
        let account = self.read().ok().flatten();
        let default_account = account.as_ref().is_some_and(|account| account.default);
        Status {
            configured: account.is_some(),
            username: account.map(|account| account.username),
            default_account,
        }
    }

    /// The deployed first start: `admin`/`admin`, flagged so the UI can force a real account before the app loads.
    /// Returns whether it created anything; an existing account is never touched.
    pub(crate) fn bootstrap_admin(&self) -> anyhow::Result<bool> {
        if self.read()?.is_some() {
            return Ok(false);
        }
        self.write_account(DEFAULT_USERNAME, "admin", true)?;
        Ok(true)
    }

    /// Whether this password matches the stored account. Used by the authenticated change-credentials route.
    pub(crate) fn verify_current(&self, password: &str) -> anyhow::Result<bool> {
        let Some(account) = self.read()? else {
            return Ok(false);
        };
        let parsed = PasswordHash::new(&account.hash)
            .map_err(|error| anyhow::anyhow!("the stored password hash is unreadable: {error}"))?;
        Ok(Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok())
    }

    /// Creates or replaces the account. Every session ends: a new password signs everyone out. The account is no
    /// longer the bootstrap one, so the UI stops forcing a change.
    pub(crate) fn set_account(&self, username: &str, password: &str) -> anyhow::Result<()> {
        self.write_account(username, password, false)
    }

    fn write_account(&self, username: &str, password: &str, default: bool) -> anyhow::Result<()> {
        let username = username.trim();
        anyhow::ensure!(!username.is_empty(), "the username cannot be empty");
        anyhow::ensure!(!password.trim().is_empty(), "the password cannot be empty");
        let salt = SaltString::generate(&mut OsRng);
        let hash = Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .map_err(|error| anyhow::anyhow!("hashing the password: {error}"))?
            .to_string();
        let stored = serde_json::to_vec_pretty(&Stored {
            username: username.to_owned(),
            hash,
            default,
        })?;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        let mut file = options
            .open(&self.path)
            .with_context(|| format!("writing {}", self.path.display()))?;
        file.write_all(&stored)
            .context("writing the account file")?;
        self.sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        self.failures
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        Ok(())
    }

    pub(crate) fn login(&self, username: &str, password: &str) -> anyhow::Result<Login> {
        if self.throttled() {
            return Ok(Login::Throttled);
        }
        if !self.verify(username, password)? {
            self.record_failure();
            return Ok(Login::WrongPassword);
        }
        Ok(Login::Accepted(self.mint()?))
    }

    /// Whether this token names a live session.
    #[expect(
        clippy::disallowed_methods,
        reason = "session expiry is wall-clock time, and the daemon has no clock port"
    )]
    pub(crate) fn valid(&self, token: &str) -> bool {
        let now = Instant::now();
        let mut sessions = self
            .sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        sessions.retain(|_, expiry| *expiry > now);
        sessions.contains_key(token)
    }

    pub(crate) fn logout(&self, token: &str) {
        self.sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(token);
    }

    /// The stored account, or an error when the file is unreadable. A file that holds a bare hash (written before the
    /// account had a name) is read as `admin`'s.
    fn read(&self) -> anyhow::Result<Option<Stored>> {
        let text = match std::fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(error) => {
                return Err(error).with_context(|| format!("reading {}", self.path.display()));
            }
        };
        let text = text.trim();
        if text.is_empty() {
            return Ok(None);
        }
        if text.starts_with('{') {
            return Ok(Some(
                serde_json::from_str(text)
                    .with_context(|| format!("parsing {}", self.path.display()))?,
            ));
        }
        Ok(Some(Stored {
            username: DEFAULT_USERNAME.to_owned(),
            hash: text.to_owned(),
            default: false,
        }))
    }

    fn verify(&self, username: &str, password: &str) -> anyhow::Result<bool> {
        let Some(account) = self.read()? else {
            return Ok(false);
        };
        if account.username != username.trim() {
            return Ok(false);
        }
        let parsed = PasswordHash::new(&account.hash)
            .map_err(|error| anyhow::anyhow!("the stored password hash is unreadable: {error}"))?;
        Ok(Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok())
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "attempt throttling is wall-clock time, and the daemon has no clock port"
    )]
    fn throttled(&self) -> bool {
        let now = Instant::now();
        let mut failures = self
            .failures
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        failures.retain(|at| now.duration_since(*at) < FAILURE_WINDOW);
        failures.len() >= FAILURE_LIMIT
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "attempt throttling is wall-clock time, and the daemon has no clock port"
    )]
    fn record_failure(&self) {
        self.failures
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .push(Instant::now());
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "session expiry is wall-clock time, and the daemon has no clock port"
    )]
    fn mint(&self) -> anyhow::Result<String> {
        let mut bytes = [0_u8; 32];
        getrandom::fill(&mut bytes)
            .map_err(|error| anyhow::anyhow!("the OS failed to supply randomness: {error}"))?;
        let mut token = String::with_capacity(64);
        for byte in bytes {
            let _ = write!(token, "{byte:02x}");
        }
        self.sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .insert(token.clone(), Instant::now() + SESSION_TTL);
        Ok(token)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn auth() -> (tempfile::TempDir, Auth) {
        let dir = tempfile::tempdir().unwrap();
        let auth = Auth::new(dir.path());
        (dir, auth)
    }

    fn accepted(login: Login) -> String {
        let Login::Accepted(token) = login else {
            panic!("expected a session, got {login:?}");
        };
        token
    }

    #[test]
    fn an_account_is_hashed_and_signs_in() {
        let (_dir, auth) = auth();
        assert!(!auth.is_configured());
        auth.set_account("admin", "correct horse").unwrap();
        assert!(auth.is_configured());
        assert_eq!(auth.status().username.as_deref(), Some("admin"));

        accepted(auth.login("admin", "correct horse").unwrap());
        assert_eq!(auth.login("admin", "wrong").unwrap(), Login::WrongPassword);
        assert_eq!(
            auth.login("someone", "correct horse").unwrap(),
            Login::WrongPassword,
            "the name is part of the credential"
        );
    }

    #[test]
    fn a_session_lives_until_it_is_dropped() {
        let (_dir, auth) = auth();
        auth.set_account("admin", "pw").unwrap();
        let token = accepted(auth.login("admin", "pw").unwrap());
        assert!(auth.valid(&token));
        auth.logout(&token);
        assert!(!auth.valid(&token));
    }

    #[test]
    fn a_new_password_ends_every_session() {
        let (_dir, auth) = auth();
        auth.set_account("admin", "pw").unwrap();
        let token = accepted(auth.login("admin", "pw").unwrap());
        auth.set_account("admin", "new").unwrap();
        assert!(!auth.valid(&token));
    }

    #[test]
    fn too_many_wrong_passwords_are_refused() {
        let (_dir, auth) = auth();
        auth.set_account("admin", "pw").unwrap();
        for _ in 0..FAILURE_LIMIT {
            assert_eq!(auth.login("admin", "wrong").unwrap(), Login::WrongPassword);
        }
        assert_eq!(auth.login("admin", "pw").unwrap(), Login::Throttled);
    }

    #[test]
    fn empty_names_and_passwords_are_refused() {
        let (_dir, auth) = auth();
        assert!(auth.set_account("  ", "pw").is_err());
        assert!(auth.set_account("admin", "   ").is_err());
    }

    #[test]
    fn a_bootstrap_account_is_admin_and_flagged_for_the_forced_change() {
        let (_dir, auth) = auth();
        assert!(auth.bootstrap_admin().unwrap());
        let status = auth.status();
        assert!(status.configured);
        assert!(status.default_account);
        assert_eq!(status.username.as_deref(), Some("admin"));
        accepted(auth.login("admin", "admin").unwrap());
        assert!(
            !auth.bootstrap_admin().unwrap(),
            "an existing account is never overwritten"
        );
    }

    #[test]
    fn setting_an_account_clears_the_default_flag_and_the_throttle() {
        let (_dir, auth) = auth();
        auth.bootstrap_admin().unwrap();
        for _ in 0..FAILURE_LIMIT {
            assert_eq!(auth.login("admin", "wrong").unwrap(), Login::WrongPassword);
        }
        auth.set_account("maxence", "new password").unwrap();
        let status = auth.status();
        assert!(!status.default_account);
        assert_eq!(status.username.as_deref(), Some("maxence"));
        assert!(auth.verify_current("new password").unwrap());
        assert!(!auth.verify_current("admin").unwrap());
        accepted(auth.login("maxence", "new password").unwrap());
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "the test writes the hash-only file a pre-account daemon left"
    )]
    #[test]
    fn a_legacy_hash_only_file_signs_in_as_admin() {
        let dir = tempfile::tempdir().unwrap();
        let salt = SaltString::generate(&mut OsRng);
        let hash = Argon2::default()
            .hash_password(b"old", &salt)
            .unwrap()
            .to_string();
        std::fs::write(dir.path().join(FILE), hash).unwrap();
        let auth = Auth::new(dir.path());

        assert!(auth.is_configured());
        assert_eq!(auth.status().username.as_deref(), Some("admin"));
        accepted(auth.login("admin", "old").unwrap());
    }
}
