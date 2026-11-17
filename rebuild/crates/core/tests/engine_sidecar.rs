//! The real slskd under the sidecar: `just test-engine` (ignored otherwise, it needs `just fetch-slskd`).
#![cfg(all(test, unix))]
#![expect(
    clippy::disallowed_methods,
    reason = "this suite watches real processes and hands its helper process a folder"
)]

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;
use std::time::Duration;

use dss_core::clock::{Clock, SystemClock};
use dss_core::engine::{
    EngineStatus, Ports, STOP_GRACE, Sidecar, SidecarError, SidecarSpec, supervise,
};
use tempfile::TempDir;
use tokio::sync::watch;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

/// A hang guard, not a wait: a healthy start takes about 3 s.
const GUARD: Duration = Duration::from_mins(1);
const HELPER_DIR: &str = "DSS_ENGINE_HELPER_DIR";

fn binary() -> PathBuf {
    let target = if cfg!(target_arch = "aarch64") {
        "darwin-arm64"
    } else {
        "darwin-x64"
    };
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../dist")
        .join(format!("slskd-{target}/slskd"));
    assert!(
        path.exists(),
        "{} is missing: run just fetch-slskd",
        path.display()
    );
    path
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .map_or(0, |address| address.port())
}

fn spec(dir: &Path, parent: u32) -> SidecarSpec {
    for folder in ["downloads", "incomplete"] {
        std::fs::create_dir_all(dir.join(folder)).ok();
    }
    SidecarSpec {
        binary: binary(),
        app_dir: dir.join("slskd"),
        downloads: dir.join("downloads"),
        incomplete: dir.join("incomplete"),
        // A free port reads 0 only if the OS refuses to bind loopback; slskd then fails loudly at start.
        ports: Ports {
            http: free_port(),
            https: free_port(),
            listen: free_port(),
        },
        api_key: "engine-test-key-0123456789abcdef0123456789".to_owned(),
        account: None,
        parent,
    }
}

fn group_alive(group: u32) -> bool {
    Command::new("/usr/bin/pgrep")
        .args(["-g", &group.to_string()])
        .output()
        .is_ok_and(|output| output.status.success())
}

fn port_free(port: u16) -> bool {
    TcpListener::bind(("127.0.0.1", port)).is_ok()
}

async fn eventually(within: Duration, mut done: impl FnMut() -> bool) -> bool {
    let clock = SystemClock;
    let deadline = clock.now().plus(within);
    while clock.now() < deadline {
        if done() {
            return true;
        }
        clock
            .sleep_until(clock.now().plus(Duration::from_millis(100)))
            .await;
    }
    done()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "starts the real slskd: just test-engine"]
async fn starts_and_stops_ten_times_without_orphans() {
    let dir = TempDir::new().unwrap();
    let spec = spec(dir.path(), std::process::id());
    for run in 0..10 {
        let sidecar = timeout(GUARD, Sidecar::start(&spec, &SystemClock))
            .await
            .unwrap()
            .unwrap();
        let group = sidecar.group();
        assert!(group_alive(group), "run {run}: slskd is not running");
        assert!(
            !port_free(spec.ports.http),
            "run {run}: the API is not listening"
        );

        sidecar.stop(&SystemClock).await;
        assert!(
            !group_alive(group),
            "run {run}: something survived the stop"
        );
        assert!(
            port_free(spec.ports.http),
            "run {run}: the API port is still held"
        );
        assert!(
            !spec.pid_file().exists(),
            "run {run}: the pid file is left over"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "starts the real slskd: just test-engine"]
async fn slskd_dies_when_the_app_is_killed() {
    let dir = TempDir::new().unwrap();
    let mut app = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "hold_slskd_until_killed",
            "--ignored",
            "--nocapture",
        ])
        .env(HELPER_DIR, dir.path())
        .spawn()
        .unwrap();
    let pid_file = dir.path().join("slskd/sidecar.pid");
    let ready = dir.path().join("ready");
    assert!(
        eventually(Duration::from_secs(40), || ready.exists()).await,
        "the helper app never got slskd up"
    );
    let group: u32 = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert!(group_alive(group));

    app.kill().unwrap();
    app.wait().unwrap();

    assert!(
        eventually(STOP_GRACE + Duration::from_secs(5), || !group_alive(group)).await,
        "slskd outlived the app"
    );
}

/// The stand-in app for `slskd_dies_when_the_app_is_killed`; returns at once when run on its own.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "helper process for slskd_dies_when_the_app_is_killed"]
async fn hold_slskd_until_killed() {
    #[expect(
        clippy::disallowed_methods,
        reason = "the parent test passes the helper its folder"
    )]
    let Some(dir) = std::env::var_os(HELPER_DIR) else {
        return;
    };
    let dir = PathBuf::from(dir);
    let sidecar = timeout(
        GUARD,
        Sidecar::start(&spec(&dir, std::process::id()), &SystemClock),
    )
    .await
    .unwrap()
    .unwrap();
    std::fs::File::create(dir.join("ready")).unwrap();
    std::future::pending::<()>().await;
    drop(sidecar);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "starts the real slskd: just test-engine"]
async fn crashed_slskd_is_restarted() {
    let dir = TempDir::new().unwrap();
    let spec = spec(dir.path(), std::process::id());
    let pid_file = spec.pid_file();
    let (status_tx, mut status) = watch::channel(EngineStatus::Stopped);
    let stop = CancellationToken::new();
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let supervisor = tokio::spawn({
        let stop = stop.clone();
        async move { supervise(spec, clock.as_ref(), status_tx, stop).await }
    });

    timeout(GUARD, status.wait_for(|s| *s == EngineStatus::Up))
        .await
        .unwrap()
        .unwrap();
    let first: u32 = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    let slskd = Command::new("/usr/bin/pgrep")
        .args(["-P", &first.to_string(), "slskd"])
        .output()
        .unwrap();
    let slskd = String::from_utf8(slskd.stdout).unwrap().trim().to_owned();
    assert!(!slskd.is_empty(), "no slskd under the watchdog");
    Command::new("/bin/kill")
        .args(["-KILL", &slskd])
        .status()
        .unwrap();

    timeout(
        GUARD,
        status.wait_for(|s| matches!(s, EngineStatus::Down { .. })),
    )
    .await
    .unwrap()
    .unwrap();
    timeout(GUARD, status.wait_for(|s| *s == EngineStatus::Up))
        .await
        .unwrap()
        .unwrap();
    let second: u32 = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert_ne!(first, second);
    assert!(!group_alive(first));

    stop.cancel();
    timeout(GUARD, supervisor).await.unwrap().unwrap();
    assert_eq!(*status.borrow(), EngineStatus::Stopped);
    assert!(!group_alive(second));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "starts the real slskd: just test-engine"]
async fn a_group_left_by_an_earlier_run_is_reaped() {
    let dir = TempDir::new().unwrap();
    let spec = spec(dir.path(), std::process::id());
    let leftover = timeout(GUARD, Sidecar::start(&spec, &SystemClock))
        .await
        .unwrap()
        .unwrap();
    let old = leftover.group();
    std::mem::forget(leftover);

    let sidecar = timeout(GUARD, Sidecar::start(&spec, &SystemClock))
        .await
        .unwrap()
        .unwrap();
    assert!(!group_alive(old), "the earlier slskd is still running");
    assert!(group_alive(sidecar.group()));
    sidecar.stop(&SystemClock).await;
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "starts the real slskd: just test-engine"]
async fn a_refused_configuration_is_explained() {
    let dir = TempDir::new().unwrap();
    let mut spec = spec(dir.path(), std::process::id());
    spec.downloads = dir.path().join("missing");

    let error = timeout(GUARD, Sidecar::start(&spec, &SystemClock))
        .await
        .unwrap()
        .unwrap_err();
    assert!(
        error.to_string().contains("non-existent directory"),
        "unexplained: {error}"
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "starts the real slskd: just test-engine"]
async fn a_second_slskd_is_refused_by_name() {
    let first_dir = TempDir::new().unwrap();
    let second_dir = TempDir::new().unwrap();
    let first = timeout(
        GUARD,
        Sidecar::start(&spec(first_dir.path(), std::process::id()), &SystemClock),
    )
    .await
    .unwrap()
    .unwrap();

    let error = timeout(
        GUARD,
        Sidecar::start(&spec(second_dir.path(), std::process::id()), &SystemClock),
    )
    .await
    .unwrap()
    .unwrap_err();
    assert!(matches!(error, SidecarError::AlreadyRunning), "{error}");
    first.stop(&SystemClock).await;
}
