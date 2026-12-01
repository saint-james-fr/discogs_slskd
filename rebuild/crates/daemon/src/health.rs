//! `darksoulseekd health`: asks the running daemon's own `/healthz`, for a container healthcheck that needs no curl.

use std::io::{Read as _, Write as _};
use std::net::{SocketAddr, TcpStream, ToSocketAddrs as _};
use std::path::Path;
use std::time::Duration;

const TIMEOUT: Duration = Duration::from_secs(2);

/// Where the daemon said it listens, from its own state file. Falls back to the default address when a stale file
/// names an unspecified one: connecting to `0.0.0.0` is not portable, connecting to the loopback is.
pub(crate) fn address(data_dir: &Path) -> anyhow::Result<SocketAddr> {
    #[derive(serde::Deserialize)]
    struct State {
        bind: SocketAddr,
    }

    let path = data_dir.join("daemon.json");
    let body = std::fs::read_to_string(&path).map_err(|error| {
        anyhow::anyhow!(
            "no daemon state at {}: {error}. Is the daemon running?",
            path.display()
        )
    })?;
    let state: State = serde_json::from_str(&body)?;
    let mut bind = state.bind;
    if bind.ip().is_unspecified() {
        bind.set_ip(match bind {
            SocketAddr::V4(_) => std::net::Ipv4Addr::LOCALHOST.into(),
            SocketAddr::V6(_) => std::net::Ipv6Addr::LOCALHOST.into(),
        });
    }
    Ok(bind)
}

/// Fails with the daemon's answer when it is not green.
pub(crate) fn check(data_dir: &Path) -> anyhow::Result<String> {
    let bind = address(data_dir)?;
    let mut addresses = bind
        .to_socket_addrs()
        .map_err(|error| anyhow::anyhow!("`{bind}` does not resolve: {error}"))?;
    let address = addresses
        .next()
        .ok_or_else(|| anyhow::anyhow!("`{bind}` has no address"))?;
    let mut stream = TcpStream::connect_timeout(&address, TIMEOUT)
        .map_err(|error| anyhow::anyhow!("the daemon at {bind} is not answering: {error}"))?;
    stream.set_read_timeout(Some(TIMEOUT))?;
    stream.set_write_timeout(Some(TIMEOUT))?;
    write!(
        stream,
        "GET /healthz HTTP/1.1\r\nHost: {bind}\r\nConnection: close\r\n\r\n"
    )?;
    let mut response = String::new();
    // A reset after the status line is still an answer; one before it is not.
    match stream.read_to_string(&mut response) {
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => {}
        Err(error) => return Err(error.into()),
    }
    let status = response.lines().next().unwrap_or("no answer");
    anyhow::ensure!(
        status.starts_with("HTTP/1.1 200"),
        "the daemon at {bind} is not healthy: {status}"
    );
    Ok(bind.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::BufRead as _;
    use std::net::TcpListener;

    #[expect(
        clippy::disallowed_methods,
        reason = "the test writes the state file a running daemon would"
    )]
    fn answering(data_dir: &Path, status: &'static str) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let bind = listener.local_addr().unwrap();
        std::fs::write(
            data_dir.join("daemon.json"),
            format!("{{\"pid\":1,\"bind\":\"{bind}\",\"version\":\"test\"}}"),
        )
        .unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            // Read the whole request before answering: closing on unread input would reset the connection.
            {
                let mut reader = std::io::BufReader::new(&mut stream);
                let mut line = String::new();
                loop {
                    line.clear();
                    if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                        break;
                    }
                }
            }
            stream
                .write_all(format!("HTTP/1.1 {status}\r\nconnection: close\r\n\r\n").as_bytes())
                .unwrap();
        });
    }

    #[test]
    fn a_green_daemon_passes() {
        let dir = tempfile::tempdir().unwrap();
        answering(dir.path(), "200 OK");
        let outcome = check(dir.path());
        assert!(outcome.is_ok(), "{outcome:?}");
    }

    #[test]
    fn a_refusing_daemon_fails() {
        let dir = tempfile::tempdir().unwrap();
        answering(dir.path(), "503 Service Unavailable");
        let refused = check(dir.path()).expect_err("not healthy");
        assert!(refused.to_string().contains("503"), "{refused}");
    }

    #[test]
    fn no_state_file_means_no_running_daemon() {
        let dir = tempfile::tempdir().unwrap();
        let refused = check(dir.path()).expect_err("no daemon");
        assert!(refused.to_string().contains("no daemon state"), "{refused}");
    }

    #[test]
    fn an_unspecified_bind_is_checked_on_the_loopback() {
        let dir = tempfile::tempdir().unwrap();
        answering(dir.path(), "200 OK");
        let bind = address(dir.path()).unwrap();
        assert_eq!(
            bind.ip(),
            std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST)
        );
    }
}
