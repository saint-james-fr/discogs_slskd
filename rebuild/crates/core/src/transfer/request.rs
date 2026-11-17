use domain::{Input, JobPayload};

use crate::App;
use crate::jobs::{ClaimedJob, JobError};
use crate::library::VolumeSpace;
use crate::library::guard::guard_disk;
use crate::settings::read_settings;
use crate::slskd::Slskd;
use crate::store::StoreError;
use crate::volumes::{VolumeOffline, Volumes, folders_listable};

const STORE_RETRY: std::time::Duration = std::time::Duration::from_secs(30);

pub async fn run_request_transfer<S: Slskd>(
    app: &App,
    slskd: &S,
    volumes: &dyn Volumes,
    volume_space: &dyn VolumeSpace,
    job: &ClaimedJob,
    payload: &JobPayload,
) -> Result<(), JobError> {
    let JobPayload::RequestTransfers {
        release,
        transfer,
        peer,
        remote_path,
    } = payload
    else {
        return Err(JobError::permanent("wrong payload"));
    };

    let settings = app.read(read_settings).await.map_err(store_to_job)?;
    let folders = settings
        .folders
        .as_ref()
        .ok_or_else(|| JobError::permanent(crate::library::guard::NoFolders))?;
    if !volumes.readable() || !folders_listable(folders) {
        return Err(JobError::retry(STORE_RETRY, VolumeOffline));
    }
    guard_disk(settings.disk_space, Some(folders), volume_space)?;

    let state = slskd.request_download(transfer, peer, remote_path).await?;
    app.handle(
        *release,
        Input::TransferObserved {
            transfer: transfer.clone(),
            state,
        },
        job.origin,
    )
    .await?;
    Ok(())
}

fn store_to_job(error: StoreError) -> JobError {
    JobError::retry(STORE_RETRY, error)
}
