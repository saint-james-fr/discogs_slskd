//! One run of the bundled slskd: started under a watchdog, probed until it answers, asked to stop.
//!
//! The watchdog is a POSIX shell that owns slskd inside its own process group. It stops slskd when the app's
//! process disappears, which covers the cases where no shutdown code runs (crash, force quit, `kill -9`). The
//! group id goes to a pid file so the next start reaps a group the watchdog itself failed to stop.

use std::fs::File;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use tokio::process::{Child, Command};

use super::probe::Probe;
use crate::clock::Clock;

/// How long slskd gets to flush its database after SIGTERM before it is killed.
pub const STOP_GRACE: Duration = Duration::from_secs(10);
const START_TIMEOUT: Duration = Duration::from_secs(30);
const REAP_TIMEOUT: Duration = Duration::from_secs(5);
const PROBE_EVERY: Duration = Duration::from_millis(250);
const ANOTHER_INSTANCE: &str = "An instance of slskd is already running";
const OUTPUT_TAIL_LINES: usize = 8;
const PID_FILE: &str = "sidecar.pid";
const LOG_FILE: &str = "sidecar.log";

/// `$1` is the pid to watch, `$2` the grace in seconds, the rest is the slskd command line.
const WATCHDOG: &str = r#"parent=$1; grace=$2; shift 2
"$@" &
child=$!
stop() {
  kill -TERM "$child" 2>/dev/null
  ticks=0
  while kill -0 "$child" 2>/dev/null; do
    [ "$ticks" -ge $((grace * 10)) ] && kill -KILL "$child" 2>/dev/null
    sleep 0.1
    ticks=$((ticks + 1))
  done
  wait "$child"
  exit $?
}
trap stop TERM INT HUP
while kill -0 "$parent" 2>/dev/null; do
  if ! kill -0 "$child" 2>/dev/null; then
    wait "$child"
    exit $?
  fi
  sleep 1 &
  wait $!
done
stop
"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ports {
    pub http: u16,
    pub https: u16,
    pub listen: u16,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SoulseekAccount {
    pub username: String,
    pub password: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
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

#[derive(Debug, thiserror::Error)]
pub enum SidecarError {
    #[error("could not start slskd: {0}")]
    Spawn(#[source] io::Error),
    #[error("slskd exited while starting ({status}): {output}")]
    ExitedEarly { status: ExitStatus, output: String },
    /// slskd allows one instance per login session: the user's own slskd, or today's app's, blocks this one.
    #[error("another slskd is already running on this Mac")]
    AlreadyRunning,
    #[error("slskd did not answer within {} s", START_TIMEOUT.as_secs())]
    NotAnswering,
}

/// A running slskd. Dropping it without [`Sidecar::stop`] still asks the process group to stop.
#[derive(Debug)]
pub struct Sidecar {
    watchdog: Child,
    group: u32,
    pid_file: PathBuf,
    stopped: bool,
}

impl Sidecar {
    pub async fn start(spec: &SidecarSpec, clock: &dyn Clock) -> Result<Self, SidecarError> {
        reap_stale(spec, clock).await;
        std::fs::create_dir_all(&spec.app_dir).map_err(SidecarError::Spawn)?;
        let log = File::create(spec.app_dir.join(LOG_FILE)).map_err(SidecarError::Spawn)?;
        let log_err = log.try_clone().map_err(SidecarError::Spawn)?;

        #[expect(
            clippy::disallowed_methods,
            reason = "core::engine starts the slskd sidecar"
        )]
        let mut command = Command::new("/bin/sh");
        command
            .arg("-c")
            .arg(WATCHDOG)
            .arg("slskd-watchdog")
            .arg(spec.parent.to_string())
            .arg(STOP_GRACE.as_secs().to_string())
            .arg(&spec.binary)
            .arg("--app-dir")
            .arg(&spec.app_dir)
            .envs(spec.environment())
            .stdin(Stdio::null())
            .stdout(log)
            .stderr(log_err)
            .process_group(0);
        let watchdog = command.spawn().map_err(SidecarError::Spawn)?;
        let group = watchdog
            .id()
            .ok_or_else(|| SidecarError::Spawn(io::Error::other("the watchdog exited at once")))?;
        let mut sidecar = Self {
            watchdog,
            group,
            pid_file: spec.pid_file(),
            stopped: false,
        };
        write_pid_file(&sidecar.pid_file, group).map_err(SidecarError::Spawn)?;

        let probe = Probe::new(spec.ports.http, &spec.api_key).map_err(SidecarError::Spawn)?;
        let deadline = clock.now().plus(START_TIMEOUT);
        loop {
            if let Some(status) = sidecar.watchdog.try_wait().map_err(SidecarError::Spawn)? {
                sidecar.forget();
                let output = output_tail(&spec.app_dir.join(LOG_FILE));
                if output.contains(ANOTHER_INSTANCE) {
                    return Err(SidecarError::AlreadyRunning);
                }
                return Err(SidecarError::ExitedEarly { status, output });
            }
            if probe.answers().await {
                return Ok(sidecar);
            }
            if clock.now() >= deadline {
                sidecar.stop(clock).await;
                return Err(SidecarError::NotAnswering);
            }
            clock.sleep_until(clock.now().plus(PROBE_EVERY)).await;
        }
    }

    /// The watchdog's process group: slskd and the shell watching it.
    pub fn group(&self) -> u32 {
        self.group
    }

    /// Resolves when slskd exits on its own.
    pub async fn exited(&mut self) -> io::Result<ExitStatus> {
        let status = self.watchdog.wait().await;
        self.forget();
        status
    }

    /// Asks slskd to stop, kills it if it is still there after the grace period.
    pub async fn stop(mut self, clock: &dyn Clock) -> Option<ExitStatus> {
        signal_group(self.group, "TERM");
        let deadline = clock.now().plus(STOP_GRACE + Duration::from_secs(5));
        let status = tokio::select! {
            status = self.watchdog.wait() => status.ok(),
            () = clock.sleep_until(deadline) => {
                signal_group(self.group, "KILL");
                self.watchdog.wait().await.ok()
            }
        };
        self.forget();
        status
    }

    fn forget(&mut self) {
        self.stopped = true;
        remove_pid_file(&self.pid_file);
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        if !self.stopped {
            signal_group(self.group, "TERM");
        }
    }
}

/// Stops a group left by an earlier run, once the pid file shows it still runs our slskd, and waits for it
/// to let go of its ports.
async fn reap_stale(spec: &SidecarSpec, clock: &dyn Clock) {
    let Ok(text) = std::fs::read_to_string(spec.pid_file()) else {
        return;
    };
    if let Ok(group) = text.trim().parse::<u32>()
        && runs_binary(group, &spec.binary)
    {
        tracing::warn!(group, "stopping an slskd left by an earlier run");
        signal_group(group, "KILL");
        let deadline = clock.now().plus(REAP_TIMEOUT);
        while group_alive(group) && clock.now() < deadline {
            clock.sleep_until(clock.now().plus(PROBE_EVERY)).await;
        }
    }
    remove_pid_file(&spec.pid_file());
}

fn group_alive(group: u32) -> bool {
    #[expect(
        clippy::disallowed_methods,
        reason = "core::engine inspects the sidecar it started"
    )]
    let status = std::process::Command::new("/bin/kill")
        .args(["-0", "--", &format!("-{group}")])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    status.is_ok_and(|status| status.success())
}

/// A pid can be reused; only a watchdog whose command line names this binary is ours.
fn runs_binary(pid: u32, binary: &Path) -> bool {
    #[expect(
        clippy::disallowed_methods,
        reason = "core::engine inspects the sidecar it started"
    )]
    let output = std::process::Command::new("/bin/ps")
        .args(["-o", "command=", "-p", &pid.to_string()])
        .output();
    output.is_ok_and(|output| {
        output.status.success()
            && String::from_utf8_lossy(&output.stdout).contains(&path_text(binary))
    })
}

fn signal_group(group: u32, signal: &str) {
    #[expect(
        clippy::disallowed_methods,
        reason = "core::engine signals the sidecar it started"
    )]
    let result = std::process::Command::new("/bin/kill")
        .arg(format!("-{signal}"))
        .arg("--")
        .arg(format!("-{group}"))
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
    if let Err(error) = result {
        tracing::warn!(group, signal, %error, "could not signal the slskd group");
    }
}

/// slskd explains a refused configuration on its output, then exits with status 0.
fn output_tail(log: &Path) -> String {
    let text = std::fs::read_to_string(log).unwrap_or_default();
    let lines: Vec<&str> = text
        .lines()
        .filter(|line| !line.trim().is_empty())
        .collect();
    lines[lines.len().saturating_sub(OUTPUT_TAIL_LINES)..].join("\n")
}

fn write_pid_file(path: &Path, group: u32) -> io::Result<()> {
    File::create(path)?.write_all(group.to_string().as_bytes())
}

fn remove_pid_file(path: &Path) {
    #[expect(
        clippy::disallowed_methods,
        reason = "core::engine owns the sidecar's pid file"
    )]
    let result = std::fs::remove_file(path);
    if let Err(error) = result
        && error.kind() != io::ErrorKind::NotFound
    {
        tracing::warn!(%error, "could not remove the slskd pid file");
    }
}

fn path_text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn spec(account: Option<SoulseekAccount>) -> SidecarSpec {
        SidecarSpec {
            binary: PathBuf::from("/opt/slskd/slskd"),
            app_dir: PathBuf::from("/data/slskd"),
            downloads: PathBuf::from("/music/downloads"),
            incomplete: PathBuf::from("/music/incomplete"),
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
}
