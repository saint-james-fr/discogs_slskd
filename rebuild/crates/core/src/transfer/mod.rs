//! Transfer jobs: queue on slskd and file completed downloads (M3-U4).

mod file;
mod request;

pub use file::run_file_track;
pub use request::run_request_transfer;
