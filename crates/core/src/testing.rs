//! Doors into the store for tests only (`debug_assertions`, or the `testing` feature for release-mode benches).
//! Production code changes state through `App::handle` alone; these let tests set up and inspect rows directly.

use rusqlite::Connection;

use crate::App;

pub use crate::jobs::queue::{
    claim, clear_failed, enqueue, finish, release, renew, requeue_expired,
};
pub use crate::release::list::auto_scoped as auto_scope;
pub use crate::release::store::{load_release, load_releases, save_release};

/// Runs `f` on the app's write connection.
pub async fn with_connection<T, F>(app: &App, f: F) -> T
where
    T: Send + 'static,
    F: FnOnce(&mut Connection) -> T + Send + 'static,
{
    #[expect(
        clippy::expect_used,
        reason = "test helper: a stopped writer fails the test"
    )]
    app.writer().call(f).await.expect("store writer stopped")
}

/// What a commit that enqueued does: wakes a runner waiting for work. For jobs `enqueue`d by hand.
pub fn wake_runner(app: &App) {
    app.announcer().enqueued();
}
