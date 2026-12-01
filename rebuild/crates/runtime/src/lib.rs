//! What a shell hands the command layer, and the loops both shells run.
//!
//! This crate exists so the desktop app and the daemon share one composition: the same paths, the same job runner,
//! the same notice bridge. Nothing here knows about Tauri, and nothing here opens a window.

pub mod loops;
pub mod notices;
pub mod paths;
pub mod posture;
pub mod secrets;

pub use loops::{Task, run_auto, run_jobs, run_transfer_monitor, supervise};
pub use notices::{Sink, forward};
pub use paths::{LOG_FILE, Paths};
pub use posture::Posture;
