//! Acquisition rank, the size check and the resolution helpers, ported as data from `acquire-rank`,
//! `resolution`, `transcode-check` (the size part) and the ranking half of `search-scoring` (M2-U3).
//!
//! Cases not here, and where they went:
//! - `resolution` mix plans and recommendations (`recommendationForPlan`, `getResolution().mix`): the release
//!   page's comparison, M2-U7. `tracklistOf` and `readStoredTracklist`: the Discogs adapter (M1) owns them.
//! - `search-scoring` "keeps only the best folder from each peer" and the cap: `decide` keeps sources, so the
//!   table tests in `hunting.rs` cover them.
//! - `transcode-check` ffmpeg verdicts: M3. "Maps rows written before the check existed": nothing is stored,
//!   the check runs on read.
#![cfg(test)]

use domain::search::{
    FileCheck, RankRules, SourceCheck, TierOrder, check_file, check_source, comparison_columns,
    expected_file_count, is_contested, is_incomplete, rank_sources,
};
use domain::{
    FoundBy, QualityTier, Release, ReleaseBuilder, ReleaseId, Source, SourceFile, Timestamp,
};

const FOUR_MINUTES: u32 = 240;

/// An MP3 of `length` seconds whose size implies `kbps`, claiming `claimed`.
fn lossy(kbps: u64, claimed: Option<u32>, length: Option<u32>) -> SourceFile {
    SourceFile {
        path: "Music\\X\\01 Track.mp3".into(),
        size: kbps * 1000 * u64::from(length.unwrap_or_default()) / 8,
        extension: "mp3".into(),
        bit_rate: claimed,
        bit_depth: None,
        sample_rate: None,
        length_secs: length,
    }
}

/// A 16-bit 44.1 kHz FLAC of four minutes whose size implies `kbps`.
fn flac(kbps: u64) -> SourceFile {
    SourceFile {
        path: "Music\\X\\01 Track.flac".into(),
        size: kbps * 1000 * u64::from(FOUR_MINUTES) / 8,
        extension: "flac".into(),
        bit_rate: None,
        bit_depth: Some(16),
        sample_rate: Some(44_100),
        length_secs: Some(FOUR_MINUTES),
    }
}

fn check(file: &SourceFile) -> FileCheck {
    check_file(file, file.length_secs)
}

type Verdict = (SourceCheck, u32, u32);

fn verdict(files: &[SourceFile]) -> Verdict {
    let checks: Vec<FileCheck> = files.iter().map(check).collect();
    let verdict = check_source(&checks);
    (verdict.check, verdict.checked_files, verdict.flagged_files)
}

#[test]
fn file_check() {
    let cases = [
        (
            "size matches the bitrate",
            lossy(320, Some(320), Some(FOUR_MINUTES)),
            FileCheck::Ok,
        ),
        (
            "far below the bitrate",
            lossy(192, Some(320), Some(FOUR_MINUTES)),
            FileCheck::Contradicted,
        ),
        (
            "a VBR shortfall",
            lossy(256, Some(320), Some(FOUR_MINUTES)),
            FileCheck::Ok,
        ),
        (
            "below 160 kbps",
            lossy(96, Some(128), Some(FOUR_MINUTES)),
            FileCheck::Unchecked,
        ),
        (
            "no bitrate",
            lossy(320, None, Some(FOUR_MINUTES)),
            FileCheck::Unchecked,
        ),
        ("normal FLAC", flac(800), FileCheck::Ok),
        ("FLAC far too small", flac(192), FileCheck::Inferred),
        (
            "FLAC without bit depth",
            SourceFile {
                bit_depth: None,
                ..flac(192)
            },
            FileCheck::Unchecked,
        ),
        (
            "no duration",
            lossy(192, Some(320), None),
            FileCheck::Unchecked,
        ),
        (
            "too short to judge",
            lossy(192, Some(320), Some(20)),
            FileCheck::Unchecked,
        ),
    ];
    for (name, file, expected) in cases {
        assert_eq!(check(&file), expected, "{name}");
    }
}

#[test]
fn a_missing_peer_length_falls_back_to_discogs() {
    let file = lossy(192, Some(320), Some(FOUR_MINUTES));
    let without = SourceFile {
        length_secs: None,
        ..file
    };
    assert_eq!(check_file(&without, None), FileCheck::Unchecked);
    assert_eq!(
        check_file(&without, Some(FOUR_MINUTES)),
        FileCheck::Contradicted
    );
}

#[test]
fn source_check() {
    let good = || lossy(320, Some(320), Some(FOUR_MINUTES));
    let cases: [(&str, Vec<SourceFile>, Verdict); 6] = [
        (
            "every file fits",
            vec![good(), lossy(318, Some(320), Some(FOUR_MINUTES)), good()],
            (SourceCheck::Clean, 3, 0),
        ),
        (
            "one lossy file contradicts",
            vec![
                good(),
                good(),
                good(),
                good(),
                lossy(192, Some(320), Some(FOUR_MINUTES)),
            ],
            (SourceCheck::Suspect, 5, 1),
        ),
        (
            "small FLACs are a question",
            vec![flac(192), flac(192), flac(800)],
            (SourceCheck::Unverified, 3, 2),
        ),
        (
            "never clean with a flagged FLAC",
            vec![flac(192), flac(800), flac(800), flac(800), flac(800)],
            (SourceCheck::Unverified, 5, 1),
        ),
        (
            "nothing checkable",
            vec![
                lossy(320, None, Some(FOUR_MINUTES)),
                lossy(320, Some(320), None),
            ],
            (SourceCheck::Unverified, 0, 0),
        ),
        (
            "too little checkable",
            [good(), good()]
                .into_iter()
                .chain((0..8).map(|_| lossy(320, None, Some(FOUR_MINUTES))))
                .collect(),
            (SourceCheck::Unverified, 2, 0),
        ),
    ];
    for (name, files, expected) in cases {
        assert_eq!(verdict(&files), expected, "{name}");
    }
}

/// A source whose files are all of one tier, named "0n Track n", size unchecked unless `checked`.
#[derive(Clone)]
struct Seed {
    peer: &'static str,
    tier: QualityTier,
    files: usize,
    speed: u64,
    free_slot: bool,
    queue: u32,
    score: u16,
    checked: bool,
    titles: Option<Vec<&'static str>>,
}

fn seed(peer: &'static str, tier: QualityTier, files: usize) -> Seed {
    Seed {
        peer,
        tier,
        files,
        speed: 100,
        free_slot: true,
        queue: 0,
        score: 1000,
        checked: false,
        titles: None,
    }
}

fn source(seed: &Seed) -> Source {
    let (extension, bit_rate, kbps) = match seed.tier {
        QualityTier::Wav => ("wav", None, 1411),
        QualityTier::Flac => ("flac", None, 900),
        QualityTier::Alac => ("alac", None, 900),
        QualityTier::Mp3High => ("mp3", Some(320), 320),
        QualityTier::Mp3Low => ("mp3", Some(192), 192),
        QualityTier::Other => ("ogg", None, 192),
    };
    let directory = format!("Music\\{}", seed.peer);
    let titles: Vec<String> = seed.titles.as_ref().map_or_else(
        || (1..=seed.files).map(|n| format!("Track {n}")).collect(),
        |titles| titles.iter().map(|title| (*title).to_owned()).collect(),
    );
    Source {
        peer: seed.peer.into(),
        directory: directory.clone(),
        files: titles
            .iter()
            .enumerate()
            .map(|(index, title)| SourceFile {
                path: format!("{directory}\\{:02} {title}.{extension}", index + 1),
                size: kbps * 1000 * u64::from(FOUR_MINUTES) / 8,
                extension: extension.into(),
                bit_rate,
                bit_depth: (bit_rate.is_none()).then_some(16),
                sample_rate: (bit_rate.is_none()).then_some(44_100),
                length_secs: seed.checked.then_some(FOUR_MINUTES),
            })
            .collect(),
        free_slot: seed.free_slot,
        upload_speed: seed.speed,
        queue_length: seed.queue,
        match_score: seed.score,
        found_by: FoundBy::ReleaseSearch,
        rejected_at: None,
    }
}

/// `tracks` titled "Track 1".."Track n", hunting, holding `seeds`. No tracks: a release without a tracklist.
fn release(tracks: usize, seeds: &[Seed]) -> Release {
    let positions: Vec<String> = (1..=tracks).map(|n| n.to_string()).collect();
    let positions: Vec<&str> = positions.iter().map(String::as_str).collect();
    let mut release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&positions)
        .hunting(Timestamp(0));
    if tracks == 0 {
        release = ReleaseBuilder::new(ReleaseId(1));
    }
    let mut release = release.build().unwrap_or_else(|error| panic!("{error}"));
    for (track, n) in release.tracks.iter_mut().zip(1..) {
        track.title = format!("Track {n}");
    }
    release.sources = seeds.iter().map(source).collect();
    release
}

fn order(release: &Release, rules: RankRules) -> Vec<String> {
    rank_sources(release, rules, &domain::PeerFilters::default())
        .iter()
        .map(|ranked| ranked.source.peer.0.clone())
        .collect()
}

fn default_order(release: &Release) -> Vec<String> {
    order(release, RankRules::DEFAULT)
}

#[test]
fn coverage_outranks_tier_when_the_tracklist_is_known() {
    let r = release(
        8,
        &[
            seed("wav", QualityTier::Wav, 1),
            seed("flac", QualityTier::Flac, 8),
        ],
    );
    let ranked = rank_sources(&r, RankRules::DEFAULT, &domain::PeerFilters::default());
    assert_eq!(default_order(&r), ["flac", "wav"]);
    assert_eq!(ranked[0].covered(), Some(8));
    assert_eq!(ranked[1].covered(), Some(1));
    assert_eq!((ranked[0].rank, ranked[1].rank), (1, 2));
}

#[test]
fn tier_decides_between_equal_coverage() {
    let cases: [(&str, Vec<Seed>, &[&str]); 4] = [
        (
            "flac above a faster mp3",
            vec![
                Seed {
                    speed: 9999,
                    ..seed("mp3", QualityTier::Mp3High, 4)
                },
                Seed {
                    speed: 10,
                    ..seed("flac", QualityTier::Flac, 4)
                },
            ],
            &["flac", "mp3"],
        ),
        (
            "wav before flac by default",
            vec![
                seed("flac", QualityTier::Flac, 4),
                seed("wav", QualityTier::Wav, 4),
            ],
            &["wav", "flac"],
        ),
        (
            "an unverified flac above a clean mp3",
            vec![
                Seed {
                    checked: true,
                    ..seed("mp3", QualityTier::Mp3High, 4)
                },
                seed("flac", QualityTier::Flac, 4),
            ],
            &["flac", "mp3"],
        ),
        (
            "a verified size above a better score at one tier",
            vec![
                Seed {
                    score: 1250,
                    ..seed("unverified", QualityTier::Mp3High, 4)
                },
                Seed {
                    checked: true,
                    ..seed("clean", QualityTier::Mp3High, 4)
                },
            ],
            &["clean", "unverified"],
        ),
    ];
    for (name, seeds, expected) in cases {
        assert_eq!(default_order(&release(4, &seeds)), expected, "{name}");
    }
}

#[test]
fn the_tier_order_comes_from_settings() {
    let flac_first = TierOrder::new([
        QualityTier::Flac,
        QualityTier::Wav,
        QualityTier::Alac,
        QualityTier::Mp3High,
        QualityTier::Mp3Low,
        QualityTier::Other,
    ])
    .unwrap_or_else(|| panic!("a permutation"));
    let rules = RankRules {
        tier_order: flac_first,
        floor: None,
    };
    let r = release(
        4,
        &[
            seed("wav", QualityTier::Wav, 4),
            seed("flac", QualityTier::Flac, 4),
        ],
    );
    assert_eq!(order(&r, rules), ["flac", "wav"]);
    assert_eq!(TierOrder::new([QualityTier::Flac; 6]), None);
}

#[test]
fn the_floor_flags_lower_tiers_and_ranks_them_last() {
    let order = TierOrder::DEFAULT;
    let floor = Some(QualityTier::Mp3High);
    assert!(!order.clears(QualityTier::Mp3Low, floor));
    assert!(order.clears(QualityTier::Mp3High, floor));
    assert!(order.clears(QualityTier::Flac, floor));
    assert!(order.clears(QualityTier::Mp3Low, None));

    let rules = RankRules {
        floor,
        ..RankRules::DEFAULT
    };
    let r = release(
        4,
        &[
            seed("low", QualityTier::Mp3Low, 4),
            seed("high", QualityTier::Mp3High, 2),
        ],
    );
    let ranked = rank_sources(&r, rules, &domain::PeerFilters::default());
    let flags: Vec<(&str, bool)> = ranked
        .iter()
        .map(|s| (s.source.peer.0.as_str(), s.below_floor))
        .collect();
    assert_eq!(flags, [("high", false), ("low", true)]);
}

#[test]
fn ties_break_on_speed_then_free_slot_then_queue() {
    let cases: [(Seed, Seed); 3] = [
        (
            Seed {
                speed: 500,
                ..seed("a", QualityTier::Flac, 4)
            },
            Seed {
                speed: 10,
                ..seed("b", QualityTier::Flac, 4)
            },
        ),
        (
            seed("a", QualityTier::Flac, 4),
            Seed {
                free_slot: false,
                ..seed("b", QualityTier::Flac, 4)
            },
        ),
        (
            Seed {
                queue: 2,
                ..seed("a", QualityTier::Flac, 4)
            },
            Seed {
                queue: 50,
                ..seed("b", QualityTier::Flac, 4)
            },
        ),
    ];
    for (better, worse) in cases {
        assert_eq!(default_order(&release(4, &[worse, better])), ["a", "b"]);
    }
}

#[test]
fn without_a_tracklist_a_partial_copy_ranks_below_the_full_folder_of_its_tier() {
    let cases: [(&str, Vec<Seed>, &[&str]); 3] = [
        (
            "single below album",
            vec![
                seed("single", QualityTier::Flac, 1),
                seed("full", QualityTier::Flac, 4),
            ],
            &["full", "single"],
        ),
        (
            "one extra file is not a partial copy: speed decides",
            vec![
                Seed {
                    speed: 1,
                    ..seed("fuller", QualityTier::Flac, 5)
                },
                Seed {
                    speed: 500,
                    ..seed("same", QualityTier::Flac, 4)
                },
            ],
            &["same", "fuller"],
        ),
        (
            "a cross-tier trade-off stays with the tier",
            vec![
                seed("mp3", QualityTier::Mp3High, 4),
                seed("flac", QualityTier::Flac, 1),
            ],
            &["flac", "mp3"],
        ),
    ];
    for (name, seeds, expected) in cases {
        let r = release(0, &seeds);
        assert_eq!(default_order(&r), expected, "{name}");
        assert!(
            rank_sources(&r, RankRules::DEFAULT, &domain::PeerFilters::default())
                .iter()
                .all(|s| s.covered().is_none())
        );
    }
}

#[test]
fn a_suspect_source_ranks_below_a_clean_one_of_a_lower_tier() {
    let mut r = release(
        4,
        &[
            seed("flac", QualityTier::Flac, 4),
            Seed {
                checked: true,
                ..seed("mp3", QualityTier::Mp3High, 4)
            },
        ],
    );
    r.sources[0].files[0] = SourceFile {
        path: "Music\\flac\\01 Track 1.mp3".into(),
        ..lossy(192, Some(320), Some(FOUR_MINUTES))
    };
    let ranked = rank_sources(&r, RankRules::DEFAULT, &domain::PeerFilters::default());
    assert_eq!(default_order(&r), ["mp3", "flac"]);
    assert_eq!(ranked[1].verdict.check, SourceCheck::Suspect);
}

#[test]
fn expected_file_count_and_incomplete() {
    assert_eq!(expected_file_count(&[1, 9, 9, 10, 12], None), Some(9));
    assert_eq!(expected_file_count(&[4, 11], None), Some(4));
    assert_eq!(expected_file_count(&[1, 1, 1], None), None);
    assert_eq!(expected_file_count(&[], None), None);
    assert_eq!(
        expected_file_count(&[3, 3], Some(2)),
        Some(2),
        "the release's own count wins"
    );
    assert_eq!(
        expected_file_count(&[3, 3], Some(0)),
        Some(3),
        "an empty tracklist says nothing"
    );

    assert!(is_incomplete(4, Some(11)));
    assert!(is_incomplete(1, Some(7)));
    assert!(!is_incomplete(10, Some(11)));
    assert!(!is_incomplete(1, None));
    assert!(
        !is_incomplete(2, Some(2)),
        "a single is never missing a disk"
    );
}

fn contested(tracks: usize, seeds: &[Seed]) -> bool {
    let r = release(tracks, seeds);
    is_contested(
        &rank_sources(&r, RankRules::DEFAULT, &domain::PeerFilters::default()),
        &r.tracks,
    )
}

#[test]
fn contested_needs_a_short_top_and_a_fuller_other_tier() {
    use QualityTier::{Flac, Mp3High, Mp3Low};
    let cases: [(&str, Vec<Seed>, bool); 6] = [
        (
            "flac single against a full mp3 album",
            vec![seed("a", Flac, 1), seed("b", Mp3High, 7)],
            true,
        ),
        (
            "a complete flac that mp3 merely outnumbers",
            vec![seed("a", Flac, 7), seed("b", Mp3High, 9)],
            false,
        ),
        (
            "same tier one file apart",
            vec![seed("a", Flac, 4), seed("b", Flac, 5)],
            false,
        ),
        (
            "the lower tier has fewer files too",
            vec![seed("a", Flac, 8), seed("b", Mp3High, 3)],
            false,
        ),
        (
            "nobody offers more than one file",
            vec![seed("a", Flac, 1), seed("b", Mp3High, 1)],
            false,
        ),
        (
            "without a tracklist the peer median decides",
            vec![
                seed("a", Mp3High, 2),
                seed("b", Mp3Low, 3),
                seed("c", Mp3Low, 3),
            ],
            true,
        ),
    ];
    for (name, seeds, expected) in cases {
        assert_eq!(contested(0, &seeds), expected, "{name}");
    }
    assert!(
        !contested(0, &[seed("only", Flac, 1)]),
        "one source has nothing to trade against"
    );
}

#[test]
fn the_release_track_count_settles_a_longer_edition() {
    use QualityTier::{Mp3High, Mp3Low};
    let seeds = [
        seed("a", Mp3High, 2),
        seed("b", Mp3Low, 3),
        seed("c", Mp3Low, 3),
    ];
    assert!(contested(0, &seeds));
    assert!(!contested(2, &seeds));
}

#[test]
fn with_the_tracklist_a_full_lower_tier_leads_and_nothing_is_contested() {
    let r = release(
        8,
        &[
            seed("a", QualityTier::Flac, 1),
            seed("b", QualityTier::Mp3High, 8),
        ],
    );
    let ranked = rank_sources(&r, RankRules::DEFAULT, &domain::PeerFilters::default());
    assert_eq!(
        ranked[0].source.peer.0, "b",
        "coverage first: the full album leads"
    );
    assert!(!is_contested(&ranked, &r.tracks));
}

#[test]
fn a_short_top_against_a_peer_that_covers_more_wanted_tracks_is_contested() {
    // New Order, "Fine Time": the FLAC holds A, an untagged pair holds the B side, and a 320 folder of four
    // unrelated files covers nothing — so it is not contested on coverage.
    let titled = |peer, tier, files, titles: &[&'static str]| Seed {
        titles: Some(titles.to_vec()),
        ..seed(peer, tier, files)
    };
    let mut r = release(
        3,
        &[
            titled("happily", QualityTier::Flac, 1, &["Fine Time"]),
            titled(
                "early",
                QualityTier::Other,
                2,
                &["Don't Do It", "Fine Line"],
            ),
            titled(
                "sekhu",
                QualityTier::Mp3High,
                4,
                &["Unrelated 1", "Unrelated 2", "Unrelated 3", "Unrelated 4"],
            ),
        ],
    );
    for (track, title) in r
        .tracks
        .iter_mut()
        .zip(["Fine Time", "Don't Do It", "Fine Line"])
    {
        track.title = title.into();
    }
    let ranked = rank_sources(&r, RankRules::DEFAULT, &domain::PeerFilters::default());
    let peers: Vec<&str> = ranked.iter().map(|s| s.source.peer.0.as_str()).collect();
    assert_eq!(peers, ["early", "happily", "sekhu"]);
    assert!(!is_contested(&ranked, &r.tracks));
}

#[test]
fn comparison_columns_skip_a_repeat_of_an_earlier_folder() {
    let titled = |peer, tier, titles: &[&'static str]| Seed {
        titles: Some(titles.to_vec()),
        ..seed(peer, tier, titles.len())
    };
    let all: Vec<&str> = vec![
        "Track 1", "Track 2", "Track 3", "Track 4", "Track 5", "Track 6", "Track 7", "Track 8",
    ];
    let r = release(
        8,
        &[
            titled("wav", QualityTier::Wav, &["Track 2"]),
            Seed {
                speed: 500,
                ..titled("flac-a", QualityTier::Flac, &all)
            },
            titled("flac-b", QualityTier::Flac, &all),
            titled("mp3", QualityTier::Mp3High, &all[..7]),
        ],
    );
    let ranked = rank_sources(&r, RankRules::DEFAULT, &domain::PeerFilters::default());
    let picked: Vec<&str> = comparison_columns(&ranked)
        .iter()
        .map(|s| s.source.peer.0.as_str())
        .collect();
    assert_eq!(picked, ["flac-a", "mp3", "wav"]);
}

/// The order with peer memory applied, which is what `decide` passes in production.
fn order_with(release: &Release, peers: &domain::PeerFilters) -> Vec<String> {
    rank_sources(release, RankRules::DEFAULT, peers)
        .iter()
        .map(|ranked| ranked.source.peer.0.clone())
        .collect()
}

/// S7: a peer that let a queue expire is offered after one that did not, at the same tier and coverage. This is the
/// point of remembering the burn at all — the user should not wait twice for the same peer.
#[test]
fn a_peer_that_burned_its_queue_ranks_lower() {
    // Two identical FLAC folders. "aaa-reliable" sorts first by name, so a clean record and no record agree; the
    // burn has to move it, which is what proves reputation is what did it.
    let r = release(
        3,
        &[
            seed("aaa-reliable", QualityTier::Flac, 3),
            seed("queue_burner", QualityTier::Flac, 3),
        ],
    );
    assert_eq!(
        default_order(&r),
        ["aaa-reliable", "queue_burner"],
        "no history: name order"
    );

    let mut peers = domain::PeerFilters::default();
    peers.queue_burns.insert("aaa-reliable".into(), 1);

    assert_eq!(
        order_with(&r, &peers),
        ["queue_burner", "aaa-reliable"],
        "one burn puts the peer behind a clean one, ahead of the name order"
    );
}

#[test]
fn reputation_goldens() {
    // Each case: how many burns, and where the burning peer lands against a clean one.
    let cases: [(u32, &[&str]); 4] = [
        (0, &["burner", "clean"]),
        (1, &["clean", "burner"]),
        (2, &["clean", "burner"]),
        // Only three tiers, so a long record cannot sink a peer further than the worst tier.
        (9, &["clean", "burner"]),
    ];
    for (burns, expected) in cases {
        let r = release(
            3,
            &[
                seed("burner", QualityTier::Flac, 3),
                seed("clean", QualityTier::Flac, 3),
            ],
        );
        let mut peers = domain::PeerFilters::default();
        if burns > 0 {
            peers.queue_burns.insert("burner".into(), burns);
        }
        assert_eq!(order_with(&r, &peers), expected, "{burns} burns");
    }
}

#[test]
fn a_burn_never_outranks_a_better_tier_or_more_coverage() {
    // Reputation is a tie-break, not an override: a clean MP3 must not beat a burned FLAC.
    let r = release(
        3,
        &[
            seed("clean_mp3", QualityTier::Mp3High, 3),
            seed("burned_flac", QualityTier::Flac, 3),
        ],
    );
    let mut peers = domain::PeerFilters::default();
    peers.queue_burns.insert("burned_flac".into(), 3);

    assert_eq!(
        order_with(&r, &peers),
        ["burned_flac", "clean_mp3"],
        "tier still comes first"
    );

    // And a burned peer holding the whole album still beats a clean peer holding one track.
    let r = release(
        4,
        &[
            seed("clean_partial", QualityTier::Flac, 1),
            seed("burned_full", QualityTier::Flac, 4),
        ],
    );
    assert_eq!(
        order_with(&r, &peers_marking("burned_full", 3)),
        ["burned_full", "clean_partial"],
        "coverage still comes first"
    );
}

/// Peer memory with one peer marked as having burned `burns` queues.
fn peers_marking(peer: &'static str, burns: u32) -> domain::PeerFilters {
    let mut peers = domain::PeerFilters::default();
    peers.queue_burns.insert(peer.into(), burns);
    peers
}
