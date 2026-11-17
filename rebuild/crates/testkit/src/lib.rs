//! Scenario harness: the real core (`handle`, jobs, `SQLite`) with every out-of-process system faked, driven step
//! by step. Used by `crates/core/tests/scenarios` and by `just scratch`.
#![expect(
    clippy::expect_used,
    reason = "a harness step that can't run fails the scenario"
)]

mod fixtures;
mod timeline;
mod world;

pub use fixtures::release;
pub use world::{PendingPorts, User, World};
