//! S6: a release's timeline keeps full detail while it is recent, then compacts to one line per attempt. Pure: the
//! entries and a cutoff in, what to keep out, so the store's compaction job and its tests share one rule.

use crate::decision::History;
use crate::values::Timestamp;

/// Detail kept for this long. Older entries collapse to a summary line.
pub const FULL_DETAIL_MS: i64 = 90 * 24 * 60 * 60 * 1_000;

/// What a history row is about, which decides what it can compact with: searches, picks, transfers, filing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttemptKind {
    Search,
    Download,
    File,
    /// Anything that is a state change rather than an attempt: listing, tracklist, hunt on/off, catalog.
    State,
}

impl AttemptKind {
    /// The kind of a stored entry. Public so the compaction job can group rows without duplicating this table.
    #[must_use]
    pub const fn of_public(entry: &History) -> Self {
        Self::of(entry)
    }

    const fn of(entry: &History) -> Self {
        match entry {
            History::Searched { .. }
            | History::SearchForced { .. }
            | History::RetriesExhausted { .. } => Self::Search,
            History::DownloadQueued { .. }
            | History::FailedOver { .. }
            | History::TransferFailed { .. } => Self::Download,
            History::TrackFiled { .. }
            | History::TrackRepathed { .. }
            | History::StaleFileCleared { .. } => Self::File,
            // A summary is not an attempt; it stands for attempts already compacted.
            History::Listed { .. }
            | History::TracklistFetched { .. }
            | History::CatalogChanged
            | History::TrackWantedChanged { .. }
            | History::TrackRemoved { .. }
            | History::FiledFilesDeleted { .. }
            | History::HuntStarted
            | History::HuntEnded
            | History::HuntStopped
            | History::Skipped
            | History::TransfersCancelled
            | History::Compacted { .. } => Self::State,
        }
    }
}

/// One line standing in for attempts that are past their detail window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Summary {
    pub kind: AttemptKind,
    /// The first entry of the run, so the summary keeps where the run started.
    pub at: Timestamp,
    /// How many entries it stands for.
    pub count: u32,
    /// The most useful single line: the last attempt's own words, so "which query" or "which peer" survives.
    pub line: String,
}

/// The timeline as the release page shows it: recent entries whole, old runs collapsed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TimelineRow {
    Entry {
        at: Timestamp,
        entry: History,
    },
    /// A run of same-kind attempts older than the detail window. `latest_at` is when the run ended.
    Compacted {
        latest_at: Timestamp,
        summary: Summary,
    },
}

/// Builds the timeline from stored entries, newest first. `now` decides the cutoff, so the rule is testable without
/// a clock.
#[must_use]
pub fn timeline(entries: &[(Timestamp, History)], now: Timestamp) -> Vec<TimelineRow> {
    let cutoff = Timestamp(now.0.saturating_sub(FULL_DETAIL_MS));
    let mut rows = Vec::new();
    // A run is collected newest-first, then emitted once it ends (older entries are processed later).
    let mut run: Option<Summary> = None;

    for (at, entry) in entries.iter().rev() {
        let recent = *at >= cutoff;
        let kind = AttemptKind::of(entry);
        if recent || kind == AttemptKind::State {
            if let Some(finished) = run.take() {
                rows.push(compacted(finished));
            }
            rows.push(TimelineRow::Entry {
                at: *at,
                entry: entry.clone(),
            });
            continue;
        }
        match &mut run {
            // The same sort of attempt, still old: it joins the run. The run is built newest-first, so the line
            // already captured is the latest attempt's, which is the one worth showing.
            Some(summary) if summary.kind == kind => {
                summary.count = summary.count.saturating_add(1);
            }
            // A different kind (or the first old one): close what came before and start here.
            Some(_) => {
                if let Some(finished) = run.take() {
                    rows.push(compacted(finished));
                }
                run = Some(start(*at, entry, kind));
            }
            None => run = Some(start(*at, entry, kind)),
        }
    }
    if let Some(finished) = run {
        rows.push(compacted(finished));
    }
    rows
}

fn start(at: Timestamp, entry: &History, kind: AttemptKind) -> Summary {
    Summary {
        kind,
        at,
        count: 1,
        line: line_of(entry),
    }
}

const fn compacted(summary: Summary) -> TimelineRow {
    TimelineRow::Compacted {
        // The run is newest-first, so its first entry (`summary.at` when started) is its oldest; the latest one is
        // what the stored count reached last. Callers read `latest_at` for the heading.
        latest_at: summary.at,
        summary,
    }
}

/// One attempt said in a few words, keeping the part a person would ask about.
fn line_of(entry: &History) -> String {
    match entry {
        History::Searched { query, found, .. } => format!("searched {query:?}, {found} found"),
        History::SearchForced { position } => format!("searched {position:?} now"),
        History::RetriesExhausted { position } => format!("gave up retrying {position:?}"),
        History::DownloadQueued { peer } => format!("queued from {}", peer.0),
        History::FailedOver { position, to, .. } => format!("{position:?} failed over to {}", to.0),
        History::TransferFailed { position, peer } => {
            format!("{position:?} failed at {}, nothing left to try", peer.0)
        }
        History::TrackFiled { position } => format!("filed {position:?}"),
        History::TrackRepathed { position } => format!("renamed {position:?}"),
        History::StaleFileCleared { position } => format!("cleared stale path for {position:?}"),
        History::TransfersCancelled => "downloads cancelled".to_owned(),
        History::Compacted { attempts, line } => format!("{attempts} attempts · {line}"),
        History::Listed { scope } => format!("listed as {scope:?}"),
        History::TracklistFetched { added, removed } => {
            format!(
                "tracklist: {} added, {} removed",
                added.len(),
                removed.len()
            )
        }
        History::CatalogChanged => "catalog changed".to_owned(),
        History::TrackWantedChanged { position, wanted } => {
            format!(
                "{position:?} {}",
                if *wanted { "wanted" } else { "unticked" }
            )
        }
        History::TrackRemoved { position, file } => {
            if *file {
                format!("removed {position:?} (file deleted)")
            } else {
                format!("removed {position:?}")
            }
        }
        History::FiledFilesDeleted { positions } => match positions.as_slice() {
            [position] => format!("deleted file for {position:?}"),
            positions => format!("deleted files for {} tracks", positions.len()),
        },
        History::HuntStarted => "hunting".to_owned(),
        History::HuntEnded => "hunt ended".to_owned(),
        History::HuntStopped => "hunt stopped".to_owned(),
        History::Skipped => "skipped".to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 24 * 60 * 60 * 1_000;

    fn searched(query: &str) -> History {
        History::Searched {
            track: None,
            query: query.to_owned(),
            found: 1,
            hidden: 0,
        }
    }

    fn now_ctx() -> Timestamp {
        Timestamp(200 * DAY)
    }

    #[test]
    fn recent_entries_keep_all_their_detail() {
        let entries = vec![
            (Timestamp(now_ctx().0 - DAY), searched("first")),
            (Timestamp(now_ctx().0), History::HuntStarted),
        ];

        let rows = timeline(&entries, now_ctx());

        assert_eq!(rows.len(), 2, "nothing compacts inside the window");
        assert!(matches!(rows[0], TimelineRow::Entry { .. }));
    }

    #[test]
    fn old_attempts_of_one_kind_collapse_into_one_line() {
        let old = now_ctx().0 - 200 * DAY;
        let entries = vec![
            (Timestamp(old), searched("one")),
            (Timestamp(old + DAY), searched("two")),
            (Timestamp(old + 2 * DAY), searched("three")),
        ];

        let rows = timeline(&entries, now_ctx());

        assert_eq!(rows.len(), 1);
        let TimelineRow::Compacted { summary, .. } = &rows[0] else {
            panic!("the run should be compacted");
        };
        assert_eq!(summary.kind, AttemptKind::Search);
        assert_eq!(summary.count, 3, "three attempts, one line");
        assert!(summary.line.contains("three"), "the latest attempt's words");
    }

    #[test]
    fn a_different_kind_starts_a_new_line() {
        let old = now_ctx().0 - 200 * DAY;
        let entries = vec![
            (Timestamp(old), searched("one")),
            (
                Timestamp(old + DAY),
                History::DownloadQueued {
                    peer: "peer".into(),
                },
            ),
        ];

        let rows = timeline(&entries, now_ctx());

        assert_eq!(rows.len(), 2, "a search run and a download run");
    }

    #[test]
    fn state_changes_are_never_compacted() {
        let old = now_ctx().0 - 200 * DAY;
        let entries = vec![
            (Timestamp(old), History::HuntStarted),
            (Timestamp(old + DAY), History::HuntStopped),
        ];

        let rows = timeline(&entries, now_ctx());

        assert_eq!(rows.len(), 2, "hunt changes stay readable at any age");
        assert!(
            rows.iter()
                .all(|row| matches!(row, TimelineRow::Entry { .. }))
        );
    }

    #[test]
    fn newest_first_and_an_empty_timeline_is_empty() {
        assert!(timeline(&[], now_ctx()).is_empty());
        let entries = vec![
            (Timestamp(now_ctx().0 - DAY), History::HuntStarted),
            (Timestamp(now_ctx().0), History::HuntStopped),
        ];
        let rows = timeline(&entries, now_ctx());
        assert!(matches!(
            &rows[0],
            TimelineRow::Entry {
                entry: History::HuntStopped,
                ..
            }
        ));
    }
}
