//! Shared disk-space gate for transfer jobs.

use std::time::Duration;

use crate::jobs::JobError;
use crate::settings::{DiskSpace, Folders};

use super::disk_guard::{DiskSpaceShort, require_free_space};
use super::space::VolumeSpace;

#[derive(Debug, thiserror::Error)]
#[error("library folders are not configured")]
pub(crate) struct NoFolders;

pub(crate) fn guard_disk(
    guard: DiskSpace,
    folders: Option<&Folders>,
    space: &dyn VolumeSpace,
) -> Result<(), JobError> {
    let Some(folders) = folders else {
        return Err(JobError::permanent(NoFolders));
    };
    require_free_space(guard, folders, space).map_err(|DiskSpaceShort| {
        #[expect(
            clippy::duration_suboptimal_units,
            reason = "disk guard retries every sixty seconds"
        )]
        let retry = Duration::from_secs(60);
        JobError::retry(retry, DiskSpaceShort)
    })
}
