//! Application core: the store, `handle`, jobs and the ports to the outside world.

mod app;
pub mod clock;
pub mod collection;
mod executor;
pub mod jobs;
pub mod release;
pub mod secrets;
pub mod settings;
pub mod store;
#[cfg(feature = "testing")]
pub mod testing;

pub use app::{App, Notice};
pub use executor::{EngineJobs, Executor};
