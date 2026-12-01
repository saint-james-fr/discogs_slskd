//! What a run of the bundled slskd is given: its binary, folders, ports, API key and Soulseek account.

use std::fmt;
use std::path::{Path, PathBuf};

const PID_FILE: &str = "sidecar.pid";

/// The ports the bundled slskd uses. Its API is not today's 5030, so the two apps never answer for each other.
pub const BUNDLED_PORTS: Ports = Ports {
    http: 5230,
    https: 5231,
    listen: LISTEN_PORT,
};

/// The Soulseek port peers connect to; the one the user forwards on their router.
pub const LISTEN_PORT: u16 = 50300;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ports {
    pub http: u16,
    pub https: u16,
    pub listen: u16,
}

#[derive(Clone, PartialEq, Eq)]
pub struct SoulseekAccount {
    pub username: String,
    pub password: String,
}

impl fmt::Debug for SoulseekAccount {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SoulseekAccount")
            .field("username", &self.username)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, PartialEq, Eq)]
pub struct SidecarSpec {
    pub binary: PathBuf,
    /// slskd's own data: its database, logs and share cache. Also holds the pid and output files.
    pub app_dir: PathBuf,
    pub downloads: PathBuf,
    pub incomplete: PathBuf,
    pub ports: Ports,
    pub api_key: String,
    /// Without one slskd still serves its API; it just never logs in to Soulseek.
    pub account: Option<SoulseekAccount>,
    /// The process whose death stops slskd. The app passes its own pid.
    pub parent: u32,
}

impl fmt::Debug for SidecarSpec {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SidecarSpec")
            .field("binary", &self.binary)
            .field("app_dir", &self.app_dir)
            .field("downloads", &self.downloads)
            .field("incomplete", &self.incomplete)
            .field("ports", &self.ports)
            .field("account", &self.account)
            .field("parent", &self.parent)
            .finish_non_exhaustive()
    }
}

impl SidecarSpec {
    /// The environment slskd is configured with. Its API answers on loopback only; the Soulseek listen port
    /// stays on every interface because peers have to reach it.
    pub fn environment(&self) -> Vec<(&'static str, String)> {
        let mut env = vec![
            ("SLSKD_HTTP_IP_ADDRESS", "127.0.0.1".to_owned()),
            ("SLSKD_HTTP_PORT", self.ports.http.to_string()),
            ("SLSKD_HTTPS_PORT", self.ports.https.to_string()),
            ("SLSKD_NO_HTTPS", "true".to_owned()),
            ("SLSKD_SLSK_LISTEN_PORT", self.ports.listen.to_string()),
            ("SLSKD_API_KEY", self.api_key.clone()),
            ("SLSKD_DOWNLOADS_DIR", path_text(&self.downloads)),
            ("SLSKD_INCOMPLETE_DIR", path_text(&self.incomplete)),
            ("SLSKD_REMOTE_FILE_MANAGEMENT", "false".to_owned()),
            ("SLSKD_NO_VERSION_CHECK", "true".to_owned()),
        ];
        if let Some(account) = &self.account {
            env.push(("SLSKD_SLSK_USERNAME", account.username.clone()));
            env.push(("SLSKD_SLSK_PASSWORD", account.password.clone()));
        }
        env
    }

    pub fn pid_file(&self) -> PathBuf {
        self.app_dir.join(PID_FILE)
    }
}

/// slskd names each folder it refuses on a line of its own ("The Downloads field specifies a directory …"), then
/// exits with status 0. Those lines are what the user can act on.
pub fn refused_folders(output: &str) -> Vec<String> {
    output
        .lines()
        .filter(|line| line.contains("field specifies a"))
        .map(|line| line.trim().to_owned())
        .collect()
}

pub(super) fn path_text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// The `slskd-env` golden: the environment and the refused-folder lines.
#[cfg(test)]
mod tests {
    use super::*;

    fn spec(account: Option<SoulseekAccount>) -> SidecarSpec {
        SidecarSpec {
            binary: PathBuf::from("/opt/slskd/slskd"),
            app_dir: PathBuf::from("/data/slskd"),
            downloads: PathBuf::from("/Volumes/storage/downloads"),
            incomplete: PathBuf::from("/Volumes/storage/incomplete"),
            ports: Ports {
                http: 5130,
                https: 5131,
                listen: 50400,
            },
            api_key: "key".to_owned(),
            account,
            parent: 1,
        }
    }

    fn value<'a>(env: &'a [(&'static str, String)], name: &str) -> Option<&'a str> {
        env.iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| value.as_str())
    }

    #[test]
    fn the_api_answers_on_loopback_only() {
        let env = spec(None).environment();
        assert_eq!(value(&env, "SLSKD_HTTP_IP_ADDRESS"), Some("127.0.0.1"));
        assert_eq!(value(&env, "SLSKD_NO_HTTPS"), Some("true"));
        assert_eq!(value(&env, "SLSKD_HTTP_PORT"), Some("5130"));
        assert_eq!(value(&env, "SLSKD_SLSK_LISTEN_PORT"), Some("50400"));
    }

    #[test]
    fn the_account_is_passed_only_when_known() {
        let env = spec(None).environment();
        assert_eq!(value(&env, "SLSKD_SLSK_USERNAME"), None);
        assert_eq!(value(&env, "SLSKD_SLSK_PASSWORD"), None);

        let env = spec(Some(SoulseekAccount {
            username: "digger".to_owned(),
            password: "hunter2".to_owned(),
        }))
        .environment();
        assert_eq!(value(&env, "SLSKD_SLSK_USERNAME"), Some("digger"));
        assert_eq!(value(&env, "SLSKD_SLSK_PASSWORD"), Some("hunter2"));
    }

    /// `SLSKD_DOWNLOADS_HOST_DIR` is a Docker-only name: a native slskd ignores it and downloads into its own
    /// default folder, where the library never looks.
    #[test]
    fn folders_go_to_the_keys_a_native_slskd_reads() {
        let env = spec(None).environment();
        assert_eq!(
            value(&env, "SLSKD_DOWNLOADS_DIR"),
            Some("/Volumes/storage/downloads")
        );
        assert_eq!(
            value(&env, "SLSKD_INCOMPLETE_DIR"),
            Some("/Volumes/storage/incomplete")
        );
        assert_eq!(value(&env, "SLSKD_DOWNLOADS_HOST_DIR"), None);
        assert_eq!(value(&env, "SLSKD_REMOTE_FILE_MANAGEMENT"), Some("false"));
        assert_eq!(value(&env, "SLSKD_API_KEY"), Some("key"));
    }

    #[test]
    fn secrets_never_print() {
        let printed = format!(
            "{:?}",
            spec(Some(SoulseekAccount {
                username: "digger".to_owned(),
                password: "hunter2".to_owned(),
            }))
        );
        assert!(printed.contains("digger"));
        assert!(!printed.contains("hunter2"));
        assert!(!printed.contains("\"key\""));
    }

    #[test]
    fn refused_folders_are_picked_out_of_the_output() {
        let output = [
            "  Directories:",
            "    The Downloads field specifies a directory '/Volumes/x' that exists, but is not writeable.",
            "    The Incomplete field specifies a non-existent directory '/Volumes/y'.",
            "Something unrelated.",
        ]
        .join("\n");
        assert_eq!(
            refused_folders(&output),
            [
                "The Downloads field specifies a directory '/Volumes/x' that exists, but is not writeable.",
                "The Incomplete field specifies a non-existent directory '/Volumes/y'.",
            ]
        );
    }

    #[test]
    fn a_clean_start_refuses_nothing() {
        assert!(refused_folders("Logged in to the Soulseek server").is_empty());
    }
}
