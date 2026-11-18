//! S11: the one window automation may run in, with per-weekday switches. Off by default, which means
//! automation always runs. A user click never obeys it. Pure: instants in, verdicts out, so the runner and the
//! claim agree on one definition.

use serde::{Deserialize, Serialize};

use crate::values::Timestamp;

/// Milliseconds in a day: the width of a window and the size of the walk.
pub const DAY_MS: i64 = 24 * 60 * 60 * 1_000;
/// Milliseconds in a week.
pub const WEEK_MS: i64 = 7 * DAY_MS;

/// A weekday, Monday first, as the settings table names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Weekday {
    Mon,
    Tue,
    Wed,
    Thu,
    Fri,
    Sat,
    Sun,
}

impl Weekday {
    pub const ALL: [Self; 7] = [
        Self::Mon,
        Self::Tue,
        Self::Wed,
        Self::Thu,
        Self::Fri,
        Self::Sat,
        Self::Sun,
    ];

    /// 0 for Monday, as `days_since_epoch` returns it.
    pub const fn index(self) -> usize {
        match self {
            Self::Mon => 0,
            Self::Tue => 1,
            Self::Wed => 2,
            Self::Thu => 3,
            Self::Fri => 4,
            Self::Sat => 5,
            Self::Sun => 6,
        }
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Mon => "mon",
            Self::Tue => "tue",
            Self::Wed => "wed",
            Self::Thu => "thu",
            Self::Fri => "fri",
            Self::Sat => "sat",
            Self::Sun => "sun",
        }
    }

    pub fn from_name(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|day| day.name() == name)
    }
}

/// The automation window. `start_minute` and `end_minute` are minutes from midnight, local time. A window whose
/// end is not after its start crosses midnight (23:00–08:00 covers 23:00 to 08:00 next day).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Schedule {
    pub start_minute: u16,
    pub end_minute: u16,
    /// The weekdays the window opens on. Empty never opens.
    pub days: [bool; 7],
}

impl Schedule {
    /// Every weekday, midnight to midnight: automation always allowed (the default when no window is set).
    pub const ALWAYS: Self = Self {
        start_minute: 0,
        end_minute: 0,
        days: [true; 7],
    };

    /// The window today's app defaults to: nothing configured means automation always allowed.
    pub const fn new(start_minute: u16, end_minute: u16, days: [bool; 7]) -> Self {
        Self {
            start_minute,
            end_minute,
            days,
        }
    }

    /// Midnight to midnight on the chosen days.
    pub const fn whole_day(days: [bool; 7]) -> Self {
        Self {
            start_minute: 0,
            end_minute: 0,
            days,
        }
    }

    /// Whether the window is open at `at`, given the local time of `at`.
    pub fn is_open(&self, local: LocalInstant) -> bool {
        let minute = local.minute_of_day();
        if self.start_minute == self.end_minute {
            return self.days[local.weekday.index()];
        }
        if self.start_minute < self.end_minute {
            // Same day: the window's day is today.
            (self.start_minute..self.end_minute).contains(&minute)
                && self.days[local.weekday.index()]
        } else {
            // Across midnight: before the end is yesterday's window, from the start is today's.
            if minute < self.end_minute {
                self.days[local.weekday.index().checked_sub(1).unwrap_or(6)]
            } else {
                (self.start_minute..24 * 60).contains(&minute) && self.days[local.weekday.index()]
            }
        }
    }

    /// The first instant at or after `now` the window is open, walking forward a day at a time. `None` when no
    /// weekday is switched on, so nothing ever opens.
    pub fn next_opening(
        &self,
        now: Timestamp,
        local_of: impl Fn(Timestamp) -> LocalInstant,
    ) -> Option<Timestamp> {
        if self.days.iter().all(|day| !*day) {
            return None;
        }
        let mut candidate = now;
        for _ in 0..8 {
            let local = local_of(candidate);
            if self.is_open(local) {
                return Some(candidate);
            }
            candidate = self.seek_next_day(candidate, local, &local_of);
        }
        None
    }

    /// The next instant the window could open after `from`, moving to the next switched-on day first.
    fn seek_next_day(
        &self,
        from: Timestamp,
        local: LocalInstant,
        local_of: &impl Fn(Timestamp) -> LocalInstant,
    ) -> Timestamp {
        let minute = i64::from(local.minute_of_day());
        // Later today, if the window has not started yet.
        if minute < i64::from(self.start_minute) {
            return from.plus(std::time::Duration::from_millis(
                u64::try_from((i64::from(self.start_minute) - minute) * 60_000).unwrap_or(0),
            ));
        }
        let mut day = from.plus(std::time::Duration::from_millis(
            u64::try_from((24 * 60 - minute) * 60_000).unwrap_or(0),
        ));
        for _ in 0..7 {
            let local = local_of(day);
            if self.days[local.weekday.index()] {
                return day;
            }
            day = day.plus(std::time::Duration::from_millis(
                u64::try_from(DAY_MS).unwrap_or(0),
            ));
        }
        day
    }
}

impl Default for Schedule {
    fn default() -> Self {
        Self::ALWAYS
    }
}

/// A timestamp as the local calendar sees it: which weekday, and how far into the day.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LocalInstant {
    pub weekday: Weekday,
    /// Minutes since local midnight, 0 to 1439.
    pub minutes: u16,
}

impl LocalInstant {
    pub const fn minute_of_day(self) -> u16 {
        self.minutes
    }
}

/// The local calendar for a timestamp. A port, because only the app knows the machine's time zone.
pub trait Zone: Send + Sync + std::fmt::Debug {
    fn local(&self, at: Timestamp) -> LocalInstant;
}

/// UTC, for tests and for machines whose local time is UTC.
#[derive(Debug, Default, Clone, Copy)]
pub struct UtcZone;

impl Zone for UtcZone {
    fn local(&self, at: Timestamp) -> LocalInstant {
        let epoch_day = at.0.div_euclid(DAY_MS);
        let minute_of_day = at.0.rem_euclid(DAY_MS) / 60_000;
        // 1970-01-01 was a Thursday: day 0 is index 3 counting Monday as 0.
        let weekday = (epoch_day + 3).rem_euclid(7);
        LocalInstant {
            weekday: Weekday::ALL[usize::try_from(weekday).unwrap_or(0)],
            minutes: u16::try_from(minute_of_day).unwrap_or(0),
        }
    }
}

/// A window that reads a fixed local time, for tests that only care about the gate.
#[derive(Debug, Clone, Copy)]
pub struct FixedZone {
    pub instant: LocalInstant,
}

impl Zone for FixedZone {
    fn local(&self, _at: Timestamp) -> LocalInstant {
        self.instant
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local(weekday: Weekday, hour: u16, minute: u16) -> LocalInstant {
        LocalInstant {
            weekday,
            minutes: hour * 60 + minute,
        }
    }

    const NIGHT: Schedule = Schedule::new(60, 8 * 60, [true; 7]);

    #[test]
    fn a_same_day_window_is_open_only_between_its_ends() {
        assert!(!NIGHT.is_open(local(Weekday::Mon, 0, 30)));
        assert!(NIGHT.is_open(local(Weekday::Mon, 1, 0)));
        assert!(NIGHT.is_open(local(Weekday::Mon, 7, 59)));
        assert!(!NIGHT.is_open(local(Weekday::Mon, 8, 0)));
    }

    #[test]
    fn a_window_across_midnight_belongs_to_the_day_it_starts() {
        let overnight = Schedule::new(23 * 60, 8 * 60, [true, true, true, true, true, true, false]);
        // Monday 02:00 is Sunday's window, and Sunday is off.
        assert!(!overnight.is_open(local(Weekday::Mon, 2, 0)));
        // Tuesday 02:00 is Monday's window, which is on.
        assert!(overnight.is_open(local(Weekday::Tue, 2, 0)));
        // Monday 23:30 is Monday's window.
        assert!(overnight.is_open(local(Weekday::Mon, 23, 30)));
        // Sunday 23:30 is Sunday's window, off.
        assert!(!overnight.is_open(local(Weekday::Sun, 23, 30)));
    }

    #[test]
    fn a_whole_day_window_follows_its_weekdays() {
        let weekends = Schedule::whole_day([false, false, false, false, false, true, true]);
        assert!(weekends.is_open(local(Weekday::Sat, 3, 0)));
        assert!(!weekends.is_open(local(Weekday::Wed, 12, 0)));
    }

    #[test]
    fn a_window_with_no_weekday_never_opens() {
        let never = Schedule::whole_day([false; 7]);
        assert!(!never.is_open(local(Weekday::Mon, 12, 0)));
        assert_eq!(
            never.next_opening(Timestamp(0), |at| UtcZone.local(at)),
            None
        );
    }

    #[test]
    fn always_is_the_default_and_is_always_open() {
        let schedule = Schedule::default();
        assert_eq!(schedule, Schedule::ALWAYS);
        for weekday in Weekday::ALL {
            assert!(schedule.is_open(local(weekday, 12, 0)));
        }
    }

    #[test]
    fn the_next_opening_is_the_start_today_or_the_next_switched_on_day() {
        // UTC midnight of 2026-01-05 is a Monday (Timestamp is ms).
        let monday = Timestamp(1_767_571_200_000);
        let daytime = Schedule::new(9 * 60, 17 * 60, [true; 7]);
        assert_eq!(
            daytime.next_opening(monday, |at| UtcZone.local(at)),
            Some(monday.plus(std::time::Duration::from_hours(9))),
            "opens at 09:00 the same day"
        );

        // Weekends only, asked on a Monday morning: Saturday 00:00 is next.
        let weekends = Schedule::whole_day([false, false, false, false, false, true, true]);
        let opening = weekends
            .next_opening(monday, |at| UtcZone.local(at))
            .expect("Saturday");
        assert_eq!(
            UtcZone.local(opening).weekday,
            Weekday::Sat,
            "the weekend window opens on Saturday"
        );
        assert_eq!(UtcZone.local(opening).minutes, 0, "at the start of the day");
    }

    #[test]
    fn utc_reads_epoch_days_as_weekdays() {
        // 1970-01-01 was a Thursday.
        assert_eq!(UtcZone.local(Timestamp(0)).weekday, Weekday::Thu);
        assert_eq!(
            UtcZone.local(Timestamp(DAY_MS)).weekday,
            Weekday::Fri,
            "the next day"
        );
        assert_eq!(
            UtcZone.local(Timestamp(12 * 60 * 60 * 1_000)).minutes,
            12 * 60
        );
    }
}
