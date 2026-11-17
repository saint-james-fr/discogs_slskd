//! Application core: the store, `handle`, jobs and the ports to the outside world.

mod app;
pub mod clock;
pub mod jobs;
pub mod release;
pub mod store;

pub use app::{App, Notice};
