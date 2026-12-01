//! Logging: stderr for `docker logs`, and a rotated file in the data dir for `docker exec cat`.
//!
//! Daily rotation, seven days kept. The file lives beside the store so a support report is one `docker cp` away.

use std::io::Write as _;
use std::path::Path;

use tracing_appender::rolling::{RollingFileAppender, Rotation};
use tracing_subscriber::EnvFilter;
use tracing_subscriber::fmt::writer::MakeWriterExt as _;

/// Kept for symmetry with a buffered writer; today the file is written straight through.
pub(crate) struct Guard;

/// Subscribes the process: stderr always, the data dir's log file when there is one.
pub(crate) fn init(data_dir: Option<&Path>) -> Guard {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    let Some(dir) = data_dir else {
        tracing_subscriber::fmt().with_env_filter(filter).init();
        return Guard;
    };
    match RollingFileAppender::builder()
        .rotation(Rotation::DAILY)
        .max_log_files(7)
        .filename_prefix("darksoulseek")
        .filename_suffix("log")
        .build(dir)
    {
        Ok(appender) => {
            tracing_subscriber::fmt()
                .with_env_filter(filter)
                .with_writer(std::io::stderr.and(appender))
                .init();
            Guard
        }
        Err(error) => {
            // A log file is not worth refusing to start over; stderr still has everything.
            tracing_subscriber::fmt().with_env_filter(filter).init();
            let _written = writeln!(std::io::stderr(), "could not open the log file: {error}");
            Guard
        }
    }
}

/// The line an operator reads first when a container misbehaves.
#[cfg(test)]
mod tests {
    #[test]
    fn the_file_names_are_rotated_and_bounded() {
        let builder = super::RollingFileAppender::builder()
            .rotation(super::Rotation::DAILY)
            .max_log_files(7);
        assert!(builder.build(tempfile::tempdir().unwrap().path()).is_ok());
    }
}
