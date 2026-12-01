//! Scenario harness: the real core (`handle`, jobs, `SQLite`) with every out-of-process system faked, driven step
//! by step. Used by `crates/core/tests/scenarios` and by `just scratch`.
#![expect(
    clippy::expect_used,
    reason = "a harness step that can't run fails the scenario"
)]

pub mod corpus;
mod fakes;
mod fixtures;
mod library;
mod peer_control;
mod slskd;
mod tagger;
mod timeline;
mod user;
mod world;

pub use fakes::{
    DISCOGS_TOKEN, DISCOGS_USER, FakeDiscogs, MemorySecrets, Recorded, SOULSEEK_PASSWORD,
    SOULSEEK_USER,
};
pub use fixtures::{DiscogsRelease, release, release_tracks, release_tracks_with_durations};
pub use library::FakeLibraryFs;
pub use peer_control::{PEER_CONTROL_ADDR, peer_control, serve_peer_control};
pub use slskd::{FakeConnect, FakePeer, FakeSlskd};
pub use tagger::FakeTagger;
pub use world::{User, World};
