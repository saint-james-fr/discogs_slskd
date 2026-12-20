//! Release aggregate and the pure `decide` function. No I/O, no async, no clock.

mod acquire;
pub mod auto_plan;
#[cfg(any(test, debug_assertions, feature = "testing"))]
mod builder;
mod decide;
mod decision;
mod hunting;
mod input;
pub mod lookup;
mod moves_on;
mod needs_you;
mod peer;
mod primary_action;
mod quality;
mod release;
mod retry;
mod rollup;
pub mod schedule;
pub mod search;
mod search_plan;
mod source;
pub mod timeline;
mod values;

pub use acquire::{
    GapPlan, LeftOut, LeftOutReason, PlanPick, PlanTrackAvailability, plan_gaps, plan_ranked,
    plan_track_availability,
};
pub use auto_plan::{Action, Facts, Paused as AutoPaused, Plan, Scoped, Stage};
#[cfg(any(test, debug_assertions, feature = "testing"))]
pub use builder::{BuildError, ReleaseBuilder};
pub use decide::decide;
pub use decision::{
    Context, Decision, DownloadBlocked, History, JobPayload, MatchProblem, Rejected,
};
pub use hunting::MAX_SOURCES;
pub use input::{
    DiscogsMatch, FetchedRelease, FetchedTrack, FinishedSearch, Input, ListedRelease, MixPick,
    PickedFolder, SearchTarget,
};
pub use lookup::{
    CatalogLink, GuessTrack, Lookup, LookupMode, Suggestion, guess_credit, lookup, lookup_query,
    tracklist_of, tracklist_with_repair,
};
pub use moves_on::{DEFAULT_QUEUE_WAIT_MS, moves_on_at};
pub use needs_you::{Lane, LaneEntry, badge_count, lanes};
pub use peer::{PeerFilters, PeerSignal};
pub use primary_action::{PrimaryAction, PrimaryKind, primary_action};
pub use quality::QualityTier;
pub use release::{
    Catalog, FailureReason, HuntState, InvariantViolation, Release, Scope, Track, TrackHunt,
    TrackOutcome, Transfer, TransferState,
};
pub use retry::{TrackRetry, ladder as retry_ladder};
pub use rollup::{ReleaseStatus, Rollup, TrackProgress};
pub use schedule::{LocalInstant, Schedule, Weekday, Zone};
pub use search_plan::{Rung, SearchPlan, plan_search, sources_from};
pub use source::{
    FoundBy, LastSearch, QueryMemory, ShareFile, ShareKey, Source, SourceFile, share_key,
};
pub use timeline::{AttemptKind, FULL_DETAIL_MS, Summary, TimelineRow, timeline};
pub use values::{DiscogsId, FileId, PeerName, Position, ReleaseId, Timestamp, TransferId};
