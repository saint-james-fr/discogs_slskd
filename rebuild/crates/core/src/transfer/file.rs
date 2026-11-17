use std::time::Duration;

use domain::{FileId, Input, JobPayload};

use crate::App;
use crate::jobs::{ClaimedJob, JobError};
use crate::library::guard::guard_disk;
use crate::library::{LibraryFs, TagWriter, VolumeSpace, file_into_library_for_transfer};
use crate::release::store::{load_release, next_file_id};
use crate::settings::read_settings;
use crate::store::StoreError;
use crate::volumes::Volumes;

const VOLUME_RETRY: Duration = Duration::from_secs(30);

#[derive(Debug, thiserror::Error)]
#[error("library folders are unreadable")]
struct VolumeOffline;

#[derive(Debug, thiserror::Error)]
#[error("release {0:?} not found")]
struct UnknownRelease(domain::ReleaseId);

#[derive(Debug, thiserror::Error)]
#[error("folders are not configured")]
struct NoFolders;

pub async fn run_file_track(
    app: &App,
    volumes: &dyn Volumes,
    volume_space: &dyn VolumeSpace,
    library: &dyn LibraryFs,
    tagger: &dyn TagWriter,
    job: &ClaimedJob,
    payload: &JobPayload,
) -> Result<(), JobError> {
    if !volumes.readable() {
        return Err(JobError::retry(VOLUME_RETRY, VolumeOffline));
    }
    let JobPayload::FileTrack {
        release,
        transfer,
        position,
        remote_path,
    } = payload
    else {
        return Err(JobError::permanent("wrong payload"));
    };

    let release_id = *release;
    let transfer_id = transfer.clone();
    let remote_path = remote_path.clone();
    let position = position.clone();

    let (release_row, folders, disk_space) = app
        .read(move |conn| {
            let release_row = load_release(conn, release_id)?;
            let settings = read_settings(conn)?;
            Ok::<_, StoreError>((release_row, settings.folders, settings.disk_space))
        })
        .await
        .map_err(store_to_job)?;

    guard_disk(disk_space, folders.as_ref(), volume_space)?;

    let release_row = release_row.ok_or_else(|| JobError::permanent(UnknownRelease(release_id)))?;
    let folders = folders.ok_or_else(|| JobError::permanent(NoFolders))?;

    file_into_library_for_transfer(
        library,
        tagger,
        &folders,
        &release_row,
        release_id,
        &transfer_id,
        &position,
        &remote_path,
        false,
    )
    .map_err(|error| JobError::retry(STORE_RETRY, error))?;

    let file: FileId = app.read(next_file_id).await.map_err(store_to_job)?;
    app.handle(
        release_id,
        Input::TrackFiled {
            transfer: transfer_id,
            position,
            file,
        },
        job.origin,
    )
    .await?;
    Ok(())
}

const STORE_RETRY: Duration = Duration::from_secs(30);

fn store_to_job(error: StoreError) -> JobError {
    JobError::retry(STORE_RETRY, error)
}
