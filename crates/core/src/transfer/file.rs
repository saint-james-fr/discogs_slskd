use std::time::Duration;

use domain::{FileId, Input, JobPayload};

use crate::App;
use crate::jobs::{ClaimedJob, JobError};
use crate::library::guard::guard_disk;
use crate::library::{
    LibraryError, LibraryFs, TagWriter, VolumeSpace, file_into_library_for_transfer,
};
use crate::release::store::{claimed_library_folders, load_release, next_file_id};
use crate::settings::read_settings;
use crate::store::StoreError;
use crate::volumes::{VolumeOffline, Volumes, folders_listable};

const VOLUME_RETRY: Duration = Duration::from_secs(30);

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

    let (release_row, folders, disk_space, claimed) = app
        .read(move |conn| {
            let release_row = load_release(conn, release_id)?;
            let settings = read_settings(conn)?;
            let claimed = claimed_library_folders(conn, release_id)?;
            Ok::<_, StoreError>((release_row, settings.folders, settings.disk_space, claimed))
        })
        .await
        .map_err(store_to_job)?;

    let release_row = release_row.ok_or_else(|| JobError::permanent(UnknownRelease(release_id)))?;
    let folders = folders.ok_or_else(|| JobError::permanent(NoFolders))?;

    if !volumes.readable() || !folders_listable(&folders) {
        return Err(JobError::retry(VOLUME_RETRY, VolumeOffline));
    }

    guard_disk(disk_space, Some(&folders), volume_space)?;

    // S2: a file whose bytes contradict the track is not filed. The transfer is failed with `SizeCheckFailed`, which
    // `decide` turns into a failover to the next source — the same outcome slskd's own verdict on a bad file produces,
    // so the peer is marked and the release moves on rather than retrying the same wrong bytes.
    let filed = file_into_library_for_transfer(
        library,
        tagger,
        &folders,
        &release_row,
        release_id,
        &transfer_id,
        &position,
        &remote_path,
        false,
        &claimed,
    );
    let target = match filed {
        Ok(target) => target,
        Err(LibraryError::SizeCheckFailed) => {
            app.handle(
                release_id,
                Input::TransferObserved {
                    transfer: transfer_id,
                    state: domain::TransferState::Failed(domain::FailureReason::SizeCheckFailed),
                },
                job.origin,
            )
            .await?;
            // The decision failed the track over; this job is done either way.
            return Ok(());
        }
        // The bytes arrived but the library cannot read them: the tagger could not parse or repair the container.
        // That is the source's file, not a transient write, so the track fails over instead of being downloaded
        // again — the same outcome a size contradiction gets.
        Err(LibraryError::Io(error)) if error.kind() == std::io::ErrorKind::InvalidData => {
            app.handle(
                release_id,
                Input::TransferObserved {
                    transfer: transfer_id,
                    state: domain::TransferState::Failed(domain::FailureReason::FileUnusable),
                },
                job.origin,
            )
            .await?;
            return Ok(());
        }
        Err(other) => return Err(JobError::retry(STORE_RETRY, other)),
    };

    let album_folder = target
        .parent()
        .map(|path| path.to_string_lossy().into_owned())
        .ok_or_else(|| JobError::permanent("file path has no parent"))?;
    let library_path = target.to_string_lossy().into_owned();

    let file: FileId = app.read(next_file_id).await.map_err(store_to_job)?;
    app.handle(
        release_id,
        Input::TrackFiled {
            transfer: transfer_id,
            position,
            file,
            album_folder,
            path: library_path,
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
