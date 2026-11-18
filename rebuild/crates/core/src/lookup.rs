//! P6's manual search, the I/O half: ask slskd the user's words, wait for the answers, and hand them to
//! `domain::lookup` to be judged. Nothing is written: no release exists until a suggestion is picked.
//!
//! This deliberately does not run as a job. A job is queued behind the hunts, and the user typing in the search box is
//! waiting in front of the screen; a lookup therefore takes a search slot of its own, and the page shows a spinner for
//! the few seconds it runs. The alternative — enqueueing it — would make a manual search appear behind forty queued
//! hunts, which is not what "ask Soulseek now" means.

use std::time::Duration;

use domain::lookup::{Lookup, LookupMode, lookup};
use domain::search::{MatchRules, PeerAnswer, RankRules};
use tracing::warn;

use crate::App;
use crate::settings::read_ranking;
use crate::slskd::{SearchId, SearchRequest, Slskd, SlskdError};

/// The same settings a hunt's search uses, so a manual search feels like the rest of the app.
const IDLE_TIMEOUT: Duration = Duration::from_secs(15);
const RESPONSE_LIMIT: u32 = 250;
const FILE_LIMIT: u32 = 10_000;
const POLL: Duration = Duration::from_secs(1);
/// slskd queues a search for up to 15 s before its window opens and keeps it open past its idle timeout.
const DEADLINE: Duration = Duration::from_secs(45);
/// After a stop, slskd settles the search a moment later; its answers are complete only then.
const STOP_SETTLE: Duration = Duration::from_secs(5);

/// Why a lookup could not run.
#[derive(Debug, thiserror::Error)]
pub enum LookupError {
    #[error("Soulseek is not ready: {0}")]
    Engine(String),
    #[error("Soulseek could not search: {0}")]
    Search(SlskdError),
    #[error(transparent)]
    Store(#[from] crate::store::StoreError),
}

impl App {
    /// The user's words against Soulseek, judged and ranked. Nothing is stored.
    pub async fn lookup(
        &self,
        slskd: &impl Slskd,
        words: &str,
        mode: LookupMode,
    ) -> Result<Lookup, LookupError> {
        let rules: RankRules = self.read(read_ranking).await?;
        if !self.engine_state().is_ready() {
            return Err(LookupError::Engine(self.engine_state().line().detail));
        }
        let answers = self.ask(slskd, words).await?;
        Ok(lookup(words, mode, &answers, rules, MatchRules::default()))
    }

    /// One search, start to settled answers, then deleted whatever happened: slskd keeps every finished search until
    /// asked, and keeps even one it refused.
    async fn ask(&self, slskd: &impl Slskd, words: &str) -> Result<Vec<PeerAnswer>, LookupError> {
        let id = SearchId::fresh();
        let request = SearchRequest {
            id: id.clone(),
            text: words.trim().to_owned(),
            idle_timeout: IDLE_TIMEOUT,
            response_limit: RESPONSE_LIMIT,
            file_limit: FILE_LIMIT,
        };
        let answers = match slskd.start_search(&request).await {
            Ok(()) => self.wait_for_answers(slskd, &id).await,
            Err(error) => Err(LookupError::Search(error)),
        };
        match slskd.delete_search(&id).await {
            Ok(()) | Err(SlskdError::NotFound(_)) => {}
            Err(error) => {
                warn!(search = %id, %error, "could not delete a finished lookup from slskd");
            }
        }
        answers
    }

    /// slskd has no answers to give while a search runs, so one that outlives its deadline is stopped first.
    async fn wait_for_answers(
        &self,
        slskd: &impl Slskd,
        id: &SearchId,
    ) -> Result<Vec<PeerAnswer>, LookupError> {
        let clock = self.clock();
        let deadline = clock.now().plus(DEADLINE);
        loop {
            let progress = slskd.search(id).await.map_err(LookupError::Search)?;
            if progress.complete {
                break;
            }
            if clock.now() >= deadline {
                slskd.stop_search(id).await.map_err(LookupError::Search)?;
                let settled_by = clock.now().plus(STOP_SETTLE);
                while clock.now() < settled_by {
                    let progress = slskd.search(id).await.map_err(LookupError::Search)?;
                    if progress.complete {
                        break;
                    }
                    clock.sleep_until(clock.now().plus(POLL)).await;
                }
                break;
            }
            clock.sleep_until(clock.now().plus(POLL)).await;
        }
        slskd.responses(id).await.map_err(LookupError::Search)
    }
}
