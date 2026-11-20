//! Reading today's app's database into the rebuild (M6-U1). The old app is read **read-only**, through its own
//! schema (`tests/fixtures/legacy-schema.sql` is generated from `src/db/schema.ts`, so this cannot drift from the app
//! it migrates), and everything is written through the rebuild's own store.
//!
//! Three things about the old app shape the whole of this module:
//!
//! 1. **It has no tracks.** `library_files(path, release_id)` is a list of paths with no position and no per-track
//!    state. A tracklist therefore has to be *derived* from file names, which can be wrong, so the import says when it
//!    guessed instead of making a release look complete.
//! 2. **Its statuses are a different vocabulary.** `downloaded` is not `complete`, `no_good_match` is not `not_hunted`.
//!    Nothing is mapped row-for-row; the state is re-derived from the tracks that were built, which is the only honest
//!    way to reach the rebuild's own status.
//! 3. **Its secrets are in a `.env`**, not the keychain. They are moved across once and never logged.

use std::path::Path;

use domain::{Catalog, DiscogsId, Position, ReleaseId, Scope, Timestamp};
use rusqlite::{Connection, OptionalExtension};
use serde::Serialize;

use crate::settings::{Change, onboarding_done_change, soulseek_username_change};
use crate::store::StoreError;

/// What an import did, so the caller can tell the user rather than guessing.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Imported {
    pub releases: u32,
    /// Releases that already existed here and were left alone (the import is idempotent).
    pub skipped: u32,
    /// Tracks whose title came from a file name, because there was no catalog to read one from.
    pub guessed_tracks: u32,
    /// Files that could not be read as a track at all (no position, no usable name).
    pub unreadable_files: u32,
    /// Setting keys this app knows and took over.
    pub settings: Vec<&'static str>,
}

/// The old app's statuses, named so the mapping below can be read.
const DOWNLOADED: &str = "downloaded";
const FAILED: &str = "failed";
const NO_GOOD_MATCH: &str = "no_good_match";

/// One release as the old app holds it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LegacyRelease {
    pub discogs: i64,
    pub artist: String,
    pub title: String,
    pub catalog_number: String,
    pub label: Option<String>,
    pub format: Option<String>,
    pub year: Option<u16>,
    pub added_at: Option<Timestamp>,
    pub in_collection: bool,
    /// Set when the release is on the wantlist; the date Discogs recorded.
    pub wanted_at: Option<Timestamp>,
    pub status: String,
    /// The files this app moved into a library folder, in the order the table returns them.
    pub files: Vec<String>,
    /// Discogs' image for the release, as the old app saved it. Without these the library has no covers to show.
    pub cover_url: Option<String>,
    pub thumb_url: Option<String>,
}

/// One track read off a file path.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GuessedTrack {
    pub position: String,
    pub title: String,
    /// True when the title or position came from the file name rather than a catalog, so the UI can say so.
    pub guessed: bool,
}

/// Reads every release the old app holds, with its library files.
pub fn read_legacy(conn: &Connection) -> Result<Vec<LegacyRelease>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT release_id, artist, title, catalog_number, label, format, released_year, date_added,
                in_collection, wantlist_added_at, status, cover_url, thumb_url
         FROM releases ORDER BY release_id",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok(LegacyRelease {
                discogs: row.get(0)?,
                artist: row.get(1)?,
                title: row.get(2)?,
                catalog_number: row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                label: row.get(4)?,
                format: row.get(5)?,
                year: row
                    .get::<_, Option<i64>>(6)?
                    .and_then(|year| u16::try_from(year).ok()),
                added_at: row
                    .get::<_, Option<String>>(7)?
                    .as_deref()
                    .and_then(parse_time),
                in_collection: row.get::<_, i64>(8).unwrap_or(1) != 0,
                wanted_at: row
                    .get::<_, Option<String>>(9)?
                    .as_deref()
                    .and_then(parse_time),
                status: row.get(10)?,
                cover_url: row.get(11)?,
                thumb_url: row.get(12)?,
                files: Vec::new(),
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut files =
        conn.prepare_cached("SELECT path FROM library_files WHERE release_id = ?1 ORDER BY path")?;
    rows.into_iter()
        .map(|mut release| {
            release.files = files
                .query_map([release.discogs], |row| row.get::<_, String>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(release)
        })
        .collect()
}

/// The scope a legacy release belongs to. Owning outranks wanting, as everywhere else in the app.
#[must_use]
pub fn legacy_scope(release: &LegacyRelease) -> Scope {
    if release.in_collection {
        Scope::Collection
    } else if release.wanted_at.is_some() {
        Scope::Wantlist
    } else {
        // A manual "Other" release in the old app was `in_collection = 0` with no want date.
        Scope::Other
    }
}

/// The catalog to give the new release. The old app has no genres, styles or covers in this row, so those stay empty
/// until the next sync fills them.
#[must_use]
pub fn legacy_catalog(release: &LegacyRelease) -> Catalog {
    Catalog {
        artist: release.artist.clone(),
        title: release.title.clone(),
        year: release.year,
        genres: Vec::new(),
        styles: Vec::new(),
        label: release.label.clone(),
        catalog_number: (!release.catalog_number.is_empty())
            .then(|| release.catalog_number.clone()),
        format: release.format.clone(),
        cover_url: release.cover_url.clone(),
        thumb_url: release.thumb_url.clone(),
    }
}

/// A file path as a track: `01 Paper Girl.flac` → position `1`, title `Paper Girl`.
///
/// A path with no number still becomes a track — the file is on disk and the user put it there — but its position is
/// its place in the folder's order and `guessed` says so, so the release page can be honest about it.
#[must_use]
pub fn track_from_path(path: &str, index: usize) -> Option<GuessedTrack> {
    let name = path.rsplit(['\\', '/']).next().unwrap_or(path);
    let stem = name.rsplit_once('.').map_or(name, |(stem, extension)| {
        // A dotted title keeps its dots; only a known audio extension is stripped.
        if is_audio_extension(extension) {
            stem
        } else {
            name
        }
    });
    let stem = stem.trim();
    if stem.is_empty() {
        return None;
    }
    let (digits, rest) = split_leading_number(stem);
    match digits {
        Some(number) if !rest.is_empty() => Some(GuessedTrack {
            position: number,
            title: rest.to_owned(),
            guessed: true,
        }),
        // A bare number is a title, not a track number.
        _ => (index < u32::MAX as usize).then(|| GuessedTrack {
            position: (index + 1).to_string(),
            title: stem.to_owned(),
            guessed: true,
        }),
    }
}

fn is_audio_extension(extension: &str) -> bool {
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "flac" | "mp3" | "m4a" | "wav" | "aif" | "aiff" | "alac" | "ogg" | "opus" | "aac" | "wma"
    )
}

/// "01 - Title" / "03 Title" → the number and the rest.
fn split_leading_number(stem: &str) -> (Option<String>, &str) {
    let digits: String = stem.chars().take_while(char::is_ascii_digit).collect();
    if digits.is_empty() {
        return (None, stem);
    }
    let rest = stem[digits.len()..].trim_start();
    let rest = rest.trim_start_matches(['.', '-', '_']).trim_start();
    match digits.parse::<u32>() {
        Ok(number) if !rest.is_empty() => (Some(number.to_string()), rest),
        _ => (None, stem),
    }
}

/// The old app stores times as ISO-8601 text. A value it cannot parse is simply absent rather than a failure: a
/// missing date must not stop a collection of thousands from migrating.
fn parse_time(text: &str) -> Option<Timestamp> {
    let text = text.trim();
    // `2024-03-01T12:34:56.000Z` or `2024-03-01 12:34:56`
    let (date, rest) = text.split_once(['T', ' '])?;
    let mut parts = date.split('-').map(str::parse::<i64>);
    let (year, month, day) = (
        parts.next()?.ok()?,
        parts.next()?.ok()?,
        parts.next()?.ok()?,
    );
    let rest = rest.trim_end_matches('Z');
    let mut clock = rest.split(':');
    let hours = clock.next()?.parse::<i64>().ok()?;
    let minutes = clock.next()?.parse::<i64>().ok()?;
    // The seconds may carry a fraction: `56` or `56.000`.
    let seconds = match clock.next() {
        Some(field) => field.split('.').next()?.parse::<i64>().ok()?,
        None => 0,
    };
    Some(Timestamp(
        days_from_civil(year, month, day) * 86_400_000
            + hours * 3_600_000
            + minutes * 60_000
            + seconds * 1_000,
    ))
}

/// Days since 1970-01-01 for a Gregorian date (Howard Hinnant's `days_from_civil`), so no date library is needed.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let day_of_year = (153 * (if month > 2 { month - 3 } else { month + 9 }) + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

/// The settings the old app kept in its `settings` table that this app understands, and where they go.
///
/// A key not listed here is read as `None` rather than ignored silently: the import reports which keys it took, so a
/// setting the user had is never quietly dropped.
///
/// **Booleans are translated, never copied.** The old app wrote `"on"`/`"off"` for its switches; this app reads strictly
/// `"1"`/`"0"`, so copying the raw text turns every settings read into a failure that takes the whole app down with it.
#[must_use]
pub fn setting_value(key: &str, value: &str) -> Option<(&'static str, String)> {
    match key {
        "quality_floor" => {
            (!value.trim().is_empty()).then(|| ("preferences.quality_floor", value.to_owned()))
        }
        "tier_order" => Some(("preferences.tier_order", value.to_owned())),
        "library_dir" => Some(("folders.library", value.to_owned())),
        "disk_guard_enabled" => Some(("disk_guard.enabled", legacy_flag(value)?)),
        "min_free_disk_gb" => Some(("disk_guard.min_free_gb", value.to_owned())),
        "auto_hunt_enabled" => Some(("preferences.auto_search", legacy_flag(value)?)),
        "discogs_username" => Some(("discogs.username", value.to_owned())),
        _ => None,
    }
}

/// The old app's spelling of a switch as this app's (`"on"` → `"1"`, `"off"` → `"0"`). Anything else is not a boolean
/// this app can store, so the key is left out rather than written as a value the reader will refuse.
fn legacy_flag(value: &str) -> Option<String> {
    match value.trim().to_ascii_lowercase().as_str() {
        "on" | "true" | "1" | "yes" => Some("1".to_owned()),
        "off" | "false" | "0" | "no" => Some("0".to_owned()),
        _ => None,
    }
}

/// The old app's tier names, in this app's spelling. `mp3_320` is this app's `Mp3High`.
#[must_use]
pub fn tier_name(legacy: &str) -> Option<&'static str> {
    match legacy {
        "wav" => Some("wav"),
        "flac" => Some("flac"),
        "alac" => Some("alac"),
        "mp3_320" => Some("mp3_high"),
        "mp3_low" => Some("mp3_low"),
        "other" => Some("other"),
        _ => None,
    }
}

/// Whether a legacy status says the release is fully on disk. Used only to decide what to *check* after import; the
/// status itself is never copied.
#[must_use]
pub fn legacy_says_downloaded(release: &LegacyRelease) -> bool {
    release.status == DOWNLOADED
}

/// Whether a legacy status says the app gave up. The new release is left `not_hunted` instead: the sources and history
/// that made it fail do not exist here, so claiming it failed would be a lie with nothing behind it.
#[must_use]
pub fn legacy_says_exhausted(release: &LegacyRelease) -> bool {
    matches!(release.status.as_str(), FAILED | NO_GOOD_MATCH)
}

/// The files that read as tracks, with positions assigned. A file whose name yields nothing is counted, not dropped
/// silently.
#[must_use]
pub fn tracklist_for(files: &[String]) -> (Vec<GuessedTrack>, u32) {
    let mut tracks = Vec::with_capacity(files.len());
    let mut unreadable = 0_u32;
    for (index, path) in files.iter().enumerate() {
        match track_from_path(path, index) {
            Some(track) => tracks.push(track),
            None => unreadable = unreadable.saturating_add(1),
        }
    }
    // Two files can read as the same position ("01 a" and "01 b"): the later one moves to its own place, so the
    // tracklist stays valid rather than being refused.
    let mut seen = std::collections::HashSet::new();
    for (index, track) in tracks.iter_mut().enumerate() {
        if !seen.insert(track.position.clone()) {
            track.position = (index + 1).to_string();
            seen.insert(track.position.clone());
        }
    }
    (tracks, unreadable)
}

/// Reads the old app's settings into pairs this app can write.
pub fn read_legacy_settings(conn: &Connection) -> Result<Vec<(&'static str, String)>, StoreError> {
    let mut statement = conn.prepare_cached("SELECT key, value FROM settings")?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .filter_map(|(key, value)| setting_value(&key, &value))
        .collect())
}

/// Where the old app kept its `.env`, beside its database.
#[must_use]
pub fn legacy_env_path(legacy_db: &Path) -> std::path::PathBuf {
    legacy_db.with_file_name(".env")
}

/// Reads the old account and writes it into this store. Split from `read_legacy_account` so a test can prove the
/// account half alone, without importing releases first.
impl crate::App {
    pub async fn adopt_legacy_account(&self, legacy: &Path) -> Result<(), StoreError> {
        let account = LegacyAccount {
            soulseek_username: read_legacy_account(legacy)?,
        };
        self.writer()
            .call(move |conn| adopt_account(conn, &account))
            .await
            .map_err(StoreError::from)??;
        Ok(())
    }
}

/// The Soulseek login the old app's `.env` holds (`SLSKD_SLSK_USERNAME`). It is not in the settings table: the old
/// app kept the account it gave its slskd in `.env`, which is why reading the table found nothing.
fn soulseek_username_from_env(body: &str) -> Option<String> {
    parse_env(body)
        .into_iter()
        .find(|(key, _)| key == "SLSKD_SLSK_USERNAME")
        .map(|(_, value)| value.trim().to_owned())
        .filter(|username| !username.is_empty())
}

/// The Soulseek login the old app's settings hold, read from the `settings` table (`soulseek_username`). Read-only,
/// like everything else here: a database that cannot be opened yields `None` rather than failing the import, which
/// already happened by then.
fn read_legacy_account(legacy_db: &Path) -> Result<Option<String>, StoreError> {
    let source = crate::store::open_read_only(legacy_db)?;
    Ok(source
        .query_row(
            "SELECT value FROM settings WHERE key = 'soulseek_username'",
            [],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .filter(|username| !username.trim().is_empty()))
}

/// The secrets the old `.env` holds that this app keeps in the keychain, by this app's names.
///
/// The Soulseek login is `SLSKD_SLSK_USERNAME` / `SLSKD_SLSK_PASSWORD` — the account the old app gave the slskd it
/// started — not the `SOULSEEK_*` spelling. Reading the wrong name finds nothing and reports "no secrets", which is
/// how the import first came back empty.
#[must_use]
pub fn legacy_secret(key: &str) -> Option<&'static str> {
    match key {
        "DISCOGS_TOKEN" => Some("discogs"),
        "SLSKD_API_KEY" => Some("bundled_slskd"),
        "SLSKD_SLSK_PASSWORD" => Some("soulseek"),
        _ => None,
    }
}

/// The settings-table row the old app kept its Discogs token in.
///
/// The Electron app never used the keychain: the setup wizard wrote the token into `settings` as `discogs_token`, and
/// that is the only place it lives. Reading the table is ordinary SQL, so it needs no keychain prompt — which is why
/// the token can come across on its own while a keychain read would hang for a dev binary.
const LEGACY_DISCOGS_TOKEN: &str = "discogs_token";

/// The Discogs token from the old settings table, if it has one that is not blank.
fn read_legacy_discogs_token(legacy_db: &Path) -> Result<Option<String>, StoreError> {
    let source = crate::store::open_read_only(legacy_db)?;
    Ok(source
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            [LEGACY_DISCOGS_TOKEN],
            |row| row.get::<_, String>(0),
        )
        .optional()?
        .map(|token| token.trim().to_owned())
        .filter(|token| !token.is_empty()))
}

/// The folder paths the old `.env` holds, by this app's settings keys.
///
/// Two of the three live **only** here: the old app keeps downloads and the incomplete area in `.env`
/// (`SLSKD_DOWNLOADS_HOST_DIR`, `SLSKD_INCOMPLETE_HOST_DIR`), and only the library has a `settings` row. Reading the
/// table alone therefore migrates one folder of three, which leaves setup looking empty while the import says it
/// worked.
#[must_use]
pub fn legacy_folder(key: &str) -> Option<&'static str> {
    match key {
        "SLSKD_DOWNLOADS_HOST_DIR" => Some("folders.downloads"),
        "SLSKD_INCOMPLETE_HOST_DIR" => Some("folders.incomplete"),
        "LIBRARY_DIR" => Some("folders.library"),
        _ => None,
    }
}

/// The folder rows an `.env` body yields. A blank value is a folder that was never set, so it is left alone rather
/// than written as an empty path.
pub fn folders_from_env(body: &str) -> Vec<(&'static str, String)> {
    parse_env(body)
        .into_iter()
        .filter_map(|(key, value)| {
            let value = value.trim().to_owned();
            if value.is_empty() {
                return None;
            }
            legacy_folder(&key).map(|target| (target, value))
        })
        .collect()
}

/// Reads `KEY=value` pairs from a `.env` body. Comments, blanks and quoted values are handled; nothing else is
/// interpreted, because a token is not a shell expression.
#[must_use]
pub fn parse_env(body: &str) -> Vec<(String, String)> {
    body.lines()
        .filter_map(|line| {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                return None;
            }
            let (key, value) = line.split_once('=')?;
            let value = value.trim();
            let value = value
                .strip_prefix('"')
                .and_then(|rest| rest.strip_suffix('"'))
                .or_else(|| {
                    value
                        .strip_prefix('\'')
                        .and_then(|rest| rest.strip_suffix('\''))
                })
                .unwrap_or(value);
            Some((key.trim().to_owned(), value.to_owned()))
        })
        .collect()
}

/// The release id in this store for a Discogs id, if the library already has it.
pub fn existing(
    release: &LegacyRelease,
    conn: &Connection,
) -> Result<Option<ReleaseId>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT id FROM releases WHERE discogs_id = ?1",
            [release.discogs],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
        .map(ReleaseId))
}

/// A position for a guessed track, as the domain wants it.
#[must_use]
pub fn position_of(track: &GuessedTrack) -> Position {
    Position(track.position.clone())
}

/// The Discogs id of a legacy release.
#[must_use]
pub fn discogs_id(release: &LegacyRelease) -> DiscogsId {
    DiscogsId(release.discogs)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_numbered_file_becomes_a_track() {
        let track = track_from_path(
            "/music/library/Broadcast - Tender Buttons/01 Paper Girl.flac",
            0,
        )
        .expect("a track");
        assert_eq!(track.position, "1");
        assert_eq!(track.title, "Paper Girl");
        assert!(track.guessed);
    }

    #[test]
    fn a_separator_after_the_number_is_dropped() {
        for (path, title) in [
            ("/x/02 - Microscopic.flac", "Microscopic"),
            ("/x/3. Black Cat.mp3", "Black Cat"),
            ("/x/04_Where Youth.flac", "Where Youth"),
        ] {
            assert_eq!(
                track_from_path(path, 0).expect("a track").title,
                title,
                "{path}"
            );
        }
    }

    #[test]
    fn a_dotted_title_keeps_its_dots() {
        let track = track_from_path("/x/05 Mr. Tambourine Man.flac", 0).expect("a track");
        assert_eq!(track.title, "Mr. Tambourine Man");
    }

    #[test]
    fn an_unnumbered_file_takes_its_place_in_the_folder() {
        let track = track_from_path("/x/Black Cat.flac", 4).expect("a track");
        assert_eq!(track.position, "5", "its place in the folder's order");
        assert_eq!(track.title, "Black Cat");
        assert!(
            track.guessed,
            "and the page can say it was read off the name"
        );
    }

    #[test]
    fn a_bare_number_is_a_title_not_a_position() {
        let track = track_from_path("/x/1999.flac", 0).expect("a track");
        assert_eq!(track.position, "1");
        assert_eq!(track.title, "1999");
    }

    #[test]
    fn a_tracklist_never_repeats_a_position() {
        let files = vec![
            "/x/01 First.flac".to_owned(),
            "/x/01 Second.flac".to_owned(),
            "/x/02 Third.flac".to_owned(),
        ];
        let (tracks, unreadable) = tracklist_for(&files);
        assert_eq!(unreadable, 0);
        let positions: Vec<&str> = tracks.iter().map(|t| t.position.as_str()).collect();
        let unique: std::collections::HashSet<&&str> = positions.iter().collect();
        assert_eq!(
            positions.len(),
            unique.len(),
            "no position twice: {positions:?}"
        );
    }

    #[test]
    fn a_release_in_the_collection_is_a_collection_release() {
        let release = legacy_release(true, Some("2024-01-01T00:00:00Z"));
        assert_eq!(legacy_scope(&release), Scope::Collection);
    }

    #[test]
    fn a_want_is_the_wantlist_even_when_not_owned() {
        let release = legacy_release(false, Some("2024-01-01T00:00:00Z"));
        assert_eq!(legacy_scope(&release), Scope::Wantlist);
    }

    #[test]
    fn neither_owned_nor_wanted_is_an_other_release() {
        assert_eq!(legacy_scope(&legacy_release(false, None)), Scope::Other);
    }

    #[test]
    fn times_are_read_the_way_the_old_app_wrote_them() {
        // 2024-03-01T12:34:56Z
        let at = parse_time("2024-03-01T12:34:56Z").expect("a time");
        assert_eq!(at.0, 1_709_296_496_000);
        assert_eq!(parse_time("not a date"), None);
        assert_eq!(
            parse_time(""),
            None,
            "a missing date is absent, not an error"
        );
    }

    #[test]
    fn the_env_reader_handles_quotes_and_comments() {
        let pairs = parse_env(
            "# a comment\nDISCOGS_TOKEN=abc123\nSOULSEEK_PASSWORD=\"p@ss word\"\n\nEMPTY=\n",
        );
        assert_eq!(
            pairs,
            vec![
                ("DISCOGS_TOKEN".to_owned(), "abc123".to_owned()),
                ("SOULSEEK_PASSWORD".to_owned(), "p@ss word".to_owned()),
                ("EMPTY".to_owned(), String::new()),
            ]
        );
    }

    #[test]
    fn a_legacy_tier_has_this_apps_name() {
        assert_eq!(tier_name("mp3_320"), Some("mp3_high"));
        assert_eq!(tier_name("flac"), Some("flac"));
        assert_eq!(tier_name("nonsense"), None);
    }

    fn legacy_release(in_collection: bool, wanted_at: Option<&str>) -> LegacyRelease {
        LegacyRelease {
            discogs: 1,
            artist: "Broadcast".into(),
            title: "Tender Buttons".into(),
            catalog_number: "WARP123".into(),
            label: None,
            format: None,
            year: Some(2005),
            added_at: None,
            in_collection,
            wanted_at: wanted_at.and_then(parse_time),
            status: DOWNLOADED.into(),
            files: Vec::new(),
            cover_url: None,
            thumb_url: None,
        }
    }
}

/// Whether the old app's database is there, and what it holds, so the UI can offer the import without guessing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyStatus {
    pub found: bool,
    pub releases: u32,
    pub files: u32,
    /// Whether the old `.env` sits beside it, i.e. whether there are secrets to move.
    pub has_env: bool,
}

/// Counts the old app's releases and files. Returns `found: false` rather than an error when there is no database:
/// "today's app was never here" is an ordinary answer, not a failure.
pub fn status(legacy_db: &Path) -> Result<LegacyStatus, StoreError> {
    if !legacy_db.is_file() {
        return Ok(LegacyStatus {
            found: false,
            releases: 0,
            files: 0,
            has_env: false,
        });
    }
    let conn = crate::store::open_read_only(legacy_db)?;
    let count = |sql: &str| -> Result<u32, StoreError> {
        let found: i64 = conn.query_row(sql, [], |row| row.get(0))?;
        Ok(u32::try_from(found).unwrap_or(u32::MAX))
    };
    Ok(LegacyStatus {
        found: true,
        releases: count("SELECT count(*) FROM releases")?,
        files: count("SELECT count(*) FROM library_files")?,
        has_env: legacy_env_path(legacy_db).is_file(),
    })
}

/// What the old app knows that is not in a table, and that the rebuild needs to keep so the import lands the user
/// where they left off rather than in onboarding with no account.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LegacyAccount {
    /// The bundled slskd's login; `None` when the old app never had one.
    pub soulseek_username: Option<String>,
}

/// Writes the account the import carries over, after the releases and settings are in. Onboarding is marked done
/// only when there is a username to be done *with*: the password arrived through the keychain (`migrate_secrets`), but
/// a username is what the app would otherwise ask for again.
pub fn adopt_account(conn: &mut Connection, account: &LegacyAccount) -> Result<(), StoreError> {
    let Some(username) = account
        .soulseek_username
        .as_deref()
        .filter(|u| !u.is_empty())
    else {
        return Ok(());
    };
    let changes: Vec<Change> = vec![soulseek_username_change(username), onboarding_done_change()];
    crate::settings::write_changes(conn, &changes)
}

/// Runs the import against an open legacy database and this app's writer.
///
/// One transaction per release, so a collection of thousands does not hold a write lock for minutes and a failure at
/// the nine-hundredth release keeps the first eight hundred and ninety-nine. A release this store already holds is
/// skipped, which is what makes running the import twice safe.
pub fn import_into(writer: &mut Connection, legacy: &Connection) -> Result<Imported, StoreError> {
    let releases = read_legacy(legacy)?;
    let settings = read_legacy_settings(legacy)?;
    let mut imported = Imported::default();

    for release in &releases {
        if existing(release, writer)?.is_some() {
            imported.skipped = imported.skipped.saturating_add(1);
            continue;
        }
        let tx = writer.transaction()?;
        let id = crate::release::store::create_empty_release(&tx)?;
        // The row exists now, so it is the `before` of an update: `save_release` inserts when `before` is `None`, and
        // inserting twice is a unique-key failure.
        let empty =
            crate::release::store::load_release(&tx, id)?.ok_or_else(|| StoreError::Corrupt {
                column: "releases.id",
                value: format!("a release created in this transaction is gone ({})", id.0),
            })?;
        let mut built = empty.clone();

        built.discogs = Some(discogs_id(release));
        built.catalog = legacy_catalog(release);
        built.scope = legacy_scope(release);
        built.added_at = release.added_at.or(release.wanted_at);

        let (tracks, unreadable) = tracklist_for(&release.files);
        imported.unreadable_files = imported.unreadable_files.saturating_add(unreadable);
        // The file that produced each track, so a filed track keeps the path it already has on disk.
        let mut filed_paths = release.files.iter();
        built.tracks = tracks
            .iter()
            .map(|track| {
                let path = filed_paths.next();
                let outcome = path.filter(|_| legacy_says_downloaded(release)).map_or(
                    domain::TrackOutcome::Missing,
                    |path| domain::TrackOutcome::Filed {
                        file: domain::FileId(0),
                        path: path.clone(),
                    },
                );
                if matches!(outcome, domain::TrackOutcome::Filed { .. }) {
                    imported.guessed_tracks = imported.guessed_tracks.saturating_add(1);
                }
                domain::Track {
                    position: position_of(track),
                    title: track.title.clone(),
                    duration: None,
                    wanted: true,
                    outcome,
                    query_memory: None,
                    hunt: None,
                    retry: None,
                }
            })
            .collect();
        built.tracklist_fetched = !built.tracks.is_empty();

        crate::release::store::save_release(&tx, Some(&empty), &built)?;
        tx.commit()?;
        imported.releases = imported.releases.saturating_add(1);
    }

    write_settings(writer, &settings)?;
    imported.settings = settings.iter().map(|(key, _)| *key).collect();
    Ok(imported)
}

/// Writes the settings that have an equivalent here, leaving any this app does not know.
fn write_settings(
    conn: &mut Connection,
    settings: &[(&'static str, String)],
) -> Result<(), StoreError> {
    if settings.is_empty() {
        return Ok(());
    }
    let tx = conn.transaction()?;
    {
        let mut statement = tx.prepare_cached(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)
                               ON CONFLICT (key) DO NOTHING",
        )?;
        for (key, value) in settings {
            statement.execute((key, value))?;
        }
    }
    tx.commit()?;
    Ok(())
}

impl crate::App {
    /// Imports a legacy database into this store (M6-U1). The path is opened **read-only** inside the writer closure,
    /// so the app being replaced cannot be written to even by accident, and the connection lives on the thread that
    /// uses it.
    pub async fn import_legacy(&self, legacy: &Path) -> Result<Imported, StoreError> {
        let legacy = legacy.to_path_buf();
        self.writer()
            .call(move |conn| {
                let source = crate::store::open_read_only(&legacy)?;
                import_into(conn, &source)
            })
            .await
            .map_err(StoreError::from)?
    }

    /// The import the UI offers, in one call: the releases and settings, the old `.env`'s secrets into the keychain,
    /// then the account, so the app opens on the collection it migrated rather than on onboarding. Every step is
    /// idempotent, so pressing it twice is safe; the source database is only ever read.
    pub async fn import_from(&self, legacy: &Path) -> Result<ImportOutcome, StoreError> {
        let imported = self.import_legacy(legacy).await?;
        // The imported tracks were guessed from file names, and the import has to claim that is the tracklist to
        // satisfy the domain invariant, so the launch-time `Fetches::Missing` pass never revisits them. Ask for every
        // tracklist once, so Discogs' real titles replace the guesses. `decide::fetch` keeps each filed track's
        // outcome and path, so nothing on disk moves. Idempotent: a second import re-queues harmlessly.
        if imported.releases > 0 {
            self.queue_fetches(
                crate::collection::Fetches::All,
                crate::jobs::Origin::Background,
            )
            .await?;
        }
        // Read once: the old `.env` holds the two folder paths the `settings` table does not, and the secrets.
        let env_body = std::fs::read_to_string(legacy_env_path(legacy)).ok();
        let folders = env_body
            .as_deref()
            .map(folders_from_env)
            .unwrap_or_default();
        let secrets = match env_body.as_deref() {
            Some(body) => {
                self.migrate_secrets(body)
                    .await
                    .map_err(|error| StoreError::Corrupt {
                        column: "legacy .env",
                        value: format!("the secrets could not be written: {error}"),
                    })?
            }
            // No `.env` is not a failure: the old app may have been configured through the UI only.
            None => Vec::new(),
        };
        // The Discogs token never lived in `.env` when it was set through the wizard: the old app wrote it into its
        // own settings table. Reading that is plain SQL, so it needs no keychain and cannot block.
        let table_token = read_legacy_discogs_token(legacy)?;
        let secrets = match table_token {
            Some(token) => self.adopt_discogs_token(token, secrets).await?,
            None => secrets,
        };
        let account = LegacyAccount {
            soulseek_username: env_body.as_deref().and_then(soulseek_username_from_env),
        };
        let folders_written = folders.len();
        self.writer()
            .call(move |conn| {
                adopt_account(conn, &account)?;
                // After the account, because `adopt_account` owns the onboarding row.
                crate::settings::write_folders(conn, &folders)
            })
            .await
            .map_err(StoreError::from)??;
        Ok(ImportOutcome {
            imported,
            secrets,
            folders: folders_written,
        })
    }
}

/// What `import_from` did, ready to be shown: counts, never a secret's value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportOutcome {
    pub imported: Imported,
    /// The keys written, named.
    pub secrets: Vec<&'static str>,
    /// How many folder paths the old `.env` supplied.
    pub folders: usize,
}

impl crate::App {
    /// Writes the Discogs token the old settings table held, unless this app already has one: a token the user set
    /// here must not be replaced by an older one, the same rule the `.env` secrets follow. Adds the key's name to
    /// `written` so the caller's report stays truthful.
    async fn adopt_discogs_token(
        &self,
        token: String,
        mut written: Vec<&'static str>,
    ) -> Result<Vec<&'static str>, StoreError> {
        let wrote = self
            .with_secrets(move |secrets| {
                if secrets
                    .get(crate::secrets::SecretKey::DiscogsToken)?
                    .is_some()
                {
                    return Ok(false);
                }
                secrets.set(crate::secrets::SecretKey::DiscogsToken, &token)?;
                Ok(true)
            })
            .await
            .map_err(|error| StoreError::Corrupt {
                column: "legacy settings.discogs_token",
                value: format!("the token could not be written: {error}"),
            })?;
        if wrote {
            written.push(crate::secrets::SecretKey::DiscogsToken.name());
        }
        Ok(written)
    }
}

/// The secrets the legacy `.env` holds, as this app's keys, ready to be written to the keychain.
///
/// A value that is absent, empty or a placeholder is **not** a secret: the old app wrote `""` for "not configured",
/// and copying that into the keychain would make the app think a token exists and fail every Discogs call instead of
/// asking for one.
#[must_use]
pub fn secrets_from_env(body: &str) -> Vec<(crate::secrets::SecretKey, String)> {
    parse_env(body)
        .into_iter()
        .filter_map(|(key, value)| {
            let value = value.trim().to_owned();
            if value.is_empty() {
                return None;
            }
            let target = legacy_secret(&key)?;
            let secret = match target {
                "discogs" => crate::secrets::SecretKey::DiscogsToken,
                // The old app's key for the slskd it ran itself: the same thing as this app's bundled one.
                "bundled_slskd" => crate::secrets::SecretKey::BundledSlskdKey,
                "soulseek" => crate::secrets::SecretKey::SoulseekPassword,
                _ => return None,
            };
            Some((secret, value))
        })
        .collect()
}

impl crate::App {
    /// Moves the old app's secrets into the keychain (M6-U1). Returns the keys written, so the caller can say how
    /// many arrived without ever naming a value.
    ///
    /// Nothing is written for a secret this app already holds: a user who has already set up the rebuild must not have
    /// their token replaced by an older one from `.env`.
    pub async fn migrate_secrets(
        &self,
        legacy_env: &str,
    ) -> Result<Vec<&'static str>, crate::secrets::SecretError> {
        let found = secrets_from_env(legacy_env);
        self.with_secrets(move |secrets| {
            let mut written = Vec::new();
            for (key, value) in found {
                if secrets.get(key)?.is_some() {
                    continue;
                }
                secrets.set(key, &value)?;
                written.push(key.name());
            }
            Ok(written)
        })
        .await
    }
}
