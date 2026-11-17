//! Whether slskd's API answers. The slskd adapter takes this over once it exists.

use std::io;
use std::time::Duration;

use reqwest::{Client, StatusCode};

const PROBE_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug)]
pub(super) struct Probe {
    client: Client,
    url: String,
    api_key: String,
}

impl Probe {
    pub(super) fn new(port: u16, api_key: &str) -> io::Result<Self> {
        // Fails only if a provider is already installed, which is just as good.
        drop(rustls::crypto::ring::default_provider().install_default());
        #[expect(
            clippy::disallowed_methods,
            reason = "the engine probes the slskd it started, on loopback"
        )]
        let client = Client::builder()
            .no_proxy()
            .timeout(PROBE_TIMEOUT)
            .build()
            .map_err(io::Error::other)?;
        Ok(Self {
            client,
            url: format!("http://127.0.0.1:{port}/api/v0/server"),
            api_key: api_key.to_owned(),
        })
    }

    pub(super) async fn answers(&self) -> bool {
        self.client
            .get(&self.url)
            .header("X-API-Key", &self.api_key)
            .send()
            .await
            .is_ok_and(|response| response.status() == StatusCode::OK)
    }
}
