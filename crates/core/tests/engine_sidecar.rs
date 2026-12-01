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

use dss_core::App;
use dss_core::clock::{Clock, SystemClock};
use dss_core::engine::{
    EnginePlan, EngineSlskd, EngineState, HttpConnect, Ports, STOP_GRACE, Sidecar, SidecarError,
    SidecarProblem, SidecarSpec, SidecarStatus, run_plan, supervise,
};
use dss_core::store::{Writer, open_in_memory};
use dss_testkit::MemorySecrets;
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
    let (status_tx, mut status) = watch::channel(SidecarStatus::Stopped);
    let stop = CancellationToken::new();
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let supervisor = tokio::spawn({
        let stop = stop.clone();
        async move { supervise(spec, clock.as_ref(), status_tx, stop).await }
    });

    timeout(GUARD, status.wait_for(|s| *s == SidecarStatus::Up))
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
        status.wait_for(|s| matches!(s, SidecarStatus::Down { .. })),
    )
    .await
    .unwrap()
    .unwrap();
    timeout(GUARD, status.wait_for(|s| *s == SidecarStatus::Up))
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
    assert_eq!(*status.borrow(), SidecarStatus::Stopped);
    assert!(!group_alive(second));
}

/// Every TCP address the process group listens on, as lsof names them: `127.0.0.1:5230`, `*:50300`.
fn listening(group: u32) -> Vec<String> {
    let output = Command::new("/usr/sbin/lsof")
        .args([
            "-nP",
            "-a",
            "-iTCP",
            "-sTCP:LISTEN",
            "-g",
            &group.to_string(),
            "-Fn",
        ])
        .output()
        .map(|output| output.stdout)
        .unwrap_or_default();
    String::from_utf8_lossy(&output)
        .lines()
        .filter_map(|line| line.strip_prefix('n'))
        .map(str::to_owned)
        .collect()
}

/// 2.2 and 2.1: the bundled plan starts slskd with the app and stops it with the app; while it runs, the API
/// listens on loopback only and nothing but the Soulseek port is open beyond it.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "starts the real slskd: just test-engine"]
async fn sidecar_starts_and_stops_with_the_app() {
    let dir = TempDir::new().unwrap();
    let spec = spec(dir.path(), std::process::id());
    let (pid_file, ports) = (spec.pid_file(), spec.ports);
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    let app = App::new(
        writer,
        Arc::new(SystemClock),
        Arc::new(MemorySecrets::default()),
    );
    let client = Arc::new(EngineSlskd::default());
    let stop = CancellationToken::new();
    let run = tokio::spawn({
        let (app, client, stop) = (app.clone(), Arc::clone(&client), stop.clone());
        async move { run_plan(&app, EnginePlan::Bundled(spec), &HttpConnect, &client, stop).await }
    });

    // No account: slskd answers but never signs in.
    let mut engine = app.watch_engine();
    timeout(
        GUARD,
        engine.wait_for(|state| matches!(state, EngineState::NotSignedIn { .. })),
    )
    .await
    .unwrap()
    .unwrap();
    let group: u32 = std::fs::read_to_string(&pid_file)
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert!(group_alive(group));

    let addresses = listening(group);
    let api = format!("127.0.0.1:{}", ports.http);
    assert!(addresses.contains(&api), "{addresses:?}");
    let soulseek = format!(":{}", ports.listen);
    for address in &addresses {
        assert!(
            *address == api || address.ends_with(&soulseek),
            "{address} listens beyond loopback: {addresses:?}"
        );
    }

    stop.cancel();
    timeout(GUARD, run).await.unwrap().unwrap();
    assert!(!group_alive(group), "slskd outlived the app's stop");
    assert!(port_free(ports.http));
    assert_eq!(app.engine_state(), EngineState::Stopped);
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
    let problem = SidecarProblem::from(error);
    assert!(
        matches!(&problem, SidecarProblem::FoldersRefused(lines)
            if lines.len() == 1 && lines[0].starts_with("The Downloads field") && lines[0].contains("missing")),
        "{problem:?}"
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
