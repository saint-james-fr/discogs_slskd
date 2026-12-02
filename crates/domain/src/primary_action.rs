//! Hero primary on the release page: one outcome verb (Download, Take anyway, Cancel, Unskip).

use crate::acquire::{GapPlan, LeftOutReason};
use crate::rollup::{ReleaseStatus, Rollup};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PrimaryKind {
    Download,
    TakeAnyway,
    Cancel,
    Unskip,
    None,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrimaryAction {
    pub kind: PrimaryKind,
    pub label: String,
}

/// Same priority table as the release page hero (Hunt stays on the metrics tile).
pub fn primary_action(status: ReleaseStatus, rollup: Rollup, plan: &GapPlan) -> PrimaryAction {
    if status == ReleaseStatus::NothingWanted {
        return PrimaryAction {
            kind: PrimaryKind::Unskip,
            label: "Unskip & hunt".to_owned(),
        };
    }
    if rollup.wanted_missing == 0 {
        return PrimaryAction {
            kind: PrimaryKind::None,
            label: String::new(),
        };
    }
    if !plan.picks.is_empty() {
        return PrimaryAction {
            kind: PrimaryKind::Download,
            label: format!("Download {}", plan.picks.len()),
        };
    }
    if plan
        .left_out
        .iter()
        .any(|left| left.reason == LeftOutReason::BelowFloor)
    {
        return PrimaryAction {
            kind: PrimaryKind::TakeAnyway,
            label: "Take anyway".to_owned(),
        };
    }
    if rollup.active_transfers > 0 {
        return PrimaryAction {
            kind: PrimaryKind::Cancel,
            label: "Cancel downloads".to_owned(),
        };
    }
    PrimaryAction {
        kind: PrimaryKind::None,
        label: String::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::acquire::{GapPlan, LeftOut};
    use crate::rollup::Rollup;
    use crate::values::Position;

    #[test]
    fn unskip_when_skipped() {
        let rollup = Rollup {
            skipped: true,
            wanted_missing: 3,
            ..Rollup::default()
        };
        let action = primary_action(ReleaseStatus::NothingWanted, rollup, &GapPlan::default());
        assert_eq!(action.kind, PrimaryKind::Unskip);
    }

    #[test]
    fn take_anyway_when_below_floor_leftout() {
        let rollup = Rollup {
            wanted_missing: 1,
            ..Rollup::default()
        };
        let plan = GapPlan {
            left_out: vec![LeftOut {
                position: Position("1".to_owned()),
                reason: LeftOutReason::BelowFloor,
            }],
            ..GapPlan::default()
        };
        let action = primary_action(ReleaseStatus::Hunting, rollup, &plan);
        assert_eq!(action.kind, PrimaryKind::TakeAnyway);
    }
}
