//! The uncertain releases, decided by Jev — `TypeSafe`'s `System One` model — instead of by string matching.
//!
//! A folder whose names do not all pair has no deterministic answer, but it does have evidence: the Discogs
//! tracklist with each track's position, title and duration, and the files with their names and real durations. The
//! plan already carries the files; this module asks Jev one `choice` question per file ("which Discogs track is the
//! audio of this file?") against that evidence, in a single request per release.
//!
//! Jev's answer is a suggestion, not a write: it becomes a `proposed` title only when it is confident enough *and*
//! unambiguous — no Discogs position may be claimed by two files. Everything else stays for a human to read.
//!
//! The key is read from `TYPESAFE_API_KEY` and never printed. `TYPESAFE_BASE_URL` and `TYPESAFE_MODEL` override the
//! endpoint and the model, which is how a test points this at a local server.

#![expect(
    clippy::disallowed_types,
    reason = "the request and its criteria are untyped JSON by design, as TypeSafe takes them"
)]

use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use dss_core::clock::SystemClock;
use dss_core::collection::{DiscogsToken, HttpDiscogs};
use dss_core::library::read_audio;
use dss_core::library::track_title::{fold_text, title_looks_like_a_filename};
use dss_core::store::open_read_only;
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use super::fetch;
use super::plan::{Plan, TrackLine};
use super::say;

const DEFAULT_BASE: &str = "https://api.typesafe.ai";
const DEFAULT_MODEL: &str = "jev-latest";
/// How sure Jev must be before its pick is written into the plan. Below this the line keeps whatever it had.
const DEFAULT_MIN_CONFIDENCE: f64 = 0.6;

#[derive(Deserialize)]
struct Response {
    answers: HashMap<String, Answer>,
}

#[derive(Deserialize)]
struct Answer {
    #[serde(rename = "type")]
    kind: String,
    choice: Option<String>,
    confidence: Option<f64>,
}

/// Asks Jev about every uncertain release in `plan_path` and writes its confident, unambiguous picks back into the
/// plan. Returns how many lines it re-proposed.
/// What one Jev pass may spend and which releases it looks at.
pub(super) struct Options {
    pub(super) min_confidence: f64,
    pub(super) limit: Option<usize>,
    pub(super) durations: bool,
    pub(super) redo: bool,
    pub(super) polluted_only: bool,
}

#[expect(
    clippy::disallowed_methods,
    reason = "an operator tool: it reads the key from the environment, copies the store to a snapshot, and owns its HTTP client"
)]
pub(super) async fn resolve(
    token: &DiscogsToken,
    db: &Path,
    plan_path: &Path,
    model: &str,
    options: &Options,
) -> Result<usize, Box<dyn std::error::Error>> {
    let min_confidence = options.min_confidence;
    let key = std::env::var("TYPESAFE_API_KEY").map_err(|_| "TYPESAFE_API_KEY is not set")?;
    let base = std::env::var("TYPESAFE_BASE_URL").unwrap_or_else(|_| DEFAULT_BASE.to_owned());
    dss_core::crypto::install_crypto_provider();
    let client = reqwest::Client::builder()
        .timeout(Duration::from_mins(2))
        .build()?;
    let discogs = HttpDiscogs::production(Arc::new(SystemClock))?;
    // A read-only open of the live store needs its `-shm`, which this process may not create; a snapshot in the temp
    // directory is the same data and needs nothing from the app's directory.
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let snapshot = std::env::temp_dir().join(format!("dss-jev-{stamp}.db"));
    std::fs::copy(db, &snapshot)?;
    let store: Connection = open_read_only(&snapshot)?;

    let text = std::fs::read_to_string(plan_path)?;
    let mut plan: Plan = serde_json::from_str(&text)?;
    let mut resolved = 0;
    let mut asked = 0;
    for release in &mut plan.releases {
        // A refused release lost its files when the name pass gave up; the store still knows them, and Jev can decide
        // on the same evidence. Only the release the name pass already asked is skipped.
        if release.refused.is_some() || release.tracks.is_empty() {
            let (lines, total) = filed_tracks(&store, release.release_id)?;
            if lines.is_empty() {
                continue;
            }
            release.filed = lines.len();
            release.total = total;
            release.unpaired = lines.len();
            release.tracks = lines;
            release.refused = None;
        } else if release.filed == release.total && release.unpaired == 0 {
            continue;
        }
        for track in &mut release.tracks {
            if let Ok(current) = store.query_row(
                "SELECT title FROM tracks WHERE release_id = ?1 AND position = ?2",
                rusqlite::params![release.release_id, track.position],
                |row| row.get::<_, String>(0),
            ) {
                track.old_title = current;
            }
        }
        if options.polluted_only
            && !release.tracks.iter().any(|track| {
                title_looks_like_a_filename(&track.old_title, &release.artist, &release.album)
                    || track.old_title.contains(" - ")
            })
        {
            continue;
        }
        if !options.redo
            && release
                .tracks
                .iter()
                .any(|track| track.jev_confidence.is_some())
        {
            continue;
        }
        if options.durations {
            for track in &mut release.tracks {
                if track.file_duration_ms.is_some() {
                    continue;
                }
                if let Some(truth) = read_audio(Path::new(&track.path))
                    && let Some(secs) = truth.duration_secs
                {
                    track.file_duration_ms = Some(i64::from(secs) * 1_000);
                }
            }
        }
        // Only a release the names could not settle is worth a model call: when every proposal already matches the
        // title it would replace, there is nothing for Jev to decide.
        let needs_one = release.tracks.iter().any(|track| {
            track
                .proposed
                .as_ref()
                .is_some_and(|proposed| fold_text(proposed) != fold_text(&track.old_title))
                || track.proposed.is_none()
        });
        if !needs_one {
            continue;
        }
        if let Some(limit) = options.limit
            && asked >= limit
        {
            break;
        }
        asked += 1;

        let fetched = match fetch(&discogs, token, release.discogs_id).await {
            Ok(fetched) => fetched,
            Err(error) => {
                say(&format!("release {}: Discogs: {error}", release.discogs_id));
                continue;
            }
        };
        if fetched.tracks.is_empty() {
            continue;
        }

        let discogs_tracks: Vec<Value> = fetched
            .tracks
            .iter()
            .map(|track| {
                json!({
                    "position": track.position.0,
                    "title": track.title,
                    "duration_s": track.duration.map(|duration| duration.as_secs()),
                })
            })
            .collect();
        let files: Vec<Value> = release
            .tracks
            .iter()
            .map(|track| {
                json!({
                    "file": track.file,
                    "duration_s": track.file_duration_ms.map(|ms| ms / 1000),
                    "stored_position": track.position,
                    "stored_title": track.old_title,
                })
            })
            .collect();
        let state = json!({
            "release": {"artist": release.artist, "album": release.album, "discogs_id": release.discogs_id},
            "discogs_tracks": discogs_tracks,
            "files": files,
        });

        // One question per file, all in one request: the document recommends asking everything together.
        let mut questions = Map::new();
        for (index, track) in release.tracks.iter().enumerate() {
            let mut criteria = Map::new();
            for candidate in &fetched.tracks {
                let label = format!(
                    "{} — {} ({}s)",
                    candidate.position.0,
                    candidate.title,
                    candidate.duration.map_or(0, |duration| duration.as_secs())
                );
                criteria.insert(candidate.position.0.clone(), Value::String(label));
            }
            criteria.insert(
                "none".to_owned(),
                Value::String("No Discogs track fits this file".to_owned()),
            );
            let length = match track.file_duration_ms {
                Some(ms) => format!("lasts {}s", ms / 1000),
                None => "has an unknown duration".to_owned(),
            };
            questions.insert(
                format!("file_{index}"),
                json!({
                    "type": "choice",
                    "instructions": format!(
                        "File {index} is named {:?} and {length}. Which Discogs track is its audio? Match the duration first; when two tracks are close, use the words in the file name. Choose none when nothing fits.",
                        track.file
                    ),
                    "criteria": criteria,
                }),
            );
        }

        let body = json!({"model": model, "state": state, "questions": questions});
        // A busy service is worth one more try; a 4xx other than 429 is a request problem and is reported as is.
        let mut attempt = 0;
        let response = loop {
            let response = client
                .post(format!("{base}/v1/systemone"))
                .bearer_auth(&key)
                .header("content-type", "application/json")
                .body(serde_json::to_string(&body)?)
                .send()
                .await?;
            let status = response.status();
            if (status == reqwest::StatusCode::TOO_MANY_REQUESTS || status.is_server_error())
                && attempt < 2
            {
                attempt += 1;
                tokio::time::sleep(Duration::from_secs(2 * attempt)).await;
                continue;
            }
            break response;
        };
        if !response.status().is_success() {
            say(&format!(
                "release {}: TypeSafe HTTP {}",
                release.discogs_id,
                response.status().as_u16()
            ));
            continue;
        }
        let parsed: Response = serde_json::from_str(&response.text().await?)?;
        if std::env::var("JEV_DEBUG").is_ok() {
            for (name, answer) in &parsed.answers {
                say(&format!(
                    "  {name}: {} {:?} confidence {:?}",
                    answer.kind, answer.choice, answer.confidence
                ));
            }
        }

        // A position two files both claim is ambiguous: neither line is written.
        let mut claims: HashMap<String, usize> = HashMap::new();
        let mut chosen: Vec<Option<usize>> = vec![None; release.tracks.len()];
        for (index, slot) in chosen.iter_mut().enumerate() {
            let Some(answer) = parsed.answers.get(&format!("file_{index}")) else {
                continue;
            };
            if answer.kind != "choice" {
                continue;
            }
            let Some(choice) = &answer.choice else {
                continue;
            };
            if choice == "none" || answer.confidence.unwrap_or(0.0) < min_confidence {
                continue;
            }
            let Some(candidate) = fetched
                .tracks
                .iter()
                .position(|track| &track.position.0 == choice)
            else {
                continue;
            };
            *claims.entry(choice.clone()).or_insert(0) += 1;
            *slot = Some(candidate);
        }
        for (index, maybe) in chosen.iter().enumerate() {
            let Some(candidate) = *maybe else {
                continue;
            };
            let position = &fetched.tracks[candidate].position.0;
            if claims.get(position) != Some(&1) {
                continue;
            }
            let (title, duration) = (
                fetched.tracks[candidate].title.clone(),
                fetched.tracks[candidate].duration,
            );
            let track = &mut release.tracks[index];
            track.proposed = Some(title);
            track.discogs_position = Some(position.clone());
            track.discogs_duration_ms =
                duration.map(|duration| i64::try_from(duration.as_millis()).unwrap_or(i64::MAX));
            track.jev_confidence = parsed
                .answers
                .get(&format!("file_{index}"))
                .and_then(|answer| answer.confidence);
            track.apply = true;
            resolved += 1;
        }
        say(&format!(
            "release {} — {} — {}: {} file(s) decided",
            release.discogs_id,
            release.artist,
            release.album,
            chosen.iter().filter(|choice| choice.is_some()).count()
        ));
    }

    std::fs::write(plan_path, serde_json::to_string_pretty(&plan)?)?;
    Ok(resolved)
}

/// The tracks a release has filed, as the plan shows them. Used for a release the name pass refused, which carried
/// no files in the plan: the store still has them, and Jev decides on the same evidence as for any other release.
fn filed_tracks(
    store: &Connection,
    release_id: i64,
) -> Result<(Vec<TrackLine>, usize), rusqlite::Error> {
    let total: i64 = store.query_row(
        "SELECT COUNT(*) FROM tracks WHERE release_id = ?1",
        [release_id],
        |row| row.get(0),
    )?;
    let mut statement = store.prepare(
        "SELECT position, title, filed_path, duration_ms
         FROM tracks
         WHERE release_id = ?1 AND outcome = 'filed' AND filed_path IS NOT NULL
         ORDER BY ordinal",
    )?;
    let rows = statement
        .query_map([release_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<i64>>(3)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let lines = rows
        .into_iter()
        .map(|(position, title, path, duration)| {
            let file = Path::new(&path)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            TrackLine {
                position,
                file,
                path,
                old_title: title,
                proposed: None,
                discogs_position: None,
                discogs_duration_ms: duration,
                file_duration_ms: None,
                jev_confidence: None,
                apply: true,
            }
        })
        .collect();
    Ok((lines, usize::try_from(total).unwrap_or(usize::MAX)))
}

/// The model name, from `TYPESAFE_MODEL` or the default.
#[must_use]
#[expect(
    clippy::disallowed_methods,
    reason = "the model is an environment override, like the key and the base URL"
)]
pub(super) fn model() -> String {
    std::env::var("TYPESAFE_MODEL").unwrap_or_else(|_| DEFAULT_MODEL.to_owned())
}

/// The confidence floor, overridable from the command line by the caller.
#[must_use]
pub(super) fn default_min_confidence() -> f64 {
    DEFAULT_MIN_CONFIDENCE
}
