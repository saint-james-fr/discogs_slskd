use std::sync::Arc;
use std::time::Duration;

use domain::ReleaseId;
use dss_core::Notice;
use dss_core::clock::Clock;
use dss_core::lookup::LookupTally;

use super::World;

impl World {
    /// P6's manual search: the typed words go to Soulseek, and what comes back is ranked by the shared engine.
    ///
    /// The lookup waits on the app's clock while slskd finishes, and a `ManualClock` only moves when told. Rather
    /// than sleeping, the lookup future is polled in a loop that advances the clock one second per turn: the same
    /// wait the app performs, resolved deterministically.
    pub fn lookup(
        &mut self,
        words: &str,
        mode: domain::lookup::LookupMode,
    ) -> domain::lookup::Lookup {
        self.lookup_linked(words, mode, None)
    }

    /// A lookup whose first query the network ignores: it retries the variants in order, judging with the original
    /// words.
    pub fn lookup_retry(
        &mut self,
        words: &str,
        mode: domain::lookup::LookupMode,
        fallbacks: &[String],
    ) -> domain::lookup::Lookup {
        let found = self
            .block_on_lookup_with(words, mode, None, fallbacks)
            .expect("a lookup");
        self.last_search = Some(self.app.remember_lookup(found.clone()));
        self.timeline.record(
            self.now(),
            "user",
            format!(
                "looked up {words:?} (retried {fallbacks:?}) → {} suggestions",
                found.suggestions.len()
            ),
        );
        found
    }

    /// A lookup that reports what has arrived on every poll, as the page's progress events do, then returns the
    /// final answer alongside the reports. The manual clock only moves when a test says so, and a lookup with more
    /// than one poll sleeps between them: this drives it a poll at a time instead of hanging on a clock nobody
    /// advances.
    pub fn lookup_with_partial(
        &mut self,
        words: &str,
        mode: domain::lookup::LookupMode,
        catalog: Option<domain::lookup::CatalogLink>,
    ) -> (
        domain::lookup::Lookup,
        Vec<(domain::lookup::Lookup, LookupTally)>,
    ) {
        let app = self.app.clone();
        let slskd = Arc::clone(&self.slskd);
        let spoken = words.to_owned();
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let reporter = Arc::clone(&seen);
        let worker = app.clone();
        let handle = self.runtime.spawn(async move {
            worker
                .lookup_with(
                    &*slskd,
                    &spoken,
                    mode,
                    catalog.as_ref(),
                    &[],
                    move |partial, tally| {
                        reporter
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner)
                            .push((partial.clone(), tally));
                    },
                )
                .await
        });
        let clock = Arc::clone(&self.clock);
        let found = self
            .runtime
            .block_on(async move {
                while !handle.is_finished() {
                    clock.advance(Duration::from_secs(1));
                    tokio::task::yield_now().await;
                }
                handle.await
            })
            .expect("the lookup task")
            .expect("a streaming lookup");
        self.last_search = Some(app.remember_lookup(found.clone()));
        self.timeline.record(
            self.now(),
            "user",
            format!(
                "looked up {words:?} in {mode:?} mode, filling in → {} suggestions",
                found.suggestions.len()
            ),
        );
        let partials = seen
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone();
        (found, partials)
    }

    /// A lookup with a Discogs release linked, so the folders are judged against a real tracklist (P6).
    pub fn lookup_linked(
        &mut self,
        words: &str,
        mode: domain::lookup::LookupMode,
        catalog: Option<&domain::lookup::CatalogLink>,
    ) -> domain::lookup::Lookup {
        let found = self
            .block_on_lookup_with(words, mode, catalog, &[])
            .expect("a lookup");
        self.last_search = Some(self.app.remember_lookup(found.clone()));
        self.timeline.record(
            self.now(),
            "user",
            format!(
                "looked up {words:?} in {mode:?} mode → {} suggestions",
                found.suggestions.len()
            ),
        );
        found
    }

    /// A lookup that is expected to fail: the reason, as the page would show it.
    pub fn lookup_error(&mut self, words: &str, mode: domain::lookup::LookupMode) -> String {
        let failure = self
            .block_on_lookup_with(words, mode, None, &[])
            .expect_err("a lookup that should have failed");
        self.timeline.record(
            self.now(),
            "user",
            format!("lookup {words:?} → refused: {failure}"),
        );
        failure
    }

    /// Downloads one result of the lookup currently on the page: the folder becomes an "Other" release and the
    /// chosen tracks are queued from it. `positions` empty means everything the folder covers.
    pub fn download_suggestion(
        &mut self,
        suggestion: &domain::lookup::Suggestion,
        positions: Option<Vec<domain::Position>>,
    ) -> ReleaseId {
        self.try_download_suggestion(suggestion, positions)
            .expect("downloading a suggestion")
    }

    /// The same download, without the success assertion: `Ok` is the release, `Err` is the refusal the page would
    /// show. Generated cases need both outcomes from one path.
    pub fn try_download_suggestion(
        &mut self,
        suggestion: &domain::lookup::Suggestion,
        positions: Option<Vec<domain::Position>>,
    ) -> Result<ReleaseId, String> {
        let search = self.last_search.expect("a lookup before a download");
        let app = self.app.clone();
        let rank = suggestion.rank;
        let id = match self
            .runtime
            .block_on(app.download_suggestion(search, rank, positions))
        {
            Ok(id) => id,
            Err(error) => {
                let _sent = self.drain_notices();
                return Err(error.to_string());
            }
        };
        self.timeline.record(
            self.now(),
            "user",
            format!(
                "downloaded {} from {} → release {}",
                suggestion.name, suggestion.peer.0, id.0
            ),
        );
        // Up to three commits: a linked pick creates the catalog row, the folder becomes its source, then the
        // transfers are queued. Each announces itself once.
        let sent = self.drain_notices();
        assert!(
            !sent.is_empty()
                && sent.len() <= 3
                && sent.iter().all(|notice| {
                    matches!(
                        notice,
                        Notice::ReleaseChanged { release, .. } if *release == id
                    )
                }),
            "a download announces the release it created and queued, and nothing else\n{}",
            self.timeline.render()
        );
        Ok(id)
    }

    /// "Download anyway": the same download after a refusal, without the title and length check on the whole folder.
    pub fn download_suggestion_unverified(
        &mut self,
        suggestion: &domain::lookup::Suggestion,
    ) -> ReleaseId {
        let search = self.last_search.expect("a lookup before a download");
        let app = self.app.clone();
        let id = self
            .runtime
            .block_on(app.download_suggestion_unverified(search, suggestion.rank, None))
            .expect("downloading a suggestion anyway");
        self.timeline.record(
            self.now(),
            "user",
            format!("downloaded {} anyway → release {}", suggestion.name, id.0),
        );
        let _sent = self.drain_notices();
        id
    }

    /// A download the lookup refuses (a folder whose file names repeat a position, say): the reason, as the page
    /// would show it, and nothing left behind.
    pub fn download_suggestion_error(
        &mut self,
        suggestion: &domain::lookup::Suggestion,
        positions: Option<Vec<domain::Position>>,
    ) -> String {
        let search = self.last_search.expect("a lookup before a download");
        let app = self.app.clone();
        let rank = suggestion.rank;
        self.runtime
            .block_on(app.download_suggestion(search, rank, positions))
            .expect_err("a download that should have been refused")
            .to_string()
    }

    /// A manual search as the user types it: what Discogs matches, through the app's own command path.
    pub fn search_discogs(&mut self, query: &str) -> Vec<domain::DiscogsMatch> {
        let found = self
            .runtime
            .block_on(self.app.search_discogs(&*self.discogs, query, 10))
            .expect("manual search");
        self.timeline.record(
            self.clock.now(),
            "user",
            format!("searched Discogs for {query:?}"),
        );
        found
    }

    /// Picks a Discogs release from the manual search results: it becomes an "Other" release.
    pub fn keep_manual_release(&mut self, discogs: domain::DiscogsId) -> ReleaseId {
        let before = self.history_rows();
        let id = self
            .runtime
            .block_on(self.app.keep_manual_release(&*self.discogs, discogs))
            .expect("keeping a manual release");
        self.timeline.record(
            self.clock.now(),
            "user",
            format!("kept Discogs release {} as release {}", discogs.0, id.0),
        );
        let committed = self.history_rows() > before;
        self.check_notices(id, committed, false);
        self.run_until_idle();
        id
    }

    /// "Not the release you meant?": replaces `release` with another Discogs release. Returns the id to open, which is
    /// `release` itself, or the row the library already held when the pick is one it owns.
    pub fn repick_manual_release(
        &mut self,
        release: ReleaseId,
        discogs: domain::DiscogsId,
    ) -> Result<ReleaseId, dss_core::manual::ManualError> {
        let before = self.history_rows();
        let result = self.runtime.block_on(self.app.repick_manual_release(
            &*self.discogs,
            release,
            discogs,
        ));
        let outcome = match &result {
            Ok(id) => format!("opened release {}", id.0),
            Err(error) => format!("refused: {error}"),
        };
        self.timeline.record(
            self.now(),
            "user",
            format!(
                "re-picked Discogs release {} for release {} → {outcome}",
                discogs.0, release.0
            ),
        );
        let committed = self.history_rows() > before;
        self.check_notices(release, committed, false);
        result
    }
}
