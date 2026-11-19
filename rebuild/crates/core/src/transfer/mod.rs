//! Transfer jobs: queue on slskd and file completed downloads (M3-U4).

pub(crate) mod batch_404;
mod file;
mod monitor;
mod request;
pub mod speed;

pub use file::run_file_track;
pub use monitor::{POLL_INTERVAL, tick};
pub use request::run_request_transfer;
