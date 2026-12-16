//! Release persistence and `handle`: the aggregate in and out of `SQLite`, the only write path for release
//! state, and the per-release rollup for lists.

pub(crate) mod columns;
pub(crate) mod compact;
mod handle;
pub(crate) mod list;
mod needs_you;
mod palette;
pub mod repair;
mod sources;
pub(crate) mod store;
mod summary;

pub use compact::{Compacted, compact_release, releases_with_old_entries};
pub(crate) use handle::Committed;
pub use handle::HandleError;
pub use list::{
    AsciiUpper, Decade, Facets, Letter, ListPage, ListQuery, SortKey,
    active_downloading_release_count, list_releases,
};
pub(crate) use needs_you::update as needs_you_update;
pub use needs_you::{
    NeedsYouCounts, NeedsYouEntry, Snapshot as NeedsYouSnapshot, counts as needs_you_counts,
    needs_you, snapshot as needs_you_snapshot,
};
pub use palette::{Hit, palette};
#[cfg(any(debug_assertions, feature = "testing"))]
pub use summary::list_summaries;
pub use summary::{
    ActiveTransfer, ActiveTransferLine, Candidate, HistoryEntry, ReleaseDetail, ReleaseSummary,
    SearchActivity, get_release, history, list_active_transfer_lines,
};
