//! Release persistence and `handle`: the aggregate in and out of `SQLite`, the only write path for release
//! state, and the per-release rollup for lists.

pub(crate) mod columns;
pub(crate) mod compact;
mod handle;
pub(crate) mod list;
mod needs_you;
mod palette;
mod sources;
pub(crate) mod store;
mod summary;

pub use compact::{Compacted, compact_release, releases_with_old_entries};
pub(crate) use handle::Committed;
pub use handle::HandleError;
pub use list::{
    AsciiUpper, Decade, Facets, Letter, ListPage, ListQuery, RecentManual, SortKey, list_releases,
    recent_manual,
};
pub use needs_you::{NeedsYouCounts, NeedsYouEntry, counts as needs_you_counts, needs_you};
pub use palette::{Hit, palette};
#[cfg(feature = "testing")]
pub use summary::list_summaries;
pub use summary::{
    ActiveTransfer, Candidate, HistoryEntry, ReleaseDetail, ReleaseSummary, SearchActivity,
    get_release, history,
};
