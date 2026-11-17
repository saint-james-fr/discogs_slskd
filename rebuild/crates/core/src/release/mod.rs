//! Release persistence and `handle`: the aggregate in and out of `SQLite`, the only write path for release
//! state, and the per-release rollup for lists.

mod columns;
mod handle;
pub(crate) mod store;
mod summary;

pub(crate) use handle::Committed;
pub use handle::HandleError;
pub use summary::{
    HistoryEntry, ReleaseDetail, ReleaseSummary, get_release, history, list_summaries,
};
