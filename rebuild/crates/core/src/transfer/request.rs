use domain::{Input, JobPayload, TransferState};

use crate::App;
use crate::jobs::{ClaimedJob, JobError};
use crate::slskd::Slskd;

pub async fn run_request_transfer<S: Slskd>(
    app: &App,
    slskd: &S,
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
    slskd.request_download(peer, remote_path).await?;
    app.handle(
        *release,
        Input::TransferObserved {
            transfer: transfer.clone(),
            state: TransferState::Completed,
        },
        job.origin,
    )
    .await?;
    Ok(())
}
