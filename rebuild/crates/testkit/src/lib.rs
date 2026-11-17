//! Scenario harness: the real core (`handle`, jobs, `SQLite`) with every out-of-process system faked, driven step
//! by step. Used by `crates/core/tests/scenarios` and by `just scratch`.
#![expect(
    clippy::expect_used,
    reason = "a harness step that can't run fails the scenario"
)]

mod fakes;
mod fixtures;
mod slskd;
mod timeline;
mod world;

pub use fakes::{
    DISCOGS_TOKEN, DISCOGS_USER, FakeDiscogs, MemorySecrets, Recorded, RecordedEngine,
};
pub use fixtures::{DiscogsRelease, release};
pub use slskd::{FakePeer, FakeSlskd};
pub use world::{User, World};
