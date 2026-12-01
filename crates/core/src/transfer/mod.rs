//! Transfer jobs: queue on slskd and file completed downloads (M3-U4).

pub(crate) mod batch_404;
mod file;
mod monitor;
mod request;
pub mod speed;

pub use file::run_file_track;
pub(crate) use monitor::MonitorMemory;
pub use monitor::{POLL_INTERVAL, tick};
pub use request::run_request_transfer;

use domain::TransferId;

/// The slskd destination folder for one transfer, derived from its id. The enqueue names it and the filing job looks
/// in it, so the completed file is found where slskd wrote it without a round trip through the store. A transfer id
/// is "release:position"; the colon becomes a double dash so "1-1:1" and "1:1-1" cannot meet in one folder.
#[must_use]
pub fn staging_dir(transfer: &TransferId) -> String {
    let mut safe = String::with_capacity(transfer.0.len() + 8);
    for character in transfer.0.chars() {
        match character {
            ':' => safe.push_str("--"),
            other if other.is_ascii_alphanumeric() => safe.push(other),
            _ => safe.push('-'),
        }
    }
    format!("rebuild-{safe}")
}

#[cfg(test)]
mod tests {
    use super::staging_dir;
    use domain::TransferId;

    #[test]
    fn staging_folders_are_filesystem_safe_and_distinct() {
        assert_eq!(staging_dir(&TransferId("1:1".into())), "rebuild-1--1");
        assert_eq!(
            staging_dir(&TransferId("2875:A1".into())),
            "rebuild-2875--A1"
        );
        assert_ne!(
            staging_dir(&TransferId("1-1:1".into())),
            staging_dir(&TransferId("1:1-1".into())),
            "a disc-track position and a track position cannot share a folder"
        );
    }
}
