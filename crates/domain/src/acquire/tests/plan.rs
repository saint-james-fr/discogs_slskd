//! The release page's plan: what its Download would queue, and the picks it sends back.

use super::{ctx, release_with_source};
use crate::input::Input;
use crate::peer::PeerFilters;
use crate::release::TransferState;
use crate::search::RankRules;
use crate::source::{FoundBy, Source, SourceFile};
use crate::values::{PeerName, Position, Timestamp, TransferId};
use crate::{LeftOutReason, MixPick, Release, decide, plan_gaps};

/// A complete MP3 320 copy of every track, for the tests where the FLAC folder is only partial.
fn add_complete_mp3_source(release: &mut Release) {
    release.sources.push(Source {
        peer: PeerName("mp3".into()),
        directory: "Music\\Artist\\Album Mp3".into(),
        files: (0..release.tracks.len())
            .map(|index| SourceFile {
                path: format!("Music\\Artist\\Album Mp3\\{index} Track {}.mp3", index + 1),
                size: 9_600_000,
                extension: "mp3".into(),
                bit_rate: Some(320),
                bit_depth: None,
                sample_rate: None,
                length_secs: Some(200),
            })
            .collect(),
        free_slot: true,
        upload_speed: 1,
        queue_length: 0,
        match_score: 1000,
        found_by: FoundBy::ReleaseSearch,
        rejected_at: None,
    });
}

#[test]
pub(crate) fn plan_picks_the_best_tier_for_each_track() {
    let mut release = release_with_source();
    // The FLAC folder loses track 3; the complete MP3 is ranked first (it covers the most), but each track takes
    // the best tier that holds it.
    release.sources[0].files.pop();
    add_complete_mp3_source(&mut release);

    let plan = plan_gaps(&release, RankRules::DEFAULT, &PeerFilters::default());

    assert_eq!(
        plan.picks
            .iter()
            .map(|pick| pick.peer.0.as_str())
            .collect::<Vec<_>>(),
        ["keeper", "keeper", "mp3"]
    );
    assert!(plan.left_out.is_empty());
    assert_eq!(plan.total_bytes, 1 + 1 + 9_600_000);
}

#[test]
pub(crate) fn plan_leaves_out_a_track_only_below_the_floor() {
    let release = release_with_source();
    let floor = RankRules {
        floor: Some(crate::QualityTier::Wav),
        ..RankRules::DEFAULT
    };

    let plan = plan_gaps(&release, floor, &PeerFilters::default());

    assert!(plan.picks.is_empty());
    assert_eq!(plan.left_out.len(), 3);
    assert!(
        plan.left_out
            .iter()
            .all(|left| left.reason == LeftOutReason::BelowFloor)
    );
}

#[test]
pub(crate) fn plan_reports_a_track_no_source_holds() {
    let mut release = release_with_source();
    release.sources[0].files.pop();

    let plan = plan_gaps(&release, RankRules::DEFAULT, &PeerFilters::default());

    assert_eq!(plan.picks.len(), 2);
    assert_eq!(plan.left_out.len(), 1);
    assert_eq!(plan.left_out[0].position, Position("3".into()));
    assert_eq!(plan.left_out[0].reason, LeftOutReason::NoSource);
}

#[test]
pub(crate) fn plan_skips_a_track_already_transferring() {
    let mut release = release_with_source();
    release.transfers.push(crate::release::Transfer {
        id: TransferId("1:2".into()),
        track: Position("2".into()),
        peer: PeerName("keeper".into()),
        remote_path: "Music\\Artist\\Album\\1 Track 2.flac".into(),
        state: TransferState::InProgress { bytes: 1 },
    });

    let plan = plan_gaps(&release, RankRules::DEFAULT, &PeerFilters::default());

    assert_eq!(
        plan.picks
            .iter()
            .map(|pick| pick.position.0.as_str())
            .collect::<Vec<_>>(),
        ["1", "3"]
    );
    assert!(plan.left_out.is_empty());
}

#[test]
pub(crate) fn download_picks_accepts_a_second_folder_from_the_same_peer() {
    let mut release = release_with_source();
    release.sources[0].files.pop();
    release.sources.push(Source {
        peer: PeerName("keeper".into()),
        directory: "Music\\Artist\\Album Alt".into(),
        files: vec![SourceFile {
            path: "Music\\Artist\\Album Alt\\2 Track 3.flac".into(),
            size: 1,
            extension: "flac".into(),
            bit_rate: None,
            bit_depth: None,
            sample_rate: None,
            length_secs: Some(200),
        }],
        free_slot: true,
        upload_speed: 1,
        queue_length: 0,
        match_score: 1000,
        found_by: FoundBy::TrackSearch(Position("3".into())),
        rejected_at: None,
    });

    let plan = plan_gaps(&release, RankRules::DEFAULT, &PeerFilters::default());
    let picks: Vec<MixPick> = plan
        .picks
        .iter()
        .map(|pick| MixPick {
            position: pick.position.clone(),
            peer: pick.peer.clone(),
            remote_path: pick.remote_path.clone(),
        })
        .collect();

    assert!(
        decide(
            &release,
            Input::DownloadPicks {
                picks,
                whole_release: false,
            },
            &ctx(),
        )
        .is_ok()
    );
}

#[test]
pub(crate) fn download_picks_queues_the_files_and_marks_the_release() {
    let release = release_with_source();
    let picks = || {
        vec![MixPick {
            position: Position("1".into()),
            peer: PeerName("keeper".into()),
            remote_path: "Music\\Artist\\Album\\0 Track 1.flac".into(),
        }]
    };

    let whole = decide(
        &release,
        Input::DownloadPicks {
            picks: picks(),
            whole_release: true,
        },
        &ctx(),
    )
    .unwrap();
    assert_eq!(whole.jobs.len(), 1);
    assert_eq!(whole.release.download_requested_at, Some(Timestamp(0)));

    let picked = decide(
        &release,
        Input::DownloadPicks {
            picks: picks(),
            whole_release: false,
        },
        &ctx(),
    )
    .unwrap();
    assert_eq!(
        picked.release.download_requested_at, None,
        "a cherry-pick must not let a later search take the whole album"
    );
}
