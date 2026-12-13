//! A release or track search on slskd: walk the query ladder, wait for the answers, report them through
//! `handle`, and leave nothing behind in slskd.

use std::time::Duration;

use domain::search::{MatchRules, PeerAnswer};
use domain::{FinishedSearch, Input, Position, ReleaseId, SearchTarget, plan_search, sources_from};
use rusqlite::OptionalExtension;
use tracing::warn;

use crate::App;
use crate::jobs::{ClaimedJob, JobError};
use crate::release::HandleError;
use crate::release::store::load_release;
use crate::slskd::{SearchId, SearchRequest, Slskd, SlskdError};

/// How a search is run. The defaults are today's app's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SearchTuning {
    /// slskd ends a search once no answer came for this long.
    pub idle_timeout: Duration,
    /// slskd stops listening past this many peers. 100 dropped answers for common album names.
    pub response_limit: u32,
    pub file_limit: u32,
    /// How often slskd is asked whether a search finished.
    pub poll: Duration,
}

impl Default for SearchTuning {
    fn default() -> Self {
        Self {
            idle_timeout: Duration::from_secs(15),
            response_limit: 250,
            file_limit: 10_000,
            poll: Duration::from_secs(1),
        }
    }
}

impl SearchTuning {
    /// slskd queues a search for 5 to 15 s before its window starts and keeps it open a little past its idle
    /// timeout; past this the search is stopped and the answers it has are kept.
    fn deadline(&self) -> Duration {
        self.idle_timeout * 2 + Duration::from_secs(10)
    }
}

/// After a stop, slskd ends the search a moment later; its answers are complete only then.
const STOP_SETTLE: Duration = Duration::from_secs(5);
/// A search slskd ended in error lost its Soulseek connection on the way.
const ERRORED_RETRY: Duration = Duration::from_mins(1);

#[derive(Debug, thiserror::Error)]
#[error("Soulseek could not finish the search ({0})")]
struct SearchErrored(String);

/// The query ladder for one release or track. Later queries are tried only when no peer answered at all: a
/// long credit line narrows the peers, while answers that don't match say the release isn't shared.
pub(crate) async fn run_search(
    app: &App,
    slskd: &impl Slskd,
    tuning: SearchTuning,
    job: &ClaimedJob,
    release: ReleaseId,
    target: SearchTarget,
) -> Result<(), JobError> {
    let Some(loaded) = app.read(move |conn| load_release(conn, release)).await? else {
        return Err(JobError::permanent(HandleError::UnknownRelease(release)));
    };
    let Some(plan) = plan_search(&loaded, &target) else {
        return Ok(());
    };
    clean_up_earlier_attempts(slskd, job, plan.rungs.len()).await;

    let mut found = None;
    for (rung, step) in plan.rungs.iter().enumerate() {
        let id = SearchId::new(job.id, job.attempt, rung_number(rung));
        let answers = search_once(app, slskd, tuning, &id, &step.query).await?;
        let last = rung + 1 == plan.rungs.len();
        if !answers.is_empty() || last {
            found = Some((step, answers));
            break;
        }
    }
    let Some((step, answers)) = found else {
        return Ok(());
    };
    let sources = sources_from(&loaded, &target, step, &answers, MatchRules::default());
    let retried_track = match &target {
        SearchTarget::Track(position) => Some(position.clone()),
        SearchTarget::Release => None,
    };
    let finished = FinishedSearch {
        target,
        query: step.query.clone(),
        typed: step.typed,
        sources,
    };
    app.handle(
        release,
        Input::SearchFinished(Box::new(finished)),
        job.origin,
    )
    .await?;
    // 10.4: a track whose retry budget the caller just spent gets one fresh release search, above the floor.
    if let Some(position) = retried_track
        && retries_were_spent(app, release, &position).await?
    {
        app.handle(release, Input::RetriesExhausted { position }, job.origin)
            .await?;
    }
    Ok(())
}

/// Whether this run was the last automatic retry the track had: the caller has already advanced the budget, so
/// the wait is gone and the attempts reached the cap.
async fn retries_were_spent(
    app: &App,
    release: ReleaseId,
    position: &Position,
) -> Result<bool, JobError> {
    let position = position.clone();
    let spent = app
        .read(move |conn| {
            let row: Option<(i64, Option<i64>)> = conn
                .query_row(
                    "SELECT retry_attempts, retry_next_try_at FROM tracks
                     WHERE release_id = ?1 AND position = ?2",
                    (release.0, position.0),
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            Ok(row.is_some_and(|(attempts, next)| {
                next.is_none()
                    && u32::try_from(attempts).unwrap_or(0) >= domain::TrackRetry::MAX_ATTEMPTS
            }))
        })
        .await?;
    Ok(spent)
}

/// One slskd search, start to settled answers, then deleted whatever happened: slskd keeps even a search it
/// refused (logged out), and keeps every finished one until asked.
async fn search_once(
    app: &App,
    slskd: &impl Slskd,
    tuning: SearchTuning,
    id: &SearchId,
    query: &str,
) -> Result<Vec<PeerAnswer>, JobError> {
    let request = SearchRequest {
        id: id.clone(),
        text: query.to_owned(),
        idle_timeout: tuning.idle_timeout,
        response_limit: tuning.response_limit,
        file_limit: tuning.file_limit,
    };
    let answers = match slskd.start_search(&request).await {
        Ok(()) => wait_for_answers(app, slskd, tuning, id).await,
        Err(error) => Err(error.into_search_job_error()),
    };
    match slskd.delete_search(id).await {
        Ok(()) | Err(SlskdError::NotFound { .. }) => {}
        Err(error) => warn!(search = %id, %error, "could not delete a finished search from slskd"),
    }
    answers
}

/// slskd has no answers to give while a search runs, so one that outlives its deadline is stopped first.
async fn wait_for_answers(
    app: &App,
    slskd: &impl Slskd,
    tuning: SearchTuning,
    id: &SearchId,
) -> Result<Vec<PeerAnswer>, JobError> {
    let clock = app.clock();
    let deadline = clock.now().plus(tuning.deadline());
    loop {
        let progress = slskd
            .search(id)
            .await
            .map_err(SlskdError::into_search_job_error)?;
        if progress.complete {
            if progress.state.contains("Errored") {
                return Err(JobError::retry_refunding(
                    ERRORED_RETRY,
                    SearchErrored(progress.state),
                ));
            }
            break;
        }
        if clock.now() >= deadline {
            slskd
                .stop_search(id)
                .await
                .map_err(SlskdError::into_search_job_error)?;
            let settled_by = clock.now().plus(STOP_SETTLE);
            while clock.now() < settled_by
                && !slskd
                    .search(id)
                    .await
                    .map_err(SlskdError::into_search_job_error)?
                    .complete
            {
                clock.sleep_until(clock.now().plus(tuning.poll)).await;
            }
            break;
        }
        clock.sleep_until(clock.now().plus(tuning.poll)).await;
    }
    slskd
        .responses(id)
        .await
        .map_err(SlskdError::into_search_job_error)
}

/// A run that ended without cleaning up (a crash, an expired lease) left its searches in slskd under the ids of
/// its attempt. Best effort: nothing depends on them being gone.
async fn clean_up_earlier_attempts(slskd: &impl Slskd, job: &ClaimedJob, rungs: usize) {
    for attempt in 1..=job.attempt {
        for rung in 0..rungs {
            let id = SearchId::new(job.id, attempt, rung_number(rung));
            match slskd.delete_search(&id).await {
                Ok(()) | Err(SlskdError::NotFound { .. }) => {}
                Err(error) => warn!(search = %id, %error, "could not delete an earlier search"),
            }
        }
    }
}

fn rung_number(rung: usize) -> u16 {
    u16::try_from(rung).unwrap_or(u16::MAX)
}
