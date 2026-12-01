//! Whether peers can reach the Soulseek listen port from the internet. Port forwarding is the one setup step
//! no wizard can do (it lives in the router), so the app checks it from outside with ifconfig.co.

use std::net::{IpAddr, Ipv4Addr};
use std::time::Duration;

use reqwest::{Client, Url};
use serde::Deserialize;

/// ifconfig.co answers in milliseconds; this is patience for a starved machine, not for the service. It must stay
/// comfortably above a cold request (the first one in a process costs seconds of DNS and TLS setup on a busy
/// laptop), or a healthy mock server times out and the test asserts on the "no answer" branch instead of its own.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
const IFCONFIG: &str = "https://ifconfig.co/";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PortCheck {
    pub reachable: bool,
    pub detail: String,
}

/// Asks an echo service to connect back to a port. Over IPv4 only: Soulseek is IPv4, and a service reached
/// over IPv6 would test the IPv6 address and call a working IPv4 forward closed.
#[derive(Debug)]
pub struct PortProbe {
    client: Client,
    base: Url,
}

#[derive(Debug, thiserror::Error)]
#[error("could not set up the port check: {0}")]
pub struct PortProbeError(String);

#[derive(Debug, Deserialize)]
struct Answer {
    #[serde(default)]
    reachable: Reachable,
    #[serde(default)]
    ip: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(untagged)]
enum Reachable {
    Flag(bool),
    Text(String),
    #[default]
    Unknown,
}

impl Reachable {
    fn yes(&self) -> bool {
        match self {
            Self::Flag(flag) => *flag,
            Self::Text(text) => text == "true",
            Self::Unknown => false,
        }
    }
}

impl PortProbe {
    pub fn production() -> Result<Self, PortProbeError> {
        Self::new(Url::parse(IFCONFIG).map_err(|error| PortProbeError(error.to_string()))?)
    }

    /// `base` answers `GET {base}port/{port}` with ifconfig.co's JSON.
    pub fn new(base: Url) -> Result<Self, PortProbeError> {
        // The process-start install (`core::crypto`), called here so a client built before it is never left
        // without a provider — that reads as `Unreachable` on every request.
        crate::crypto::install_crypto_provider();
        #[expect(
            clippy::disallowed_methods,
            reason = "the port check asks one echo service about the listen port"
        )]
        let client = Client::builder()
            .tls_backend_rustls()
            .local_address(IpAddr::V4(Ipv4Addr::UNSPECIFIED))
            .timeout(PROBE_TIMEOUT)
            .build()
            .map_err(|error| PortProbeError(error.to_string()))?;
        Ok(Self { client, base })
    }

    pub async fn check(&self, port: u16) -> PortCheck {
        let Ok(url) = self.base.join(&format!("port/{port}")) else {
            return could_not_check();
        };
        let Ok(response) = self
            .client
            .get(url)
            .header(reqwest::header::ACCEPT, "application/json")
            .send()
            .await
        else {
            return could_not_check();
        };
        if !response.status().is_success() {
            return PortCheck {
                reachable: false,
                detail: "The port check did not finish. Press Check again in a moment.".to_owned(),
            };
        }
        let Ok(body) = response.bytes().await else {
            return could_not_check();
        };
        match serde_json::from_slice::<Answer>(&body) {
            Ok(answer) => verdict(port, &answer),
            Err(_) => could_not_check(),
        }
    }
}

fn verdict(port: u16, answer: &Answer) -> PortCheck {
    if answer.reachable.yes() {
        return PortCheck {
            reachable: true,
            detail: format!("Your computer is reachable on port {port} from the internet (IPv4)."),
        };
    }
    let detail = match answer.ip.as_deref().map(str::trim) {
        Some(ip) if !ip.is_empty() => format!(
            "TCP {port} is not reachable on your public IPv4 address ({ip}). If you already forwarded the port, \
             check that this address matches your router's WAN address and that Soulseek is running."
        ),
        Some(_) | None => {
            "Not reachable from outside on IPv4 yet. That is normal until your router forwards \
                           the port; the steps below are the whole job."
                .to_owned()
        }
    };
    PortCheck {
        reachable: false,
        detail,
    }
}

fn could_not_check() -> PortCheck {
    PortCheck {
        reachable: false,
        detail:
            "Could not run the port check. Check your internet connection, then press Check again."
                .to_owned(),
    }
}
