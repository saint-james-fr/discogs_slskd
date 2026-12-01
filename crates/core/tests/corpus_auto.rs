//! The hunt/auto journey's generated matrix: what the stages may start, and what pauses them.
//!
//! `domain::auto_plan::plan` is the whole rule by design, so the matrix drives it directly: the two switches
//! crossed with everything outside the store that can stop automation, against a scoped page that holds one
//! release per relevant status — including a wantlist release and a manual "Other" one, which are never fed
//! unattended. The end-to-end wiring (origin, schedule window, commits) stays with `scenarios/auto.rs`.

use domain::auto_plan::{Action, Facts, Paused, Scoped, plan};
use domain::{ReleaseId, ReleaseStatus};
use dss_testkit::corpus;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Switches {
    BothOff,
    SearchOnly,
    TransferOnly,
    Both,
}

impl Switches {
    const ALL: [Self; 4] = [
        Self::BothOff,
        Self::SearchOnly,
        Self::TransferOnly,
        Self::Both,
    ];

    fn search_on(self) -> bool {
        matches!(self, Self::SearchOnly | Self::Both)
    }

    fn transfer_on(self) -> bool {
        matches!(self, Self::TransferOnly | Self::Both)
    }

    fn name(self) -> &'static str {
        match self {
            Self::BothOff => "both-off",
            Self::SearchOnly => "search-only",
            Self::TransferOnly => "transfer-only",
            Self::Both => "both",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Blocked {
    Nothing,
    DiskFull,
    VolumeOffline,
}

impl Blocked {
    const ALL: [Self; 3] = [Self::Nothing, Self::DiskFull, Self::VolumeOffline];

    fn paused(self) -> Option<Paused> {
        match self {
            Self::Nothing => None,
            Self::DiskFull => Some(Paused::DiskFull),
            Self::VolumeOffline => Some(Paused::VolumeOffline),
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Nothing => "healthy",
            Self::DiskFull => "disk-full",
            Self::VolumeOffline => "volume-offline",
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Case {
    switches: Switches,
    blocked: Blocked,
}

impl Case {
    fn id(self) -> String {
        format!("{}/{}", self.switches.name(), self.blocked.name())
    }
}

#[test]
fn the_hunt_auto_journey_matrix() {
    let cases = cases();
    assert!(!cases.is_empty(), "the matrix is empty");
    let scoped = scoped_page();
    let mut failures = Vec::new();
    for case in &cases {
        if let Err(failure) = run(*case, &scoped) {
            failures.push(format!("{}: {failure}", case.id()));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} auto cases failed:\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n")
    );
    let manifest = corpus::coverage().expect("the committed coverage manifest loads");
    let entry = manifest
        .journey("hunt-auto")
        .expect("hunt-auto is in the coverage manifest");
    assert_eq!(
        usize::try_from(entry.cases).unwrap_or(usize::MAX),
        cases.len(),
        "the coverage manifest's hunt-auto case count is stale"
    );
}

fn cases() -> Vec<Case> {
    let mut cases = Vec::new();
    for switches in Switches::ALL {
        for blocked in Blocked::ALL {
            cases.push(Case { switches, blocked });
        }
    }
    cases
}

/// One release per status that matters, plus the two shapes the stages must never feed unattended.
fn scoped_page() -> Vec<Scoped> {
    vec![
        Scoped {
            id: ReleaseId(1),
            status: ReleaseStatus::NotHunted,
            in_collection: true,
        },
        Scoped {
            id: ReleaseId(2),
            status: ReleaseStatus::CandidatesFound,
            in_collection: true,
        },
        Scoped {
            id: ReleaseId(3),
            status: ReleaseStatus::Complete,
            in_collection: true,
        },
        Scoped {
            id: ReleaseId(4),
            status: ReleaseStatus::Hunting,
            in_collection: true,
        },
        // Wantlist: owned by nobody, so not fed by either stage.
        Scoped {
            id: ReleaseId(5),
            status: ReleaseStatus::NotHunted,
            in_collection: false,
        },
        // A manual "Other" row: the same, whichever status it carries.
        Scoped {
            id: ReleaseId(6),
            status: ReleaseStatus::CandidatesFound,
            in_collection: false,
        },
    ]
}

/// The spec, written independently of `plan`: both stages off first, then outside blocks, then hunts before
/// downloads, and only releases the user owns.
fn expected(case: Case) -> (Vec<Action>, Option<Paused>) {
    if case.switches == Switches::BothOff {
        return (Vec::new(), Some(Paused::BothStagesOff));
    }
    if let Some(blocked) = case.blocked.paused() {
        return (Vec::new(), Some(blocked));
    }
    let mut actions = Vec::new();
    if case.switches.search_on() {
        actions.push(Action::Hunt(ReleaseId(1)));
    }
    if case.switches.transfer_on() {
        actions.push(Action::DownloadBest(ReleaseId(2)));
    }
    (actions, None)
}

fn run(case: Case, scoped: &[Scoped]) -> Result<(), String> {
    let facts = Facts {
        search_on: case.switches.search_on(),
        transfer_on: case.switches.transfer_on(),
        blocked: case.blocked.paused(),
    };
    let planned = plan(facts, scoped);
    let (actions, paused) = expected(case);
    if planned.actions != actions {
        return Err(format!(
            "actions {:?}, expected {actions:?}",
            planned.actions
        ));
    }
    if planned.paused != paused {
        return Err(format!("paused {:?}, expected {paused:?}", planned.paused));
    }
    Ok(())
}
