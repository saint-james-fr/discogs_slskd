//! The disk journey's generated matrix: a real pick under every storage state the guard knows about.
//!
//! The axes are the volume (mounted or not) and the free space (enough or below the guard), crossed with the only
//! reachable recovery: an unmounted volume coming back and the pending file being written. The folder is the real
//! captured single WAV, so the assertion is about a file that really exists at the peer.

use dss_core::library::GB_BYTES;
use dss_testkit::World;
use dss_testkit::corpus::{self, OfferRecord};

/// The volume the library sits on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Volume {
    Mounted,
    Unmounted,
}

/// Free space on that volume.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Space {
    Enough,
    FullBelowGuard,
}

/// Whether the failure is repaired and the pending work runs again.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Recovery {
    None,
    /// Only reachable for an unmounted volume: the volume is remounted and the held file is written.
    Remount,
}

#[derive(Debug, Clone, Copy)]
struct Case {
    volume: Volume,
    space: Space,
    recovery: Recovery,
}

impl Case {
    fn id(self) -> String {
        let volume = match self.volume {
            Volume::Mounted => "mounted",
            Volume::Unmounted => "unmounted",
        };
        let space = match self.space {
            Space::Enough => "space",
            Space::FullBelowGuard => "no-space",
        };
        let recovery = match self.recovery {
            Recovery::None => "held",
            Recovery::Remount => "remounted",
        };
        format!("{volume}/{space}/{recovery}")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Expect {
    /// The file reaches the library.
    Filed,
    /// The guard holds the transfer and nothing is written.
    Held,
    /// The volume is away: filing is paused, and the source is not blamed.
    Paused,
}

#[test]
fn the_disk_journey_matrix() {
    let cases = cases();
    assert!(!cases.is_empty(), "the matrix is empty");
    let offer = fixture().expect("the committed curated offers load");
    let mut failures = Vec::new();
    for case in &cases {
        if let Err(failure) = run(*case, &offer) {
            failures.push(format!("{}: {failure}", case.id()));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} disk cases failed:\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n")
    );
    let manifest = corpus::coverage().expect("the committed coverage manifest loads");
    let entry = manifest
        .journey("disk")
        .expect("disk is in the coverage manifest");
    assert_eq!(
        usize::try_from(entry.cases).unwrap_or(usize::MAX),
        cases.len(),
        "the coverage manifest's disk case count is stale"
    );
}

/// The full product of the declared axes, minus the remount of a disk that was never unmounted.
fn cases() -> Vec<Case> {
    let mut cases = Vec::new();
    for volume in [Volume::Mounted, Volume::Unmounted] {
        for space in [Space::Enough, Space::FullBelowGuard] {
            cases.push(Case {
                volume,
                space,
                recovery: Recovery::None,
            });
            // A remount only finds room to write when the disk was never full.
            if volume == Volume::Unmounted && space == Space::Enough {
                cases.push(Case {
                    volume,
                    space,
                    recovery: Recovery::Remount,
                });
            }
        }
    }
    cases
}

fn fixture() -> Result<OfferRecord, String> {
    corpus::curated()
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|offer| offer.search == "curated-nulljackal")
        .ok_or_else(|| "the Le Knight Club case is missing".to_owned())
}

fn expected(case: Case) -> Expect {
    if case.recovery == Recovery::Remount {
        return Expect::Filed;
    }
    if case.volume == Volume::Unmounted {
        return Expect::Paused;
    }
    match case.space {
        Space::FullBelowGuard => Expect::Held,
        Space::Enough => Expect::Filed,
    }
}

fn run(case: Case, offer: &OfferRecord) -> Result<(), String> {
    let expectation = expected(case);
    let mut world = World::new();
    if case.space == Space::FullBelowGuard {
        world.set_disk_free_bytes(GB_BYTES);
    }
    if case.volume == Volume::Unmounted {
        world.set_volumes_readable(false);
    }
    world.slskd().replay(vec![offer.peer_answer()]);
    let found = world.lookup(&offer.query, offer.mode.lookup_mode());
    let suggestion = found
        .suggestions
        .first()
        .ok_or("the folder is not offered")?;
    let id = world.try_download_suggestion(suggestion, None)?;
    world.run_until_idle();

    if case.recovery == Recovery::Remount {
        world.set_volumes_readable(true);
        world.advance(std::time::Duration::from_secs(31));
        world.run_until_idle();
    }

    let view = world.view(id);
    let filed = view.summary.rollup.filed;
    let files = world.library_files().len();
    match expectation {
        Expect::Filed => {
            if filed == 1 && files == 1 {
                Ok(())
            } else {
                Err(format!(
                    "expected the file in the library, filed={filed}, files={files}"
                ))
            }
        }
        Expect::Held => {
            if filed == 0 && files == 0 {
                Ok(())
            } else {
                Err(format!(
                    "expected the transfer held, filed={filed}, files={files}"
                ))
            }
        }
        Expect::Paused => {
            let failed_over = world
                .history(id)
                .iter()
                .any(|entry| matches!(entry, domain::History::FailedOver { .. }));
            if filed == 0 && files == 0 && !failed_over {
                Ok(())
            } else {
                Err(format!(
                    "expected filing paused, filed={filed}, files={files}, failed_over={failed_over}"
                ))
            }
        }
    }
}
