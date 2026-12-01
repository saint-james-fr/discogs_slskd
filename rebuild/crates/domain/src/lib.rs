//! Release aggregate and the pure `decide` function. No I/O, no async, no clock.

mod acquire;
pub mod auto_plan;
#[cfg(any(test, feature = "testing"))]
mod builder;
mod decide;
mod decision;
mod hunting;
mod input;
pub mod lookup;
mod moves_on;
mod needs_you;
mod next_action;
mod peer;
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

pub use acquire::{GapPlan, LeftOut, LeftOutReason, PlanPick, plan_gaps, plan_ranked};
pub use auto_plan::{Action, Facts, Paused as AutoPaused, Plan, Scoped, Stage};
#[cfg(any(test, feature = "testing"))]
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
    tracklist_of,
};
pub use moves_on::{DEFAULT_QUEUE_WAIT_MS, moves_on_at};
pub use needs_you::{Lane, LaneEntry, badge_count, lanes};
pub use next_action::{NextAction, NextActionKind, Phase, cannot_file, next_action};
pub use peer::{PeerFilters, PeerSignal};
pub use quality::QualityTier;
pub use release::{
    Catalog, FailureReason, HuntState, InvariantViolation, Release, Scope, Track, TrackHunt,
    TrackOutcome, Transfer, TransferState,
};
pub use retry::{TrackRetry, ladder as retry_ladder};
pub use rollup::{ReleaseStatus, Rollup};
pub use schedule::{LocalInstant, Schedule, Weekday, Zone};
pub use search_plan::{Rung, SearchPlan, plan_search, sources_from};
pub use source::{FoundBy, LastSearch, QueryMemory, Source, SourceFile};
pub use timeline::{AttemptKind, FULL_DETAIL_MS, Summary, TimelineRow, timeline};
pub use values::{DiscogsId, FileId, PeerName, Position, ReleaseId, Timestamp, TransferId};
