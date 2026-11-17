use domain::{Input, JobPayload};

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
