//! Release persistence: the aggregate in and out of `SQLite`, and the per-release rollup for lists.

mod columns;
mod store;
mod summary;

pub use store::{load_release, save_release};
pub use summary::{ReleaseSummary, list_summaries};
