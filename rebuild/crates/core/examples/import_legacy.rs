//! Re-runs the legacy import against an existing store, the same call Setup's import makes.
//!
//! A release the store already holds is skipped, so this is for the store it never imported — or for running the
//! import again after the mapping it used was fixed. `replay` repairs a store the older import filled from file
//! names, using the tracklists the old app stored. Nothing is deleted; nothing on disk moves.
//!
//! ```bash
//! cargo run -p dss-core --example import_legacy -- <store app.db> <legacy app.db> [replay]
//! ```

use std::path::PathBuf;
use std::sync::Arc;

use dss_core::App;
use dss_core::clock::{Clock, SystemClock};
use dss_core::secrets::{SecretError, SecretKey, SecretStore};
use dss_core::store::{Readers, Writer, open};

#[expect(
    clippy::print_stdout,
    reason = "this example exists to print what the import did"
)]
fn report(line: &str) {
    println!("{line}");
}

/// The keychain is not needed to import releases; a store that refuses every write keeps the example off a real
/// keychain in a script.
#[derive(Debug)]
struct NoSecrets;

impl SecretStore for NoSecrets {
    fn get(&self, _key: SecretKey) -> Result<Option<String>, SecretError> {
        Ok(None)
    }

    fn set(&self, _key: SecretKey, _value: &str) -> Result<(), SecretError> {
        Ok(())
    }

    fn delete(&self, _key: SecretKey) -> Result<(), SecretError> {
        Ok(())
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let store = PathBuf::from(
        args.next()
            .ok_or("usage: import_legacy <store app.db> <legacy app.db> [replay]")?,
    );
    let legacy = PathBuf::from(
        args.next()
            .ok_or("usage: import_legacy <store app.db> <legacy app.db> [replay]")?,
    );
    let replay = args.next().is_some_and(|mode| mode == "replay");

    let (writer, _thread) = Writer::spawn(open(&store)?)?;
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let app = App::new(writer, clock, Arc::new(NoSecrets)).with_readers(Readers::new(&store));
    if replay {
        let repaired = app.replay_legacy_tracklists(&legacy).await?;
        report(&format!(
            "replayed {} tracklists, {} already real",
            repaired.releases, repaired.skipped,
        ));
        return Ok(());
    }
    let outcome = app.import_from(&legacy).await?;
    report(&format!(
        "imported {} releases, skipped {} already here, {} guessed tracks, {} unreadable files",
        outcome.imported.releases,
        outcome.imported.skipped,
        outcome.imported.guessed_tracks,
        outcome.imported.unreadable_files,
    ));
    Ok(())
}
