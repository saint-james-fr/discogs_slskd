//! Application core: the store, `handle`, jobs and the ports to the outside world.

mod app;
pub mod auto_hunt;
pub mod clock;
pub mod collection;
pub mod connections;
pub mod crypto;
pub mod danger;
pub mod diagnostics;
pub mod doctor;
pub mod engine;
mod executor;
pub mod jobs;
pub mod legacy;
pub mod library;
pub mod lookup;
pub mod manual;
pub mod peers;
pub mod release;
pub mod retry;
pub mod schedule;
pub mod search;
pub mod secrets;
pub mod settings;
pub mod slskd;
pub mod stats;
pub mod store;
#[cfg(any(debug_assertions, feature = "testing"))]
pub mod testing;
pub mod transfer;
pub mod volumes;

pub use app::{App, Notice};
pub use executor::Executor;
