//! The daemon's login: one password, hashed on disk, and sessions held in memory.
//!
//! There is no user table and no email: this is one person's tool on one person's box, and the password is the whole
//! account. Sessions die with the process, so a restart logs every browser out.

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

/// The file the hash lives in, inside the data directory.
const FILE: &str = "password";

/// How long a browser stays logged in. Restarting the daemon ends every session regardless.
const SESSION_TTL: Duration = Duration::from_hours(12);

/// How many failed attempts in the window before the daemon refuses to try, and for how long.
const FAILURE_LIMIT: usize = 5;
const FAILURE_WINDOW: Duration = Duration::from_mins(5);

/// What a login attempt did.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Login {
    /// The session token to put in the cookie.
    Accepted(String),
    WrongPassword,
    /// Too many wrong passwords too recently: the caller answers 429 and tries later.
    Throttled,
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

    /// Whether a password has been set at all. The daemon refuses to serve without one.
    pub(crate) fn has_password(&self) -> bool {
        self.path.is_file()
    }

    /// Hashes and stores a new password. The old one, and every session, stops working.
    pub(crate) fn set_password(&self, password: &str) -> anyhow::Result<()> {
        anyhow::ensure!(!password.trim().is_empty(), "the password cannot be empty");
        let salt = SaltString::generate(&mut OsRng);
        let hash = Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .map_err(|error| anyhow::anyhow!("hashing the password: {error}"))?;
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
        file.write_all(hash.to_string().as_bytes())
            .context("writing the password file")?;
        self.sessions
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clear();
        Ok(())
    }

    pub(crate) fn login(&self, password: &str) -> anyhow::Result<Login> {
        if self.throttled() {
            return Ok(Login::Throttled);
        }
        if !self.verify(password)? {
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

    fn verify(&self, password: &str) -> anyhow::Result<bool> {
        let hash = std::fs::read_to_string(&self.path)
            .with_context(|| format!("reading {}", self.path.display()))?;
        let parsed = PasswordHash::new(hash.trim())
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

    #[test]
    fn a_password_is_hashed_and_verifies() {
        let (_dir, auth) = auth();
        assert!(!auth.has_password());
        auth.set_password("correct horse").unwrap();
        assert!(auth.has_password());
        assert!(matches!(
            auth.login("correct horse").unwrap(),
            Login::Accepted(_)
        ));
        assert_eq!(auth.login("wrong").unwrap(), Login::WrongPassword);
    }

    #[test]
    fn a_session_lives_until_it_is_dropped() {
        let (_dir, auth) = auth();
        auth.set_password("pw").unwrap();
        let Login::Accepted(token) = auth.login("pw").unwrap() else {
            panic!("expected a session");
        };
        assert!(auth.valid(&token));
        auth.logout(&token);
        assert!(!auth.valid(&token));
    }

    #[test]
    fn a_new_password_ends_every_session() {
        let (_dir, auth) = auth();
        auth.set_password("pw").unwrap();
        let Login::Accepted(token) = auth.login("pw").unwrap() else {
            panic!("expected a session");
        };
        auth.set_password("new").unwrap();
        assert!(!auth.valid(&token));
    }

    #[test]
    fn too_many_wrong_passwords_are_refused() {
        let (_dir, auth) = auth();
        auth.set_password("pw").unwrap();
        for _ in 0..FAILURE_LIMIT {
            assert_eq!(auth.login("wrong").unwrap(), Login::WrongPassword);
        }
        assert_eq!(auth.login("pw").unwrap(), Login::Throttled);
    }

    #[test]
    fn an_empty_password_is_refused() {
        let (_dir, auth) = auth();
        assert!(auth.set_password("   ").is_err());
    }
}
