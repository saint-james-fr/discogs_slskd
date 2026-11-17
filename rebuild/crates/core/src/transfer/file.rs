use std::time::Duration;

use domain::{FileId, Input, JobPayload};

use crate::App;
use crate::jobs::{ClaimedJob, JobError};
use crate::release::store::next_file_id;
use crate::store::StoreError;
use crate::volumes::Volumes;

const VOLUME_RETRY: Duration = Duration::from_secs(30);

#[derive(Debug, thiserror::Error)]
#[error("library folders are unreadable")]
struct VolumeOffline;

pub async fn run_file_track(
    app: &App,
    volumes: &dyn Volumes,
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
        remote_path: _,
    } = payload
    else {
        return Err(JobError::permanent("wrong payload"));
    };
    let file: FileId = app.read(next_file_id).await.map_err(store_to_job)?;
    app.handle(
        *release,
        Input::TrackFiled {
            transfer: transfer.clone(),
            position: position.clone(),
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
