//! P6's manual search, the I/O half: ask slskd the user's words, wait for the answers, and hand them to
//! `domain::lookup` to be judged. Nothing is written: no release exists until a suggestion is picked.
//!
//! This deliberately does not run as a job. A job is queued behind the hunts, and the user typing in the search box is
//! waiting in front of the screen; a lookup therefore takes a search slot of its own. The alternative — enqueueing it —
//! would make a manual search appear behind forty queued hunts, which is not what "ask Soulseek now" means.
//!
//! Two facts about slskd 0.26 shape the wait:
//!
//! - **Its responses are only readable once the search finishes.** The search accumulates them in memory and writes
//!   them to its record at completion, so the list cannot be painted file by file even though the command polls. The
//!   one live number is the peer count, which the page shows while it waits.
//! - **The search window is longer than most searches need.** A popular record has its answers within seconds, but
//!   the window stays open for the full timeout. A search whose answer count has stopped growing is therefore stopped
//!   early: the page gets its results in a few seconds instead of fifteen, and rare searches still get the full window.

use std::time::Duration;

use domain::lookup::{CatalogLink, Lookup, LookupMode, lookup};
use domain::search::{MatchRules, PeerAnswer, RankRules};
use tracing::warn;

use crate::App;
use crate::settings::read_ranking;
use crate::slskd::{SearchId, SearchProgress, SearchRequest, Slskd, SlskdError};

/// The same settings a hunt's search uses, so a manual search feels like the rest of the app.
const IDLE_TIMEOUT: Duration = Duration::from_secs(15);
/// A retry gets a shorter window: it exists for a phrase the network blocked, and the user already waited a full
/// search window for the first attempt.
const RETRY_TIMEOUT: Duration = Duration::from_secs(8);
const RESPONSE_LIMIT: u32 = 250;
const FILE_LIMIT: u32 = 10_000;
const POLL: Duration = Duration::from_secs(1);
/// slskd queues a search for up to 15 s before its window opens and keeps it open past its idle timeout.
const DEADLINE: Duration = Duration::from_secs(45);
/// After a stop, slskd settles the search a moment later; its answers are complete only then.
const STOP_SETTLE: Duration = Duration::from_secs(5);
/// A search is not judged quiet before it has had this long to be heard.
const WARMUP: Duration = Duration::from_secs(3);
/// No new answers for this long, and the search is answered as far as the network cares.
const QUIET: Duration = Duration::from_secs(4);
/// slskd marks a search complete a moment before it writes the responses; reading the count it just wrote is the
/// signal to wait for them instead of returning "nothing found".
const RESPONSE_GRACE: Duration = Duration::from_secs(2);
const SETTLE_POLL: Duration = Duration::from_millis(250);

/// What the peers have said so far, independent of whether the answers themselves are readable yet.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct LookupTally {
    pub peers: u32,
    pub files: u32,
}

impl LookupTally {
    fn of(progress: &SearchProgress) -> Self {
        Self {
            peers: progress.responses,
            files: progress.files,
        }
    }

    fn of_answers(answers: &[PeerAnswer]) -> Self {
        Self {
            peers: u32::try_from(answers.len()).unwrap_or(u32::MAX),
            files: u32::try_from(
                answers
                    .iter()
                    .map(|answer| answer.files.len())
                    .sum::<usize>(),
            )
            .unwrap_or(u32::MAX),
        }
    }
}

/// One poll's answers, and what the network has said so far.
type PartialAnswers<'a> = &'a mut (dyn FnMut(&[PeerAnswer], LookupTally) + Send);

/// The answers judged by the user's words, with the query actually sent kept for the page.
fn judged(
    words: &str,
    mode: LookupMode,
    answers: &[PeerAnswer],
    rules: RankRules,
    catalog: Option<&CatalogLink>,
    sent: &str,
) -> Lookup {
    let mut found = lookup(words, mode, answers, rules, MatchRules::default(), catalog);
    found.query = domain::lookup::lookup_query(sent).unwrap_or_default();
    found
}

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
        catalog: Option<&CatalogLink>,
        fallbacks: &[String],
    ) -> Result<Lookup, LookupError> {
        let rules: RankRules = self.read(read_ranking).await?;
        if !self.engine_state().is_ready() {
            return Err(LookupError::Engine(self.engine_state().line().detail));
        }
        let (answers, sent) = self.ask_preferring(slskd, words, fallbacks, None).await?;
        Ok(judged(words, mode, &answers, rules, catalog, &sent))
    }

    /// The same, reporting on every poll: the peer count always, and the judged answers when slskd exposes them
    /// before the search ends. The callback runs on the command's task, so it must not await or block.
    pub async fn lookup_with<F>(
        &self,
        slskd: &impl Slskd,
        words: &str,
        mode: LookupMode,
        catalog: Option<&CatalogLink>,
        fallbacks: &[String],
        mut on_partial: F,
    ) -> Result<Lookup, LookupError>
    where
        F: FnMut(&Lookup, LookupTally) + Send,
    {
        let rules: RankRules = self.read(read_ranking).await?;
        if !self.engine_state().is_ready() {
            return Err(LookupError::Engine(self.engine_state().line().detail));
        }
        let mut report = |answers: &[PeerAnswer], tally: LookupTally| {
            on_partial(
                &lookup(words, mode, answers, rules, MatchRules::default(), catalog),
                tally,
            );
        };
        let (answers, sent) = self
            .ask_preferring(slskd, words, fallbacks, Some(&mut report))
            .await?;
        Ok(judged(words, mode, &answers, rules, catalog, &sent))
    }

    /// One search, and each variant when the network ignored the first. Soulseek blocks some search phrases
    /// outright: a famous artist's name answers nothing while the same words with the first letter wildcarded, or
    /// with that word dropped, answer at once. The user's words still judge the folders; only the sent text changes.
    async fn ask_preferring(
        &self,
        slskd: &impl Slskd,
        words: &str,
        fallbacks: &[String],
        partial: Option<PartialAnswers<'_>>,
    ) -> Result<(Vec<PeerAnswer>, String), LookupError> {
        let mut answers = self.ask(slskd, words, IDLE_TIMEOUT, partial).await?;
        if !answers.is_empty() {
            return Ok((answers, words.to_owned()));
        }
        let mut sent = words.to_owned();
        for fallback in fallbacks {
            let query = fallback.trim();
            if query.is_empty() || query == words.trim() {
                continue;
            }
            sent = query.to_owned();
            answers = self.ask(slskd, query, RETRY_TIMEOUT, None).await?;
            if !answers.is_empty() {
                break;
            }
        }
        Ok((answers, sent))
    }

    /// One search, start to settled answers, then deleted whatever happened: slskd keeps every finished search until
    /// asked, and keeps even one it refused.
    async fn ask(
        &self,
        slskd: &impl Slskd,
        words: &str,
        timeout: Duration,
        partial: Option<PartialAnswers<'_>>,
    ) -> Result<Vec<PeerAnswer>, LookupError> {
        let id = SearchId::fresh();
        let request = SearchRequest {
            id: id.clone(),
            text: words.trim().to_owned(),
            idle_timeout: timeout,
            response_limit: RESPONSE_LIMIT,
            file_limit: FILE_LIMIT,
        };
        let answers = match slskd.start_search(&request).await {
            Ok(()) => self.wait_for_answers(slskd, &id, partial).await,
            Err(error) => Err(LookupError::Search(error)),
        };
        match slskd.delete_search(&id).await {
            Ok(()) | Err(SlskdError::NotFound { .. }) => {}
            Err(error) => {
                warn!(search = %id, %error, "could not delete a finished lookup from slskd");
            }
        }
        answers
    }

    /// Waits for the search to settle, stopping it early once the network has gone quiet, and returns its answers.
    async fn wait_for_answers(
        &self,
        slskd: &impl Slskd,
        id: &SearchId,
        mut partial: Option<PartialAnswers<'_>>,
    ) -> Result<Vec<PeerAnswer>, LookupError> {
        let clock = self.clock();
        let started = clock.now();
        let deadline = started.plus(DEADLINE);
        let mut last_growth = started;
        let mut last_peers = 0;
        let progress = loop {
            let progress = slskd.search(id).await.map_err(LookupError::Search)?;
            if progress.complete {
                break progress;
            }
            if progress.responses > last_peers {
                last_peers = progress.responses;
                last_growth = clock.now();
            }
            if let Some(report) = partial.as_deref_mut() {
                self.report_partial(slskd, id, &progress, report).await;
            }
            let quiet = last_peers > 0
                && clock.now() >= started.plus(WARMUP)
                && clock.now() >= last_growth.plus(QUIET);
            if quiet || clock.now() >= deadline {
                slskd.stop_search(id).await.map_err(LookupError::Search)?;
                break self.wait_until_complete(slskd, id).await?;
            }
            clock.sleep_until(clock.now().plus(POLL)).await;
        };
        let answers = self.settled_answers(slskd, id, &progress).await?;
        if let Some(report) = partial {
            report(&answers, LookupTally::of_answers(&answers));
        }
        Ok(answers)
    }

    /// Mid-search answers, for slskd versions that expose them. On 0.26 the count is the only live number.
    async fn report_partial<F>(
        &self,
        slskd: &impl Slskd,
        id: &SearchId,
        progress: &SearchProgress,
        callback: &mut F,
    ) where
        F: FnMut(&[PeerAnswer], LookupTally) + Send + ?Sized,
    {
        let answers = if progress.responses > 0 {
            // A partial read that fails is not a failed search: the next poll tries again, and the final responses
            // are the ones that matter.
            slskd.responses(id).await.unwrap_or_default()
        } else {
            Vec::new()
        };
        callback(&answers, LookupTally::of(progress));
    }

    /// After a stop, slskd settles the search a moment later. Returns the last state it saw.
    async fn wait_until_complete(
        &self,
        slskd: &impl Slskd,
        id: &SearchId,
    ) -> Result<SearchProgress, LookupError> {
        let clock = self.clock();
        let settled_by = clock.now().plus(STOP_SETTLE);
        loop {
            let progress = slskd.search(id).await.map_err(LookupError::Search)?;
            if progress.complete || clock.now() >= settled_by {
                return Ok(progress);
            }
            clock.sleep_until(clock.now().plus(POLL)).await;
        }
    }

    /// The answers, waiting out slskd's short gap between "complete" and the responses being written. A search that
    /// really got no answers is returned at once.
    async fn settled_answers(
        &self,
        slskd: &impl Slskd,
        id: &SearchId,
        progress: &SearchProgress,
    ) -> Result<Vec<PeerAnswer>, LookupError> {
        let first = slskd.responses(id).await.map_err(LookupError::Search)?;
        if !first.is_empty() || progress.responses == 0 {
            return Ok(first);
        }
        let clock = self.clock();
        let deadline = clock.now().plus(RESPONSE_GRACE);
        let mut answers = first;
        while answers.is_empty() && clock.now() < deadline {
            clock.sleep_until(clock.now().plus(SETTLE_POLL)).await;
            answers = slskd.responses(id).await.map_err(LookupError::Search)?;
        }
        Ok(answers)
    }
}
