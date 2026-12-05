//! User journeys through the real core with fakes (`dss_testkit::World`). One module per journey; run one with
//! `cargo nextest run -p dss-core --no-tests=fail --success-output immediate <name>` for its timeline.
#![cfg(test)]

mod acquire;
mod auto;
mod cancel;
mod collection;
mod danger;
mod deadlines;
mod filing;
mod gap_policy;
mod hunt;
mod hunt_tracks;
mod lookup;
mod manual_search;
mod needs_you;
mod onboarding;
mod queue_limit;
mod remove;
mod repair;
mod reputation;
mod restart;
mod retry;
mod retry_api;
mod row_actions;
mod schedule;
mod search;
mod soulseek;
mod sync;
mod timeline;
