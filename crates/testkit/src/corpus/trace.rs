//! Why a download decision went the way it did, in words a failing generated case can print.
//!
//! This is a view of a release, not a second implementation of the rule: it reads the same ranked candidates the
//! release page reads (`ReleaseDetail`, built by `core::release::summary`), so what it says about coverage and
//! verification is what the app itself would show.

use std::fmt::Write as _;

use dss_core::release::ReleaseDetail;

/// A block listing the wanted-missing tracks each candidate holds, whether its file verifies, its tier and the
/// floor verdict, plus the refusal that ended the decision.
pub fn explain_download(detail: &ReleaseDetail, refusal: &str) -> String {
    let mut out = String::new();
    writeln!(out, "refusal: {refusal}").expect("formatting into a String");
    let wanted: Vec<usize> = detail
        .tracks
        .iter()
        .enumerate()
        .filter(|(_, track)| track.wanted && !track.outcome.is_filed())
        .map(|(index, _)| index)
        .collect();
    writeln!(
        out,
        "wanted and missing: {} of {} tracks; {} candidate(s)",
        wanted.len(),
        detail.tracks.len(),
        detail.candidates.len()
    )
    .expect("formatting into a String");
    for (rank, candidate) in detail.candidates.iter().enumerate() {
        let covers = wanted
            .iter()
            .filter(|index| candidate.covers.get(**index).copied().unwrap_or(false))
            .count();
        let verified = wanted
            .iter()
            .filter(|index| candidate.verified.get(**index).copied().unwrap_or(false))
            .count();
        writeln!(
            out,
            "#{} {} {:?} check={:?} below_floor={} partial={} covers {covers}/{} verified {verified}",
            rank + 1,
            candidate.peer.0,
            candidate.tier,
            candidate.check,
            candidate.below_floor,
            candidate.partial,
            wanted.len()
        )
        .expect("formatting into a String");
        for index in &wanted {
            if candidate.covers.get(*index).copied().unwrap_or(false)
                && !candidate.verified.get(*index).copied().unwrap_or(false)
            {
                let track = &detail.tracks[*index];
                writeln!(
                    out,
                    "    track {:?} {:?}: held but not verified",
                    track.position, track.title
                )
                .expect("formatting into a String");
            }
        }
    }
    out
}
