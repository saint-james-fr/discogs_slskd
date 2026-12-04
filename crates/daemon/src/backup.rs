//! Backups: a folder per snapshot holding the database plus the two files that make a restore complete.
//!
//! `SQLite`'s own `VACUUM INTO` reads a consistent copy while the daemon writes, so a timer running `backup` needs no
//! downtime. The secrets and `daemon.json` ride along because a restore that loses the Discogs token is not a restore.

use std::path::{Path, PathBuf};

use anyhow::Context as _;
use dss_core::clock::{Clock as _, SystemClock};

/// The files that belong in a backup, beside `app.db`.
const COMPANIONS: [&str; 2] = ["secrets.json", "daemon.json"];

/// Writes one snapshot under `root` and returns its folder.
#[expect(
    clippy::disallowed_methods,
    reason = "a backup copies the two small files beside the database; the database itself goes through the store"
)]
pub(crate) fn write(db: &Path, root: &Path, label: &str) -> anyhow::Result<PathBuf> {
    let folder = unique(root, label);
    std::fs::create_dir_all(&folder).with_context(|| format!("creating {}", folder.display()))?;
    dss_core::store::snapshot(db, &folder.join("app.db")).context("snapshotting the database")?;
    let data_dir = db.parent().unwrap_or_else(|| Path::new("."));
    for name in COMPANIONS {
        let source = data_dir.join(name);
        if !source.is_file() {
            continue;
        }
        let dest = folder.join(name);
        std::fs::copy(&source, &dest).with_context(|| format!("copying {name} into the backup"))?;
        restrict(&dest)?;
    }
    Ok(folder)
}

/// Before the store is opened for writing: a migration cannot be undone by pulling an older image, so the file it is
/// about to change is kept first. Returns the folder when a backup was taken.
pub(crate) fn before_migration(db: &Path, root: &Path) -> anyhow::Result<Option<PathBuf>> {
    if !db.is_file() {
        return Ok(None);
    }
    let found = dss_core::store::schema_version(db).context("reading the schema version")?;
    if found >= dss_core::store::LATEST_VERSION {
        return Ok(None);
    }
    Ok(Some(write(db, root, &format!("pre-migration-v{found}"))?))
}

/// `<root>/<label>-<seconds>`, with a counter when two snapshots land in the same second.
fn unique(root: &Path, label: &str) -> PathBuf {
    let seconds = SystemClock.now().0 / 1_000;
    let mut folder = root.join(format!("{label}-{seconds}"));
    let mut counter = 2;
    while folder.exists() {
        folder = root.join(format!("{label}-{seconds}-{counter}"));
        counter += 1;
    }
    folder
}

/// A copy of a secret must stay a secret.
#[cfg(unix)]
fn restrict(path: &Path) -> anyhow::Result<()> {
    use std::os::unix::fs::PermissionsExt as _;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
        .with_context(|| format!("restricting {}", path.display()))
}

/// Windows has no POSIX mode bits; the user's profile ACL is the boundary.
#[cfg(not(unix))]
#[expect(
    clippy::unnecessary_wraps,
    reason = "the signature matches the fallible Unix mode change"
)]
fn restrict(_path: &Path) -> anyhow::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use dss_core::store::{LATEST_VERSION, migrate, open};

    #[expect(
        clippy::disallowed_methods,
        reason = "the test writes the file a running daemon would have written"
    )]
    fn store(dir: &Path) -> PathBuf {
        let path = dir.join("app.db");
        let mut conn = open(&path).unwrap();
        migrate(&mut conn).unwrap();
        conn.execute_batch("CREATE TABLE scratch (x INTEGER); INSERT INTO scratch VALUES (7);")
            .unwrap();
        std::fs::write(dir.join("secrets.json"), "{}").unwrap();
        path
    }

    #[test]
    fn a_backup_holds_the_database_and_the_secrets() {
        let dir = tempfile::tempdir().unwrap();
        let db = store(dir.path());
        let root = dir.path().join("backups");

        let folder = write(&db, &root, "backup").unwrap();

        assert!(folder.join("app.db").is_file());
        assert!(folder.join("secrets.json").is_file());
        assert_eq!(
            dss_core::store::schema_version(&folder.join("app.db")).unwrap(),
            LATEST_VERSION
        );
    }

    #[test]
    fn two_backups_in_one_second_do_not_collide() {
        let dir = tempfile::tempdir().unwrap();
        let db = store(dir.path());
        let root = dir.path().join("backups");
        let first = write(&db, &root, "backup").unwrap();
        let second = write(&db, &root, "backup").unwrap();
        assert_ne!(first, second);
    }

    #[test]
    fn an_up_to_date_store_is_not_backed_up_before_opening() {
        let dir = tempfile::tempdir().unwrap();
        let db = store(dir.path());
        assert!(
            before_migration(&db, &dir.path().join("backups"))
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn an_older_store_is_backed_up_before_migrating() {
        let dir = tempfile::tempdir().unwrap();
        let db = store(dir.path());
        {
            let conn = open(&db).unwrap();
            conn.pragma_update(None, "user_version", LATEST_VERSION - 1)
                .unwrap();
        }
        let taken = before_migration(&db, &dir.path().join("backups")).unwrap();
        let folder = taken.expect("an older store is backed up");
        assert!(folder.join("app.db").is_file());
    }
}
