//! The auto stages (P11): what the app may start on its own, and why it holds back. Pure — the store supplies
//! the releases and the facts, `plan` supplies the payloads.

use crate::rollup::ReleaseStatus;
use crate::values::ReleaseId;

/// The two stages, each switched on by its own preference. A release under a stage's filter is fed by it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    /// Hunt a release that has not been hunted yet.
    Search,
    /// Download the best source of a release that has candidates and is not downloading.
    Transfer,
}

impl Stage {
    /// The statuses a release must have for this stage to act on it.
    pub const fn acts_on(self, status: ReleaseStatus) -> bool {
        match self {
            Self::Search => matches!(status, ReleaseStatus::NotHunted),
            Self::Transfer => matches!(status, ReleaseStatus::CandidatesFound),
        }
    }
}

/// What stops the app from starting work on its own. The first reason is the one shown.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Paused {
    /// Neither stage is switched on.
    BothStagesOff,
    /// The disk guard measured less free space than it needs.
    DiskFull,
    /// A configured folder root cannot be listed (volume unmounted, share dropped).
    VolumeOffline,
}

/// Everything `plan` needs besides the releases themselves.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Facts {
    /// What the user switched on.
    pub search_on: bool,
    pub transfer_on: bool,
    /// Set when something outside the store stops automation (the disk guard, a volume that went away).
    pub blocked: Option<Paused>,
}

/// One thing the auto stages may start.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    Hunt(ReleaseId),
    DownloadBest(ReleaseId),
}

/// What the auto stages start now, and what stops them when they start nothing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Plan {
    pub actions: Vec<Action>,
    pub paused: Option<Paused>,
}

/// One candidate release, as the scoped query saw it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Scoped {
    pub id: ReleaseId,
    pub status: ReleaseStatus,
    /// Only a release the user owns is fed: a manual "Other" row is never downloaded unattended.
    pub in_collection: bool,
}

/// The stages' work: a hunt for each release waiting to be hunted, then a download for each release with
/// candidates. Paused entirely — including searches, since hunting ahead only piles up undownloadable
/// candidates — while the disk guard or a volume says stop. User work is never affected.
pub fn plan(facts: Facts, scoped: &[Scoped]) -> Plan {
    if !facts.search_on && !facts.transfer_on {
        return Plan {
            actions: Vec::new(),
            paused: Some(Paused::BothStagesOff),
        };
    }
    // Hunting ahead would only pile up candidates the blocked app cannot download, so both stages stop.
    if let Some(blocked) = facts.blocked {
        return Plan {
            actions: Vec::new(),
            paused: Some(blocked),
        };
    }

    let owned = scoped.iter().filter(|release| release.in_collection);
    let actions = owned
        .clone()
        .filter(|release| facts.search_on && Stage::Search.acts_on(release.status))
        .map(|release| Action::Hunt(release.id))
        .chain(
            owned
                .filter(|release| facts.transfer_on && Stage::Transfer.acts_on(release.status))
                .map(|release| Action::DownloadBest(release.id)),
        )
        .collect();
    Plan {
        actions,
        paused: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts() -> Facts {
        Facts {
            search_on: true,
            transfer_on: true,
            blocked: None,
        }
    }

    fn scoped(id: i64, status: ReleaseStatus) -> Scoped {
        Scoped {
            id: ReleaseId(id),
            status,
            in_collection: true,
        }
    }

    #[test]
    fn each_stage_feeds_its_own_statuses() {
        let releases = [
            scoped(1, ReleaseStatus::NotHunted),
            scoped(2, ReleaseStatus::CandidatesFound),
            scoped(3, ReleaseStatus::Complete),
        ];

        let both = plan(facts(), &releases);
        assert_eq!(
            both.actions,
            [
                Action::Hunt(ReleaseId(1)),
                Action::DownloadBest(ReleaseId(2))
            ]
        );
        assert_eq!(both.paused, None);

        let search_only = plan(
            Facts {
                transfer_on: false,
                ..facts()
            },
            &releases,
        );
        assert_eq!(search_only.actions, [Action::Hunt(ReleaseId(1))]);

        let transfer_only = plan(
            Facts {
                search_on: false,
                ..facts()
            },
            &releases,
        );
        assert_eq!(
            transfer_only.actions,
            [Action::DownloadBest(ReleaseId(2))],
            "the transfer stage waits for a release to have candidates"
        );
    }

    #[test]
    fn nothing_starts_with_both_stages_off() {
        let p = plan(
            Facts {
                search_on: false,
                transfer_on: false,
                ..facts()
            },
            &[scoped(1, ReleaseStatus::NotHunted)],
        );
        assert_eq!(
            p,
            Plan {
                actions: Vec::new(),
                paused: Some(Paused::BothStagesOff)
            }
        );
    }

    #[test]
    fn a_full_disk_or_a_missing_volume_pauses_everything() {
        let releases = [scoped(1, ReleaseStatus::NotHunted)];

        let full = plan(
            Facts {
                blocked: Some(Paused::DiskFull),
                ..facts()
            },
            &releases,
        );
        assert_eq!(full.paused, Some(Paused::DiskFull));
        assert!(
            full.actions.is_empty(),
            "searching ahead only piles up undownloadable candidates"
        );

        let offline = plan(
            Facts {
                blocked: Some(Paused::VolumeOffline),
                ..facts()
            },
            &releases,
        );
        assert_eq!(offline.paused, Some(Paused::VolumeOffline));
        assert!(offline.actions.is_empty());
    }

    #[test]
    fn a_manual_release_is_never_downloaded_unattended() {
        let manual = Scoped {
            id: ReleaseId(9),
            status: ReleaseStatus::CandidatesFound,
            in_collection: false,
        };
        let p = plan(facts(), &[manual]);
        assert!(p.actions.is_empty(), "auto stays in the collection");
    }
}
