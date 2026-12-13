//! What the app knows about slskd, and the line the shell and onboarding show for it.

use std::time::Duration;

use crate::slskd::{ServerStatus, SlskdError};

/// slskd as the app sees it. Searches and transfers run only while it is `Ready`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineState {
    /// Settings don't give the engine what it needs yet.
    NotSetUp(Missing),
    Starting,
    SigningIn {
        state: String,
    },
    Ready,
    /// slskd answers but is not on the Soulseek network and is not getting there.
    NotSignedIn {
        state: String,
    },
    Unreachable {
        reason: String,
    },
    KeyRejected,
    /// slskd allows one instance per login session, and another one holds it.
    AnotherSlskdRunning,
    /// The listen port is taken, so slskd cannot accept peers. Usually the previous app's slskd still running.
    PortTaken {
        port: u16,
    },
    FoldersRefused {
        lines: Vec<String>,
    },
    Crashed {
        reason: String,
        retry_in: Duration,
    },
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Missing {
    Folders,
    Account,
    /// External mode with an address that no longer parses.
    ExternalUrl,
    /// External mode, but the keychain has no key for it.
    ExternalKey,
    /// Bundled mode on a shell that cannot start a sidecar (the daemon).
    NotOnServer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    Ok,
    Pending,
    Fail,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusLine {
    pub severity: Severity,
    pub detail: String,
}

impl EngineState {
    pub const fn is_ready(&self) -> bool {
        matches!(self, Self::Ready)
    }

    pub(crate) fn of_link(status: &ServerStatus) -> Self {
        if status.logged_in {
            Self::Ready
        } else if status.signing_in {
            Self::SigningIn {
                state: status.state.clone(),
            }
        } else {
            Self::NotSignedIn {
                state: status.state.clone(),
            }
        }
    }

    pub(crate) fn of_error(error: &SlskdError) -> Self {
        match error {
            SlskdError::Unauthorized => Self::KeyRejected,
            SlskdError::NotLoggedIn(state) => Self::NotSignedIn {
                state: state.clone(),
            },
            SlskdError::RateLimited
            | SlskdError::NotFound { .. }
            | SlskdError::Refused(_)
            | SlskdError::Unreachable(_)
            | SlskdError::Malformed(_) => Self::Unreachable {
                reason: error.to_string(),
            },
        }
    }

    pub fn line(&self) -> StatusLine {
        let (severity, detail) = match self {
            Self::NotSetUp(missing) => (Severity::Fail, missing.advice().to_owned()),
            Self::Starting => (Severity::Pending, "Starting Soulseek…".to_owned()),
            Self::SigningIn { state } => (
                Severity::Pending,
                format!("Soulseek is still signing in ({state})…"),
            ),
            Self::Ready => (
                Severity::Ok,
                "Soulseek is connected and signed in.".to_owned(),
            ),
            Self::NotSignedIn { state } => (
                Severity::Fail,
                format!(
                    "slskd is running but not signed in to Soulseek ({state}). Check the Soulseek username \
                     and password in Settings."
                ),
            ),
            Self::Unreachable { reason } => {
                (Severity::Fail, format!("slskd is not answering: {reason}"))
            }
            Self::KeyRejected => (
                Severity::Fail,
                "slskd refused the API key. Check the key in Settings.".to_owned(),
            ),
            Self::AnotherSlskdRunning => (
                Severity::Fail,
                "Another slskd is already running on this computer, maybe the previous darksoulseek. Quit \
                 it, or connect to it as your own slskd in Settings."
                    .to_owned(),
            ),
            Self::PortTaken { port } => (
                Severity::Fail,
                format!(
                    "Port {port} is already in use, so Soulseek cannot accept connections. Another slskd \
                     (usually the previous darksoulseek) is holding it: quit that app, then try again."
                ),
            ),
            Self::FoldersRefused { lines } => (
                Severity::Fail,
                format!("slskd refused the download folders:\n{}", lines.join("\n")),
            ),
            Self::Crashed { reason, retry_in } => (
                Severity::Pending,
                format!(
                    "Soulseek stopped ({reason}). Starting it again in {} s.",
                    retry_in.as_secs()
                ),
            ),
            Self::Stopped => (Severity::Pending, "Soulseek is stopped.".to_owned()),
        };
        StatusLine { severity, detail }
    }
}

impl Missing {
    const fn advice(self) -> &'static str {
        match self {
            Self::Folders => "Choose the download folders to start Soulseek.",
            Self::Account => "Soulseek is not set up yet. Add your Soulseek account.",
            Self::ExternalUrl => "Enter the address of your slskd again in Settings.",
            Self::ExternalKey => "Enter the API key of your slskd again in Settings.",
            Self::NotOnServer => {
                "This server has no bundled engine. Point Settings at your own slskd."
            }
        }
    }
}

/// The `setup-status` and `slskd-runtime` goldens.
#[cfg(test)]
mod tests {
    use super::*;

    fn link(logged_in: bool, signing_in: bool, state: &str) -> ServerStatus {
        ServerStatus {
            connected: logged_in,
            logged_in,
            signing_in,
            state: state.to_owned(),
        }
    }

    #[test]
    fn logged_in_is_ready_and_ok() {
        let state = EngineState::of_link(&link(true, false, "Connected, LoggedIn"));
        assert!(state.is_ready());
        let line = state.line();
        assert_eq!(line.severity, Severity::Ok);
        assert!(line.detail.contains("connected"), "{}", line.detail);
    }

    #[test]
    fn signing_in_is_pending_and_names_the_state() {
        let state = EngineState::of_link(&link(false, true, "Connecting"));
        assert!(!state.is_ready());
        assert_eq!(
            state.line(),
            StatusLine {
                severity: Severity::Pending,
                detail: "Soulseek is still signing in (Connecting)…".to_owned()
            }
        );
    }

    #[test]
    fn disconnecting_is_not_signing_in() {
        let state = EngineState::of_link(&link(false, false, "Disconnecting"));
        assert_eq!(
            state,
            EngineState::NotSignedIn {
                state: "Disconnecting".to_owned()
            }
        );
        assert_eq!(state.line().severity, Severity::Fail);
    }

    #[test]
    fn an_unreachable_engine_fails() {
        let state = EngineState::of_error(&SlskdError::Unreachable("connection refused".into()));
        assert_eq!(state.line().severity, Severity::Fail);
        assert!(
            state.line().detail.contains("connection refused"),
            "{:?}",
            state.line()
        );
    }

    #[test]
    fn a_refused_key_is_named() {
        assert_eq!(
            EngineState::of_error(&SlskdError::Unauthorized),
            EngineState::KeyRejected
        );
    }

    #[test]
    fn only_ready_opens_the_gate() {
        let states = [
            EngineState::NotSetUp(Missing::Account),
            EngineState::Starting,
            EngineState::SigningIn { state: "x".into() },
            EngineState::NotSignedIn { state: "x".into() },
            EngineState::Unreachable { reason: "x".into() },
            EngineState::KeyRejected,
            EngineState::AnotherSlskdRunning,
            EngineState::PortTaken { port: 50300 },
            EngineState::FoldersRefused { lines: Vec::new() },
            EngineState::Crashed {
                reason: "x".into(),
                retry_in: Duration::from_secs(1),
            },
            EngineState::Stopped,
        ];
        for state in states {
            assert!(!state.is_ready(), "{state:?}");
            assert!(!state.line().detail.is_empty(), "{state:?}");
        }
    }

    #[test]
    fn refused_folders_are_listed_one_per_line() {
        let state = EngineState::FoldersRefused {
            lines: vec![
                "The Downloads field specifies a non-existent directory '/x'.".to_owned(),
                "The Incomplete field specifies a non-existent directory '/y'.".to_owned(),
            ],
        };
        assert_eq!(
            state.line().detail,
            "slskd refused the download folders:\nThe Downloads field specifies a non-existent directory \
             '/x'.\nThe Incomplete field specifies a non-existent directory '/y'."
        );
    }
}
