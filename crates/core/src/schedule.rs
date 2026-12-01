//! The automation window as the queue needs it (S11): is it open now, and when does it next open. Read fresh
//! from settings at every claim, so a schedule change applies without a restart.

use domain::Timestamp;
use domain::schedule::{Schedule, Zone};
use rusqlite::Connection;

use crate::jobs::Window;
use crate::settings::read_schedule;
use crate::store::StoreError;

/// The window at `now`, from the stored schedule and the machine's calendar.
pub fn window(conn: &Connection, now: Timestamp, zone: &dyn Zone) -> Result<Window, StoreError> {
    let schedule = read_schedule(conn)?;
    Ok(build(&schedule, now, zone))
}

/// The window with the schedule already read (the runner reads it once per claim).
pub fn build(schedule: &Schedule, now: Timestamp, zone: &dyn Zone) -> Window {
    if schedule.is_open(zone.local(now)) {
        return Window {
            open: true,
            opens_at: None,
        };
    }
    Window {
        open: false,
        opens_at: schedule.next_opening(now, |at| zone.local(at)),
    }
}

/// The machine's own calendar, through `time`'s local offset: no time-zone database and no unsafe code.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemZone;

impl Zone for SystemZone {
    fn local(&self, at: Timestamp) -> domain::LocalInstant {
        use domain::schedule::Weekday;
        use time::{OffsetDateTime, UtcOffset};

        let seconds = at.0.div_euclid(1_000);
        let Ok(utc) = OffsetDateTime::from_unix_timestamp(seconds) else {
            return domain::schedule::UtcZone.local(at);
        };
        // The local offset can be unknown on a first call in some environments; UTC is the honest fallback.
        let local = UtcOffset::current_local_offset().map_or(utc, |offset| utc.to_offset(offset));
        let weekday = match local.weekday() {
            time::Weekday::Monday => Weekday::Mon,
            time::Weekday::Tuesday => Weekday::Tue,
            time::Weekday::Wednesday => Weekday::Wed,
            time::Weekday::Thursday => Weekday::Thu,
            time::Weekday::Friday => Weekday::Fri,
            time::Weekday::Saturday => Weekday::Sat,
            time::Weekday::Sunday => Weekday::Sun,
        };
        domain::LocalInstant {
            weekday,
            minutes: u16::from(local.hour()) * 60 + u16::from(local.minute()),
        }
    }
}
