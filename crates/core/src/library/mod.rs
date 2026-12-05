//! Library filesystem layout and safe names (P10). Filing jobs use these pure helpers; I/O lives behind fakes in tests.

pub mod artwork;
pub mod audit;
pub mod cover;
pub mod delete_log;
mod disk_guard;
mod ffmpeg;
mod filing;
mod fs;
pub(crate) mod guard;
pub mod health_scan;
mod local_file;
mod orphan_adopt;
mod path;
mod probe;
pub mod rename_log;
pub mod report;
mod space;
mod tags;
mod tags_writer;
mod target;
pub mod tools;
pub mod track_title;
pub mod tracklist_check;

pub use disk_guard::{
    DiskSpaceReport, DiskSpaceShort, format_gb, read_disk_space, require_free_space,
};
pub use ffmpeg::set_bundled_ffmpeg;
pub use filing::file_into_library_for_transfer;
pub use fs::{
    LibraryError, LibraryFs, SharedLibraryFs, StdLibraryFs, base_name, staging_path,
    write_text_file,
};
pub use local_file::LocalFileError;
pub use orphan_adopt::{OrphanAdoptError, OrphanAdoptOutcome};
pub use path::{
    clean_file_name, library_track_file_name, pick_album_folder, safe_path_segment,
    unique_file_name,
};
pub use probe::{AudioTruth, read_audio};
pub use space::{
    GB_BYTES, SharedVolumeSpace, StdVolumeSpace, UnknownVolumeSpace, VolumeBytes, VolumeSpace,
    default_volume_space,
};
pub use tags::{
    NoopTagWriter, SharedTagWriter, TagPatch, TagWriter, genre_label, is_tag_empty, patch_for_track,
};
pub use tags_writer::FileTagWriter;
pub use target::{cleaned_remote_base, target_for_track};
