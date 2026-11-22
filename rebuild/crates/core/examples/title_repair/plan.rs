//! The structured plan the title repair hands to a reviewer, and the tools that act on it.
//!
//! A plan is JSON: every examined release, every track, the file it is, and the title its name points at. The
//! reviewer edits it (`apply`, `proposed`) and `--apply-plan` writes it back into the store with an audit row each.
//! `--enrich-durations` and `--resolve-durations` fill in the one piece of evidence names cannot give: how long the
//! file actually lasts, against the duration Discogs gives the track.

use std::collections::HashMap;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use dss_core::clock::SystemClock;
use dss_core::collection::{DiscogsToken, HttpDiscogs};
use dss_core::library::read_audio;
use dss_core::library::track_title::{fold_text, title_names_file};
use rusqlite::Connection;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use super::{Release, Report, fetch, say};

/// One track of a release, as the plan shows it to the reviewer: what the store has, which file it is, and the title
/// Discogs gives that file. The reviewer edits `apply` or `proposed` and feeds the file back through `--apply-plan`.
#[derive(Serialize, Deserialize)]
pub(super) struct TrackLine {
    pub(super) position: String,
    pub(super) file: String,
    pub(super) path: String,
    pub(super) old_title: String,
    /// The title the file name points at, `None` when no title named it.
    pub(super) proposed: Option<String>,
    /// The Discogs position that title came from, so a shifted folder is visible in the plan.
    pub(super) discogs_position: Option<String>,
    /// How long the store says the track lasts, from Discogs.
    #[serde(default)]
    pub(super) discogs_duration_ms: Option<i64>,
    /// How long the file on disk actually lasts; filled by `--enrich-durations`, the one signal that survives a
    /// folder whose names are wrong.
    #[serde(default)]
    pub(super) file_duration_ms: Option<i64>,
    /// Jev's confidence in the title this line carries, when the line came from `--jev`.
    #[serde(default)]
    pub(super) jev_confidence: Option<f64>,
    #[serde(default = "apply_by_default")]
    pub(super) apply: bool,
}

fn apply_by_default() -> bool {
    true
}

#[derive(Serialize, Deserialize)]
pub(super) struct Plan {
    pub(super) db: String,
    pub(super) generated_at: i64,
    pub(super) releases: Vec<PlanRelease>,
}

#[derive(Serialize, Deserialize)]
pub(super) struct PlanRelease {
    pub(super) release_id: i64,
    pub(super) discogs_id: i64,
    pub(super) artist: String,
    pub(super) album: String,
    pub(super) folder: Option<String>,
    pub(super) filed: usize,
    pub(super) total: usize,
    pub(super) unpaired: usize,
    pub(super) source_release_id: Option<i64>,
    pub(super) refused: Option<String>,
    pub(super) tracks: Vec<TrackLine>,
}

/// Whether `new` only takes words away from `old`: the same words, with less around them. A cleanup strips a
/// filename prefix (`Taurus - 01 - Tranquility` → `Tranquility`); anything that changes the words themselves is not
/// applied, because that is a sign the file is filed on another row.
/// Whether a proposal is supported by evidence outside the model: the file name says the title, or the file truly
/// lasts as long as the Discogs track.
fn supported_by_evidence(new: &str, track: &TrackLine) -> bool {
    if title_names_file(new, &track.file) {
        return true;
    }
    match (track.file_duration_ms, track.discogs_duration_ms) {
        (Some(file), Some(discogs)) => (file - discogs).abs() <= DURATION_TOLERANCE_MS,
        _ => false,
    }
}

pub(super) fn is_cleanup(old: &str, new: &str) -> bool {
    let old = fold_text(old);
    let new = fold_text(new);
    !new.is_empty()
        && (old == new
            || old.ends_with(&format!(" {new}"))
            || old.starts_with(&format!("{new} "))
            || old.contains(&format!(" {new} ")))
}

/// The structured plan: every examined release, its tracks, and the title each file points at. A reviewer can set
/// `apply` to false on a line, or correct `proposed`, then feed the file back through `--apply-plan`.
#[expect(
    clippy::disallowed_methods,
    reason = "the plan is stamped with the wall clock; the app never reads this file"
)]
pub(super) fn plan_of(report: &Report, db: &Path) -> Plan {
    let mut releases: Vec<PlanRelease> = report
        .repaired
        .iter()
        .map(|outcome| PlanRelease {
            release_id: outcome.id,
            discogs_id: outcome.discogs,
            artist: outcome.artist.clone(),
            album: outcome.album.clone(),
            folder: outcome.folder.clone(),
            filed: outcome.filed,
            total: outcome.total,
            unpaired: outcome.unpaired,
            source_release_id: Some(outcome.source),
            refused: None,
            tracks: outcome
                .tracks
                .iter()
                .map(|track| TrackLine {
                    position: track.position.clone(),
                    file: track.file.clone(),
                    path: track.path.clone(),
                    old_title: track.old_title.clone(),
                    proposed: track.proposed.clone(),
                    discogs_position: track.discogs_position.clone(),
                    discogs_duration_ms: track.discogs_duration_ms,
                    file_duration_ms: track.file_duration_ms,
                    jev_confidence: track.jev_confidence,
                    apply: track.apply,
                })
                .collect(),
        })
        .collect();
    for refusal in &report.refused {
        releases.push(PlanRelease {
            release_id: refusal.id,
            discogs_id: refusal.discogs,
            artist: refusal.artist.clone(),
            album: refusal.album.clone(),
            folder: None,
            filed: 0,
            total: 0,
            unpaired: 0,
            source_release_id: None,
            refused: Some(refusal.reason.clone()),
            tracks: Vec::new(),
        });
    }
    Plan {
        db: db.display().to_string(),
        generated_at: SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| {
                i64::try_from(since.as_secs()).unwrap_or(i64::MAX)
            }),
        releases,
    }
}

/// Applies a reviewed plan: every line still marked `apply`, whose `old_title` is what the store holds, becomes an
/// `UPDATE` and an audit row in one transaction. A line whose title changed under the plan aborts the whole thing.
#[expect(
    clippy::disallowed_methods,
    reason = "the reviewed plan is applied straight to the store; it is an operator tool, not the app"
)]
pub(super) fn apply_plan(db: &Path, plan_path: &Path) -> Result<usize, Box<dyn std::error::Error>> {
    let text = std::fs::read_to_string(plan_path)?;
    let plan: Plan = serde_json::from_str(&text)?;
    let stamp = i64::try_from(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())?;
    let backup = PathBuf::from(format!("{}.bak-plan-{stamp}", db.display()));
    {
        let conn = Connection::open(db)?;
        conn.execute("VACUUM INTO ?1", [backup.to_string_lossy().into_owned()])?;
    }
    say(&format!("backup: {}", backup.display()));

    let mut conn = Connection::open(db)?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS title_repairs (
            id                INTEGER PRIMARY KEY,
            applied_at        INTEGER NOT NULL,
            release_id        INTEGER NOT NULL,
            discogs_id        INTEGER,
            position          TEXT NOT NULL,
            old_title         TEXT NOT NULL,
            new_title         TEXT NOT NULL,
            old_path          TEXT,
            new_path          TEXT,
            source_release_id INTEGER,
            decided_by        TEXT,
            confidence        REAL,
            run               TEXT
        );
        CREATE INDEX IF NOT EXISTS title_repairs_by_old_path ON title_repairs (old_path);",
    )?;

    let run = plan_path.to_string_lossy().into_owned();
    let transaction = conn.transaction()?;
    let mut applied = 0;
    for release in &plan.releases {
        for track in &release.tracks {
            if !track.apply {
                continue;
            }
            let Some(new) = &track.proposed else {
                continue;
            };
            if fold_text(new) == fold_text(&track.old_title) {
                continue;
            }
            // What may be written: a cleanup on a complete, fully paired folder, or a Jev decision the file name or
            // the duration actually supports. A model answer with no evidence is dropped, not trusted.
            let decided_by_jev = track.jev_confidence.is_some();
            if decided_by_jev {
                if !supported_by_evidence(new, track) {
                    continue;
                }
            } else if !(release.filed == release.total
                && release.unpaired == 0
                && is_cleanup(&track.old_title, new))
            {
                continue;
            }
            // Re-running the plan is safe: a line already written is a no-op, and a title that changed to something
            // else stops the whole transaction.
            let current: Option<String> = transaction
                .query_row(
                    "SELECT title FROM tracks WHERE release_id = ?1 AND position = ?2",
                    rusqlite::params![release.release_id, track.position],
                    |row| row.get(0),
                )
                .optional()?;
            match current {
                Some(ref title) if fold_text(title) == fold_text(new) => continue,
                Some(ref title) if title == &track.old_title => {}
                _ => {
                    return Err(format!(
                        "release {} position {}: the title changed under the plan, nothing applied",
                        release.release_id, track.position
                    )
                    .into());
                }
            }
            let updated = transaction.execute(
                "UPDATE tracks SET title = ?1 WHERE release_id = ?2 AND position = ?3 AND title = ?4",
                rusqlite::params![new, release.release_id, track.position, track.old_title],
            )?;
            if updated != 1 {
                return Err(format!(
                    "release {} position {}: the title changed under the plan, nothing applied",
                    release.release_id, track.position
                )
                .into());
            }
            transaction.execute(
                "INSERT INTO title_repairs
                    (applied_at, release_id, discogs_id, position, old_title, new_title, old_path,
                     new_path, source_release_id, decided_by, confidence, run)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, ?9, ?10, ?11)",
                rusqlite::params![
                    stamp,
                    release.release_id,
                    release.discogs_id,
                    track.position,
                    track.old_title,
                    new,
                    track.path,
                    release.source_release_id,
                    if decided_by_jev { "jev" } else { "filename" },
                    track.jev_confidence,
                    run
                ],
            )?;
            applied += 1;
        }
    }
    transaction.commit()?;
    Ok(applied)
}

/// Fills `file_duration_ms` for every track of a plan by reading the file headers, and writes the plan back. Discogs
/// durations are already in the plan; the pair is what lets a reviewer tell which file is which track when the names
/// lie. Reading is the only I/O here: no Discogs call and no store write.
#[expect(
    clippy::disallowed_methods,
    reason = "a plan file is the tool's own document; enriching it is a file rewrite, not store access"
)]
pub(super) fn enrich_durations(path: &Path) -> Result<usize, Box<dyn std::error::Error>> {
    let text = std::fs::read_to_string(path)?;
    let mut plan: Plan = serde_json::from_str(&text)?;
    let mut filled = 0;
    for release in &mut plan.releases {
        // Only the releases the plan cannot decide need the file's real length; a complete folder whose names all
        // paired is already written.
        if release.filed == release.total && release.unpaired == 0 {
            continue;
        }
        for track in &mut release.tracks {
            if track.file_duration_ms.is_some() {
                continue;
            }
            let Some(truth) = read_audio(Path::new(&track.path)) else {
                continue;
            };
            let Some(secs) = truth.duration_secs else {
                continue;
            };
            track.file_duration_ms = Some(i64::from(secs) * 1_000);
            filled += 1;
        }
    }
    std::fs::write(path, serde_json::to_string_pretty(&plan)?)?;
    Ok(filled)
}

/// How close a file's length must be to a Discogs duration to be the same track. Discogs rounds to the second, and a
/// rip may carry a fraction more or less; three seconds is the width that still keeps two mixes 20 seconds apart
/// distinct.
const DURATION_TOLERANCE_MS: i64 = 3_000;

/// Re-proposes titles for the uncertain releases — incomplete folders, and folders whose names did not all pair — by
/// comparing each FILE's duration to the Discogs tracklist. A file whose length fits exactly one track takes that
/// track's title; a length that fits two (or a track two files both fit) is left alone. Durations are the evidence
/// names cannot give: a shifted folder still holds tracks of the right length.
#[expect(
    clippy::disallowed_methods,
    reason = "an operator tool: it asks Discogs and rewrites its own plan file"
)]
pub(super) async fn resolve_durations(
    token: &DiscogsToken,
    path: &Path,
) -> Result<usize, Box<dyn std::error::Error>> {
    let client = HttpDiscogs::production(Arc::new(SystemClock))?;
    let text = std::fs::read_to_string(path)?;
    let mut plan: Plan = serde_json::from_str(&text)?;
    let mut resolved = 0;
    for release in &mut plan.releases {
        if release.refused.is_some() {
            continue;
        }
        if release.filed == release.total && release.unpaired == 0 {
            continue;
        }
        let fetched = match fetch(&client, token, release.discogs_id).await {
            Ok(fetched) => fetched,
            Err(error) => {
                say(&format!("release {}: {error}", release.discogs_id));
                continue;
            }
        };
        let candidates: Vec<(String, String, Option<i64>)> = fetched
            .tracks
            .iter()
            .map(|track| {
                (
                    track.position.0.clone(),
                    track.title.clone(),
                    track
                        .duration
                        .map(|duration| i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)),
                )
            })
            .collect();

        let mut pairs: Vec<(usize, usize)> = Vec::new();
        for (index, track) in release.tracks.iter().enumerate() {
            let Some(file_ms) = track.file_duration_ms else {
                continue;
            };
            let fits: Vec<usize> = candidates
                .iter()
                .enumerate()
                .filter(|(_, (_, _, duration))| {
                    duration
                        .is_some_and(|duration| (duration - file_ms).abs() <= DURATION_TOLERANCE_MS)
                })
                .map(|(index, _)| index)
                .collect();
            if fits.len() == 1 {
                pairs.push((index, fits[0]));
            }
        }
        let claims: HashMap<usize, usize> =
            pairs
                .iter()
                .fold(HashMap::new(), |mut claims, (_, discogs)| {
                    *claims.entry(*discogs).or_insert(0) += 1;
                    claims
                });
        for (file, discogs) in pairs {
            if claims.get(&discogs) != Some(&1) {
                continue;
            }
            let (position, title, duration) = &candidates[discogs];
            let track = &mut release.tracks[file];
            if fold_text(title) == fold_text(&track.old_title) && track.proposed.is_some() {
                continue;
            }
            track.proposed = Some(title.clone());
            track.discogs_position = Some(position.clone());
            track.discogs_duration_ms = *duration;
            track.apply = true;
            resolved += 1;
        }
        say(&format!(
            "release {} — {} — {}: resolved",
            release.discogs_id, release.artist, release.album
        ));
    }
    std::fs::write(path, serde_json::to_string_pretty(&plan)?)?;
    Ok(resolved)
}

pub(super) fn render(
    db: &Path,
    out: &Path,
    report: &Report,
    examined: &[Release],
    applied: bool,
) -> String {
    let changed: usize = report
        .repaired
        .iter()
        .map(|outcome| outcome.changes.len())
        .sum();
    let from_incomplete: usize = report
        .repaired
        .iter()
        .filter(|outcome| outcome.total > outcome.filed)
        .map(|outcome| outcome.changes.len())
        .sum();
    let mut out_text = String::new();
    let _ = writeln!(out_text, "# Titres réparés par nom de fichier — rapport\n");
    let _ = writeln!(
        out_text,
        "Base : `{}`, lue en lecture seule.{}\n",
        db.display(),
        if applied {
            " Changements appliqués, avec une ligne d'audit par titre dans `title_repairs`."
                .to_owned()
        } else {
            String::new()
        }
    );
    let _ = writeln!(
        out_text,
        "{} releases examinés ({} pistes), {} titres changeraient (dont {} dans des dossiers incomplets), {} releases refusés, {} non interrogés.\n",
        examined.len(),
        examined
            .iter()
            .map(|release| release.tracks.len())
            .sum::<usize>(),
        changed,
        from_incomplete,
        report.refused.len(),
        report.failed.len()
    );

    let mut any = false;
    for outcome in &report.repaired {
        if outcome.changes.is_empty() {
            continue;
        }
        any = true;
        let _ = writeln!(
            out_text,
            "### {} — {} — {}\n",
            outcome.discogs, outcome.artist, outcome.album
        );
        let _ = writeln!(
            out_text,
            "Pressage source : https://www.discogs.com/release/{}",
            outcome.source
        );
        if let Some(folder) = &outcome.folder {
            let _ = writeln!(out_text, "Dossier : `{folder}`");
        }
        let _ = writeln!(out_text);
        if outcome.total > outcome.filed {
            let _ = writeln!(
                out_text,
                "Dossier incomplet : {} fichier(s) sur {} piste(s) ; les titres suivent les fichiers présents.",
                outcome.filed, outcome.total
            );
        }
        let _ = writeln!(out_text, "| Piste | Actuel | Proposé |");
        let _ = writeln!(out_text, "|---|---|---|");
        for (position, current, proposed, _) in &outcome.changes {
            let _ = writeln!(out_text, "| {position} | {current} | {proposed} |");
        }
        if outcome.unpaired > 0 {
            let _ = writeln!(
                out_text,
                "\n{} piste(s) non appariée(s), laissée(s) telle(s) quelle(s).",
                outcome.unpaired
            );
        }
        let _ = writeln!(out_text);
    }
    if !any {
        let _ = writeln!(out_text, "_Aucun titre à changer._\n");
    }

    if !report.refused.is_empty() {
        let _ = writeln!(out_text, "## Non réparables\n");
        for refusal in &report.refused {
            let _ = writeln!(
                out_text,
                "- {} — {} — {} : {}.",
                refusal.discogs, refusal.artist, refusal.album, refusal.reason
            );
        }
        let _ = writeln!(out_text);
    }

    if !report.failed.is_empty() {
        let _ = writeln!(out_text, "## Non interrogés (Discogs)\n");
        for (discogs, message) in &report.failed {
            let _ = writeln!(out_text, "- {discogs} : {message}");
        }
        let _ = writeln!(out_text);
    }

    let _ = writeln!(
        out_text,
        "## Non appliqués par `--apply`\n\nLes dossiers incomplets, et ceux dont toutes les pistes n'ont pas été appariées, restent en\nl'état : le titre suivant atterrirait sur la mauvaise ligne. Ils sont listés ci-dessus pour être relus.\n"
    );
    let _ = writeln!(
        out_text,
        "## Audit\n\nChaque titre changé est aussi écrit dans `title_repairs` (ancien titre, nouveau titre, ancien chemin,\npressage source). Le chemin d'après (`new_path`) reste vide jusqu'au renommage : c'est cette table qui dira, à ce\nmoment-là, où chaque chemin Rekordbox doit pointer.\n"
    );
    let _ = writeln!(out_text, "Base : `{}`", db.display());
    let _ = writeln!(out_text, "Rapport : `{}`", out.display());
    out_text
}
