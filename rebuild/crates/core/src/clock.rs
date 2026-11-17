//! The Clock port: the only way core code learns the time or waits for it.

use std::fmt::Debug;
use std::future::Future;
use std::pin::Pin;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use domain::Timestamp;
use tokio::sync::watch;

pub type Sleep<'a> = Pin<Box<dyn Future<Output = ()> + Send + 'a>>;

pub trait Clock: Send + Sync + Debug {
    fn now(&self) -> Timestamp;

    /// Resolves once `now() >= at`.
    fn sleep_until(&self, at: Timestamp) -> Sleep<'_>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> Timestamp {
        #[expect(
            clippy::disallowed_methods,
            reason = "SystemClock is the one real clock"
        )]
        let since_epoch = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default();
        Timestamp(i64::try_from(since_epoch.as_millis()).unwrap_or(i64::MAX))
    }

    fn sleep_until(&self, at: Timestamp) -> Sleep<'_> {
        let wait =
            Duration::from_millis(u64::try_from(at.0.saturating_sub(self.now().0)).unwrap_or(0));
        #[expect(
            clippy::disallowed_methods,
            reason = "SystemClock is the one real clock"
        )]
        let sleep = tokio::time::sleep(wait);
        Box::pin(sleep)
    }
}

/// Time that only moves when told to. Sleepers wake as soon as `advance` passes their deadline.
#[derive(Debug)]
pub struct ManualClock {
    now: watch::Sender<Timestamp>,
}

impl ManualClock {
    pub fn new(start: Timestamp) -> Self {
        Self {
            now: watch::Sender::new(start),
        }
    }

    pub fn advance(&self, by: Duration) {
        self.now.send_modify(|now| *now = now.plus(by));
    }
}

impl Clock for ManualClock {
    fn now(&self) -> Timestamp {
        *self.now.borrow()
    }

    fn sleep_until(&self, at: Timestamp) -> Sleep<'_> {
        let mut now = self.now.subscribe();
        Box::pin(async move {
            // Err only if the clock was dropped, and it outlives this future.
            drop(now.wait_for(|now| *now >= at).await);
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn manual_sleep_wakes_when_advanced_past_the_deadline() {
        let clock = ManualClock::new(Timestamp(0));
        let sleep = clock.sleep_until(Timestamp(1_000));
        clock.advance(Duration::from_millis(999));
        clock.advance(Duration::from_millis(1));
        sleep.await;
        assert_eq!(clock.now(), Timestamp(1_000));
    }
}
