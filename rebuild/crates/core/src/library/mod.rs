//! Library filesystem layout and safe names (P10). Filing jobs use these pure helpers; I/O lives behind fakes in tests.

mod path;

pub use path::{clean_file_name, pick_album_folder, safe_path_segment, unique_file_name};
