use std::collections::HashMap;
use std::path::PathBuf;

use domain::schedule::{Schedule, Weekday};
use domain::search::{RankRules, TierOrder};
use domain::{JobPayload, QualityTier, Timestamp};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

use super::{DiskSpace, EngineMode, Folders, Preferences, Settings};
use crate::collection::DiscogsList;
use crate::jobs::{Origin, enqueue};
use crate::store::{StoreError, text_column};

const DOWNLOADS: &str = "folders.downloads";
const INCOMPLETE: &str = "folders.incomplete";
const LIBRARY: &str = "folders.library";
const DISCOGS_USERNAME: &str = "discogs.username";
const ONBOARDING_DONE: &str = "onboarding.done";
const QUALITY_FLOOR: &str = "preferences.quality_floor";
const TIER_ORDER: &str = "preferences.tier_order";
const AUTO_SEARCH: &str = "preferences.auto_search";
const AUTO_TRANSFER: &str = "preferences.auto_transfer";
const AUTO_INCLUDE_WANTLIST: &str = "preferences.auto_include_wantlist";
/// The auto stages' library filter as JSON; no row is the whole collection (story 7.2).
const AUTO_SCOPE: &str = "preferences.auto_scope";
const DISK_GUARD_ENABLED: &str = "disk_guard.enabled";
const MIN_FREE_GB: &str = "disk_guard.min_free_gb";
/// Row 9.2: how long a transfer may sit in a peer's queue before the track moves on.
const QUEUE_WAIT_MINUTES: &str = "transfers.queue_wait_minutes";
/// S11: `start_minute,end_minute,mon,wed,…` — a subset of weekdays that are switched on.
const SCHEDULE: &str = "schedule.window";
const SOULSEEK_USERNAME: &str = "soulseek.username";
const ENGINE_MODE: &str = "engine.mode";
const EXTERNAL_URL: &str = "engine.external_url";
const EXTERNAL: &str = "external";
const SYNCED_COLLECTION: &str = "discogs.synced_until.collection";
const SYNCED_WANTLIST: &str = "discogs.synced_until.wantlist";

text_column!(tier_to_sql, tier_from_sql, "settings.preferences.quality_floor", QualityTier {
    Wav => "wav",
    Flac => "flac",
    Alac => "alac",
    Mp3High => "mp3_320",
    Mp3Low => "mp3_low",
    Other => "other",
});

/// A key and its new value; `None` removes the row, which reads back as the default.
pub(crate) type Change = (&'static str, Option<String>);

/// How sources rank, from settings.
pub(crate) fn read_ranking(conn: &Connection) -> Result<RankRules, StoreError> {
    let preferences = read_settings(conn)?.preferences;
    Ok(RankRules {
        tier_order: preferences.tier_order,
        floor: preferences.quality_floor,
    })
}

/// Tier names best first, comma-separated. No row is the default order.
fn tier_order_to_sql(order: TierOrder) -> Option<String> {
    (order != TierOrder::DEFAULT).then(|| order.tiers().map(tier_to_sql).join(","))
}

fn tier_order_from_sql(value: Option<String>) -> Result<TierOrder, StoreError> {
    let Some(value) = value else {
        return Ok(TierOrder::DEFAULT);
    };
    let corrupt = || StoreError::Corrupt {
        column: TIER_ORDER,
        value: value.clone(),
    };
    let tiers: Vec<QualityTier> = value
        .split(',')
        .map(tier_from_sql)
        .collect::<Result<_, _>>()?;
    let tiers: [QualityTier; 6] = tiers.try_into().map_err(|_| corrupt())?;
    TierOrder::new(tiers).ok_or_else(corrupt)
}

pub(crate) fn read_settings(conn: &Connection) -> Result<Settings, StoreError> {
    let mut statement = conn.prepare_cached("SELECT key, value FROM settings")?;
    let rows: HashMap<String, String> = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let text = |key: &str| rows.get(key).cloned();
    let flag = |key: &'static str| match rows.get(key).map(String::as_str) {
        None | Some("0") => Ok(false),
        Some("1") => Ok(true),
        Some(other) => Err(StoreError::Corrupt {
            column: key,
            value: other.to_owned(),
        }),
    };
    let folders = match (text(DOWNLOADS), text(INCOMPLETE), text(LIBRARY)) {
        (Some(downloads), Some(incomplete), Some(library)) => Some(Folders {
            downloads: PathBuf::from(downloads),
            incomplete: PathBuf::from(incomplete),
            library: PathBuf::from(library),
        }),
        _ => None,
    };
    let engine = match rows.get(ENGINE_MODE).map(String::as_str) {
        None => EngineMode::Bundled,
        Some(EXTERNAL) => EngineMode::External {
            url: text(EXTERNAL_URL).ok_or_else(|| StoreError::Corrupt {
                column: EXTERNAL_URL,
                value: String::new(),
            })?,
        },
        Some(other) => {
            return Err(StoreError::Corrupt {
                column: ENGINE_MODE,
                value: other.to_owned(),
            });
        }
    };
    let disk_guard_enabled = match rows.get(DISK_GUARD_ENABLED).map(String::as_str) {
        None | Some("1") => true,
        Some("0") => false,
        Some(other) => {
            return Err(StoreError::Corrupt {
                column: DISK_GUARD_ENABLED,
                value: other.to_owned(),
            });
        }
    };
    // Row 9.2's limit, in minutes. Today's app had `transfer_queue_wait_minutes`; this is the same setting, and the
    // default is what the countdown has always shown.
    let queue_wait_minutes = text(QUEUE_WAIT_MINUTES)
        .map(|value| {
            value.parse::<u32>().map_err(|_| StoreError::Corrupt {
                column: QUEUE_WAIT_MINUTES,
                value,
            })
        })
        .transpose()?
        .unwrap_or(5);
    let min_free_gb = text(MIN_FREE_GB)
        .map(|value| {
            value.parse::<u32>().map_err(|_| StoreError::Corrupt {
                column: MIN_FREE_GB,
                value,
            })
        })
        .transpose()?
        .unwrap_or(50);
    Ok(Settings {
        folders,
        disk_space: DiskSpace {
            enabled: disk_guard_enabled,
            min_free_gb,
        },
        discogs_username: text(DISCOGS_USERNAME),
        soulseek_username: text(SOULSEEK_USERNAME),
        engine,
        onboarding_done: flag(ONBOARDING_DONE)?,
        auto_scope: text(AUTO_SCOPE),
        preferences: Preferences {
            queue_wait_minutes,
            quality_floor: text(QUALITY_FLOOR)
                .map(|tier| tier_from_sql(&tier))
                .transpose()?,
            tier_order: tier_order_from_sql(text(TIER_ORDER))?,
            auto_search: flag(AUTO_SEARCH)?,
            auto_transfer: flag(AUTO_TRANSFER)?,
            auto_include_wantlist: flag(AUTO_INCLUDE_WANTLIST)?,
        },
    })
}

/// A job to enqueue with the settings change, in the same transaction.
pub(super) type FollowUp = (JobPayload, Origin, Timestamp);

/// The automation window (S11). No row is "no window": automation always runs.
pub(crate) fn read_schedule(conn: &Connection) -> Result<Schedule, StoreError> {
    let value: Option<String> = conn
        .prepare_cached("SELECT value FROM settings WHERE key = ?1")?
        .query_row([SCHEDULE], |row| row.get(0))
        .optional()?;
    let Some(value) = value else {
        return Ok(Schedule::ALWAYS);
    };
    parse_schedule(&value)
}

/// `start,end,day,day,…`: minutes from midnight and the weekdays that open the window.
fn parse_schedule(value: &str) -> Result<Schedule, StoreError> {
    let corrupt = || StoreError::Corrupt {
        column: SCHEDULE,
        value: value.to_owned(),
    };
    let mut parts = value.split(',');
    let start = parts
        .next()
        .ok_or_else(corrupt)?
        .parse()
        .map_err(|_| corrupt())?;
    let end = parts
        .next()
        .ok_or_else(corrupt)?
        .parse()
        .map_err(|_| corrupt())?;
    let mut days = [false; 7];
    for name in parts {
        let day = Weekday::from_name(name).ok_or_else(corrupt)?;
        days[day.index()] = true;
    }
    Ok(Schedule::new(start, end, days))
}

/// The value `parse_schedule` reads back.
fn schedule_to_sql(schedule: Schedule) -> Option<String> {
    if schedule == Schedule::ALWAYS {
        return None;
    }
    let days: Vec<&str> = Weekday::ALL
        .into_iter()
        .filter(|day| schedule.days[day.index()])
        .map(Weekday::name)
        .collect();
    let mut parts = vec![
        schedule.start_minute.to_string(),
        schedule.end_minute.to_string(),
    ];
    parts.extend(days.into_iter().map(str::to_owned));
    Some(parts.join(","))
}

/// Returns whether the follow-up was enqueued (it may already be queued).
pub(crate) fn write(
    conn: &mut Connection,
    changes: &[Change],
    follow_up: Option<&FollowUp>,
) -> Result<bool, StoreError> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for (key, value) in changes {
        match value {
            Some(value) => tx.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)
                 ON CONFLICT (key) DO UPDATE SET value = excluded.value",
                params![key, value],
            )?,
            None => tx.execute("DELETE FROM settings WHERE key = ?1", [key])?,
        };
    }
    let enqueued = match follow_up {
        Some((job, origin, now)) => enqueue(&tx, job, *origin, *now)?.is_some(),
        None => false,
    };
    tx.commit()?;
    Ok(enqueued)
}

/// `save_folders` refuses a path that is not UTF-8 before it gets here.
pub(super) fn folder_changes(folders: &Folders) -> [Change; 3] {
    let text = |path: &PathBuf| path.to_str().map(str::to_owned);
    [
        (DOWNLOADS, text(&folders.downloads)),
        (INCOMPLETE, text(&folders.incomplete)),
        (LIBRARY, text(&folders.library)),
    ]
}

const fn synced_key(list: DiscogsList) -> &'static str {
    match list {
        DiscogsList::Collection => SYNCED_COLLECTION,
        DiscogsList::Wantlist => SYNCED_WANTLIST,
    }
}

/// The newest `added_at` the last completed sync of `list` saw: an incremental sync walks at least down to it.
pub(crate) fn synced_until(
    conn: &Connection,
    list: DiscogsList,
) -> Result<Option<Timestamp>, StoreError> {
    let key = synced_key(list);
    let value: Option<String> = conn
        .prepare_cached("SELECT value FROM settings WHERE key = ?1")?
        .query_row([key], |row| row.get(0))
        .optional()?;
    value
        .map(|value| {
            value
                .parse()
                .map(Timestamp)
                .map_err(|_| StoreError::Corrupt { column: key, value })
        })
        .transpose()
}

pub(crate) fn synced_until_change(list: DiscogsList, until: Option<Timestamp>) -> Change {
    (synced_key(list), until.map(|until| until.0.to_string()))
}

/// Connecting or disconnecting may change the account, so the next sync walks every page again.
pub(super) fn discogs_change(username: Option<&str>) -> [Change; 3] {
    [
        (DISCOGS_USERNAME, username.map(str::to_owned)),
        synced_until_change(DiscogsList::Collection, None),
        synced_until_change(DiscogsList::Wantlist, None),
    ]
}

pub(super) fn soulseek_username_change(username: &str) -> Change {
    (SOULSEEK_USERNAME, Some(username.to_owned()))
}

/// Bundled mode keeps the external address, so switching back offers it again.
pub(super) fn engine_changes(mode: &EngineMode) -> Vec<Change> {
    match mode {
        EngineMode::Bundled => vec![(ENGINE_MODE, None)],
        EngineMode::External { url } => vec![
            (ENGINE_MODE, Some(EXTERNAL.to_owned())),
            (EXTERNAL_URL, Some(url.clone())),
        ],
    }
}

pub(super) fn onboarding_done_change() -> Change {
    (ONBOARDING_DONE, Some(flag(true)))
}

/// The automation window, saved on its own because it is not part of the preferences form.
pub(super) fn schedule_change(schedule: Schedule) -> Change {
    (SCHEDULE, schedule_to_sql(schedule))
}

pub(super) fn preference_changes(preferences: Preferences) -> [Change; 6] {
    [
        (
            QUEUE_WAIT_MINUTES,
            Some(preferences.queue_wait_minutes.to_string()),
        ),
        (
            QUALITY_FLOOR,
            preferences
                .quality_floor
                .map(|tier| tier_to_sql(tier).to_owned()),
        ),
        (TIER_ORDER, tier_order_to_sql(preferences.tier_order)),
        (AUTO_SEARCH, Some(flag(preferences.auto_search))),
        (AUTO_TRANSFER, Some(flag(preferences.auto_transfer))),
        (
            AUTO_INCLUDE_WANTLIST,
            Some(flag(preferences.auto_include_wantlist)),
        ),
    ]
}

fn flag(value: bool) -> String {
    if value { "1" } else { "0" }.to_owned()
}
