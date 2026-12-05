//! One run of the bundled slskd: started under a watchdog, probed until it answers, asked to stop.
//!
//! On macOS and Linux the watchdog is a POSIX shell that owns slskd inside its own process group. It stops slskd
//! when the app's process disappears, which covers the cases where no shutdown code runs (crash, force quit,
//! `kill -9`). The group id goes to a pid file so the next start reaps a group the watchdog itself failed to stop.
//!
//! Windows has no shell watchdog or process groups: slskd runs in a job object with kill-on-close, so the kernel
//! terminates it when the app exits, however it exits. That is also the stop path — Windows has no `SIGTERM` for a
//! console process — so the stop is abrupt there, and `SQLite`'s WAL is what makes it safe.

use std::fs::File;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use tokio::process::{Child, Command};

use super::probe::Probe;
use super::spec::SidecarSpec;
#[cfg(unix)]
use super::spec::path_text;
use crate::clock::Clock;

/// How long slskd gets to flush its database after SIGTERM before it is killed.
pub const STOP_GRACE: Duration = Duration::from_secs(10);
#[cfg(windows)]
/// A single-file .NET app can spend a while unpacking on a cold machine.
const START_TIMEOUT: Duration = Duration::from_mins(1);
#[cfg(not(windows))]
const START_TIMEOUT: Duration = Duration::from_secs(30);
#[cfg(unix)]
const REAP_TIMEOUT: Duration = Duration::from_secs(5);
const PROBE_EVERY: Duration = Duration::from_millis(250);
const ANOTHER_INSTANCE: &str = "An instance of slskd is already running";
const OUTPUT_TAIL_LINES: usize = 8;
const LOG_FILE: &str = "sidecar.log";

/// Windows keeps the child's console hidden; the app itself is a windows-subsystem binary.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// `$1` is the pid to watch, `$2` the grace in seconds, the rest is the slskd command line.
#[cfg(unix)]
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

#[derive(Debug, thiserror::Error)]
pub enum SidecarError {
    #[error("could not start slskd: {0}")]
    Spawn(#[source] io::Error),
    #[error("slskd exited while starting ({status}): {output}")]
    ExitedEarly { status: ExitStatus, output: String },
    /// slskd allows one instance per login session: the user's own slskd, or today's app's, blocks this one.
    #[error("another slskd is already running on this machine")]
    AlreadyRunning,
    /// The listen port was already bound, so slskd could not accept peers and exited.
    #[error("port {} is already in use", crate::engine::LISTEN_PORT)]
    PortTaken,
    #[error("slskd did not answer within {} s", START_TIMEOUT.as_secs())]
    NotAnswering,
}

/// A running slskd. Dropping it without [`Sidecar::stop`] still stops the process (or its group).
#[derive(Debug)]
pub struct Sidecar {
    /// The process the app owns: the POSIX watchdog on Unix, slskd itself on Windows.
    child: Child,
    #[cfg(unix)]
    group: u32,
    /// Windows' kernel guarantee: the job kills slskd when this handle closes, including on a crash.
    #[cfg(windows)]
    job: Option<win32job::Job>,
    pid_file: PathBuf,
    stopped: bool,
}

impl Sidecar {
    pub async fn start(spec: &SidecarSpec, clock: &dyn Clock) -> Result<Self, SidecarError> {
        #[cfg(unix)]
        reap_stale(spec, clock).await;
        let mut sidecar = Self::spawn(spec)?;

        let probe = Probe::new(spec.ports.http, &spec.api_key).map_err(SidecarError::Spawn)?;
        let deadline = clock.now().plus(START_TIMEOUT);
        loop {
            if let Some(status) = sidecar.child.try_wait().map_err(SidecarError::Spawn)? {
                sidecar.forget();
                let output = output_tail(&spec.app_dir.join(LOG_FILE));
                if output.contains(ANOTHER_INSTANCE) {
                    return Err(SidecarError::AlreadyRunning);
                }
                if output.contains("ListenException") {
                    return Err(SidecarError::PortTaken);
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

    #[cfg(unix)]
    fn spawn(spec: &SidecarSpec) -> Result<Self, SidecarError> {
        let (log, log_err) = log_files(spec)?;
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
        let child = command.spawn().map_err(SidecarError::Spawn)?;
        let group = child
            .id()
            .ok_or_else(|| SidecarError::Spawn(io::Error::other("the watchdog exited at once")))?;
        let pid_file = spec.pid_file();
        write_pid_file(&pid_file, group).map_err(SidecarError::Spawn)?;
        Ok(Self {
            child,
            group,
            pid_file,
            stopped: false,
        })
    }

    /// No shell on Windows: slskd is the direct child, and a kill-on-close job is its watchdog. Closing the
    /// handle — on stop, on a crash, on force quit — is what stops the process tree.
    #[cfg(windows)]
    fn spawn(spec: &SidecarSpec) -> Result<Self, SidecarError> {
        let (log, log_err) = log_files(spec)?;
        #[expect(
            clippy::disallowed_methods,
            reason = "core::engine starts the slskd sidecar"
        )]
        let mut command = Command::new(&spec.binary);
        command
            .arg("--app-dir")
            .arg(&spec.app_dir)
            .envs(spec.environment())
            .stdin(Stdio::null())
            .stdout(log)
            .stderr(log_err)
            .creation_flags(CREATE_NO_WINDOW);
        let mut child = command.spawn().map_err(SidecarError::Spawn)?;

        let mut info = win32job::ExtendedLimitInfo::new();
        info.limit_kill_on_job_close();
        let job = win32job::Job::create_with_limit_info(&info).map_err(|error| {
            child.start_kill().ok();
            SidecarError::Spawn(io::Error::other(error.to_string()))
        })?;
        let Some(handle) = child.raw_handle() else {
            child.start_kill().ok();
            return Err(SidecarError::Spawn(io::Error::other(
                "the slskd process handle is gone",
            )));
        };
        job.assign_process(handle as isize).map_err(|error| {
            child.start_kill().ok();
            SidecarError::Spawn(io::Error::other(error.to_string()))
        })?;

        let pid_file = spec.pid_file();
        if let Some(pid) = child.id() {
            write_pid_file(&pid_file, pid).map_err(SidecarError::Spawn)?;
        }
        Ok(Self {
            child,
            job: Some(job),
            pid_file,
            stopped: false,
        })
    }

    /// The watchdog's process group: slskd and the shell watching it.
    #[cfg(unix)]
    pub fn group(&self) -> u32 {
        self.group
    }

    /// Resolves when slskd exits on its own.
    pub async fn exited(&mut self) -> io::Result<ExitStatus> {
        let status = self.child.wait().await;
        self.forget();
        status
    }

    /// Asks slskd to stop, kills it if it is still there after the grace period.
    pub async fn stop(mut self, clock: &dyn Clock) -> Option<ExitStatus> {
        self.request_stop();
        let deadline = clock.now().plus(STOP_GRACE + Duration::from_secs(5));
        let status = tokio::select! {
            status = self.child.wait() => status.ok(),
            () = clock.sleep_until(deadline) => {
                self.kill_now();
                self.child.wait().await.ok()
            }
        };
        self.forget();
        status
    }

    fn request_stop(&mut self) {
        #[cfg(unix)]
        signal_group(self.group, "TERM");
        // Windows has no SIGTERM for a console process; closing the job is the stop.
        #[cfg(windows)]
        {
            self.job = None;
        }
    }

    fn kill_now(&mut self) {
        #[cfg(unix)]
        signal_group(self.group, "KILL");
        #[cfg(windows)]
        {
            self.job = None;
        }
    }

    fn forget(&mut self) {
        self.stopped = true;
        remove_pid_file(&self.pid_file);
    }
}

impl Drop for Sidecar {
    fn drop(&mut self) {
        if !self.stopped {
            self.request_stop();
        }
    }
}

fn log_files(spec: &SidecarSpec) -> Result<(File, File), SidecarError> {
    std::fs::create_dir_all(&spec.app_dir).map_err(SidecarError::Spawn)?;
    let log = File::create(spec.app_dir.join(LOG_FILE)).map_err(SidecarError::Spawn)?;
    let log_err = log.try_clone().map_err(SidecarError::Spawn)?;
    Ok((log, log_err))
}

/// Stops a group left by an earlier run, once the pid file shows it still runs our slskd, and waits for it
/// to let go of its ports.
#[cfg(unix)]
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

#[cfg(unix)]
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
#[cfg(unix)]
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

#[cfg(unix)]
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
///
/// The banner is shown to the user, so the tail is filtered: a .NET stack trace ("at Microsoft.Extensions…") says
/// nothing they can act on and buries the one line that does. The exception line is preferred when there is one,
/// since that is slskd's own statement of what went wrong.
fn output_tail(log: &Path) -> String {
    let text = std::fs::read_to_string(log).unwrap_or_default();
    let interesting: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .filter(|line| !is_stack_frame(line))
        .collect();
    // The exception line explains more than the generic "Hosting failed to start" above it.
    if let Some(exception) = interesting
        .iter()
        .rev()
        .find(|line| line.contains("Exception"))
    {
        return (*exception).to_owned();
    }
    let tail = &interesting[interesting.len().saturating_sub(OUTPUT_TAIL_LINES)..];
    tail.join("\n")
}

/// A frame of a .NET stack trace: `at Namespace.Type.Method(...) in …:line 12`.
fn is_stack_frame(line: &str) -> bool {
    line.starts_with("at ") || line.contains(":line ")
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

#[cfg(test)]
#[expect(
    clippy::disallowed_methods,
    reason = "the test writes a fake slskd log, which is the input this function reads"
)]
mod tests {
    use super::*;

    /// The real output of a start that lost the listen port: slskd's own line, then a .NET stack trace.
    const PORT_CLASH: &str = "\
[2026-11-20T00:11:17.342 ERR] Hosting failed to start
Soulseek.ListenException: Failed to start listening on 0.0.0.0:50300; the IP and/or port may be in use or are otherwise unavailable
   at slskd.Application.Microsoft.Extensions.Hosting.IHostedService.StartAsync(CancellationToken cancellationToken)
   at Microsoft.Extensions.Hosting.Internal.Host.<StartAsync>b__14_1(IHostedService service, CancellationToken token)
   at Microsoft.Extensions.Hosting.Internal.Host.StartAsync(CancellationToken cancellationToken)
   at slskd.Program.Main(String[] args)";

    #[test]
    fn the_banner_says_what_went_wrong_and_keeps_the_stack_trace_out_of_it() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let log = dir.path().join("slskd.log");
        std::fs::write(&log, PORT_CLASH).expect("the log");

        let tail = output_tail(&log);

        assert!(
            tail.contains("port may be in use"),
            "the line the user can act on: {tail}"
        );
        assert!(
            !tail.contains("at Microsoft."),
            "a .NET stack trace is noise in a banner: {tail}"
        );
        assert!(!tail.contains('\n'), "one explanation, not a wall: {tail}");
    }

    #[test]
    fn a_log_with_no_exception_still_reports_its_last_lines() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let log = dir.path().join("slskd.log");
        std::fs::write(&log, "starting\nconfig refused: bad api key\n").expect("the log");

        let tail = output_tail(&log);

        assert!(tail.contains("bad api key"), "{tail}");
    }
}
