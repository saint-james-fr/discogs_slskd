//! Release aggregate and the pure `decide` function. No I/O, no async, no clock.

mod builder;
mod decide;
mod decision;
mod input;
mod release;
mod rollup;
mod values;

pub use builder::ReleaseBuilder;
pub use decide::decide;
pub use decision::{Context, Decision, History, JobPayload, Rejected};
pub use input::{Input, SyncedRelease, SyncedTrack};
pub use release::{
    FailureReason, HuntState, InvariantViolation, NeedsYou, Release, Scope, Track, TrackOutcome,
    Transfer, TransferState,
};
pub use rollup::{ReleaseStatus, Rollup};
pub use values::{DiscogsId, FileId, PeerName, Position, ReleaseId, Timestamp, TransferId};
