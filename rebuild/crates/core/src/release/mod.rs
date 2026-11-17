//! Release persistence and `handle`: the aggregate in and out of `SQLite`, the only write path for release
//! state, and the per-release rollup for lists.

mod columns;
mod handle;
mod store;
mod summary;

pub use handle::HandleError;
pub use store::{load_release, save_release};
pub use summary::{
    HistoryEntry, ReleaseDetail, ReleaseSummary, get_release, history, list_summaries,
};
