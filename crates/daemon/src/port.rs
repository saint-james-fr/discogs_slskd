//! The daemon's answer to "can peers reach my port?".
//!
//! Same ifconfig.co probe as the desktop app. Soulseek is IPv4; the listen port must be published
//! on the host and forwarded on the router for the answer to be yes.

use std::future::Future;
use std::pin::Pin;

use dss_core::engine::{PortCheck, PortProbe};
use tracing::warn;

#[derive(Debug)]
pub(crate) struct CheckedPort(Option<PortProbe>);

impl CheckedPort {
    pub(crate) fn new() -> Self {
        Self(
            PortProbe::production()
                .inspect_err(|failure| warn!(%failure, "the port check is unavailable"))
                .ok(),
        )
    }
}

impl dss_api::Ports for CheckedPort {
    fn check<'a>(&'a self, port: u16) -> Pin<Box<dyn Future<Output = PortCheck> + Send + 'a>> {
        Box::pin(async move {
            match &self.0 {
                Some(probe) => probe.check(port).await,
                None => PortCheck {
                    reachable: false,
                    detail: "The port check could not be set up in this build.".to_owned(),
                },
            }
        })
    }
}
