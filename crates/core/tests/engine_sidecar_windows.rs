//! The real slskd under the Windows job object. Ignored: the release workflow stages `dist/sidecar/slskd.exe`
//! and runs this once per ship; `just check` never starts a real engine.
#![cfg(all(test, windows))]
#![expect(
    clippy::disallowed_methods,
    reason = "this suite watches the real sidecar and hands it folders"
)]

use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::time::Duration;

use dss_core::clock::{Clock, SystemClock};
use dss_core::engine::{Ports, Sidecar, SidecarSpec};
use tempfile::TempDir;
use tokio::time::timeout;

const GUARD: Duration = Duration::from_secs(90);

fn binary() -> PathBuf {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../dist/sidecar/slskd.exe");
    assert!(
        path.exists(),
        "{} is missing: run scripts/stage-sidecar.sh x86_64-pc-windows-msvc",
        path.display()
    );
    path
}

fn free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .and_then(|listener| listener.local_addr())
        .map_or(0, |address| address.port())
}

fn port_open(port: u16) -> bool {
    TcpStream::connect_timeout(
        &format!("127.0.0.1:{port}").parse().unwrap(),
        Duration::from_millis(250),
    )
    .is_ok()
}

fn spec(dir: &Path) -> SidecarSpec {
    for folder in ["downloads", "incomplete"] {
        std::fs::create_dir_all(dir.join(folder)).ok();
    }
    SidecarSpec {
        binary: binary(),
        app_dir: dir.join("slskd"),
        downloads: dir.join("downloads"),
        incomplete: dir.join("incomplete"),
        ports: Ports {
            http: free_port(),
            https: free_port(),
            listen: free_port(),
        },
        api_key: "engine-test-key-0123456789abcdef0123456789".to_owned(),
        account: None,
        parent: std::process::id(),
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "starts the real slskd.exe: release workflow only"]
async fn starts_and_stops_without_leaving_slskd_running() {
    let dir = TempDir::new().unwrap();
    let spec = spec(dir.path());

    let sidecar = timeout(GUARD, Sidecar::start(&spec, &SystemClock))
        .await
        .unwrap()
        .unwrap();
    assert!(port_open(spec.ports.http), "slskd is not listening");

    sidecar.stop(&SystemClock).await;

    let clock = SystemClock;
    let deadline = clock.now().plus(Duration::from_secs(10));
    while port_open(spec.ports.http) && clock.now() < deadline {
        clock
            .sleep_until(clock.now().plus(Duration::from_millis(100)))
            .await;
    }
    assert!(!port_open(spec.ports.http), "slskd survived the stop");
}
