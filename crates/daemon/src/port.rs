//! The daemon's answer to "can peers reach my port?".
//!
//! The desktop app probes ifconfig.co for it. A server has a public port, so the same probe makes sense here — but
//! until it is wired, this says so rather than pretending the port is closed.

use std::future::Future;
use std::pin::Pin;

use dss_core::engine::PortCheck;

#[derive(Debug)]
pub(crate) struct UncheckedPort;

impl dss_api::Ports for UncheckedPort {
    fn check<'a>(&'a self, _port: u16) -> Pin<Box<dyn Future<Output = PortCheck> + Send + 'a>> {
        Box::pin(async {
            PortCheck {
                reachable: false,
                detail: "The daemon does not probe the inbound port yet.".to_owned(),
            }
        })
    }
}
