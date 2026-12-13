//! The Secrets port in a file: daemon and unsigned desktop.
//!
//! The OS keychain pins an entry's access to the caller's code signature. Ad-hoc / unsigned binaries get a new hash
//! every rebuild, so a keychain read blocks on a stranger prompt (or never resolves for a non-GUI caller). Until the
//! desktop is Developer-ID signed, both shells keep `<data dir>/secrets.json` at mode `0600`.

use std::collections::BTreeMap;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use dss_core::secrets::{SecretError, SecretKey, SecretStore};

const FILE: &str = "secrets.json";

/// The four secrets in one JSON object, keyed by [`SecretKey::name`].
#[derive(Debug)]
pub struct FileSecrets {
    path: PathBuf,
    /// Serialises read-modify-write, so two settings writes cannot lose each other's keys.
    lock: Mutex<()>,
}

impl FileSecrets {
    /// `data_dir` is the directory holding `app.db`.
    #[must_use]
    pub fn new(data_dir: &Path) -> Self {
        Self::at(data_dir.join(FILE))
    }

    fn at(path: PathBuf) -> Self {
        Self {
            path,
            lock: Mutex::new(()),
        }
    }

    /// True when the file is missing or holds no keys (migration may fill it from the keychain).
    pub fn is_vacant(&self) -> Result<bool, SecretError> {
        Ok(self.read()?.is_empty())
    }

    fn read(&self) -> Result<BTreeMap<String, String>, SecretError> {
        match std::fs::read_to_string(&self.path) {
            Ok(body) => serde_json::from_str(&body).map_err(|error| SecretError(error.to_string())),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BTreeMap::new()),
            Err(error) => Err(SecretError(error.to_string())),
        }
    }

    fn write(&self, values: &BTreeMap<String, String>) -> Result<(), SecretError> {
        let body = serde_json::to_vec(values).map_err(|error| SecretError(error.to_string()))?;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt as _;
            options.mode(0o600);
        }
        options
            .open(&self.path)
            .and_then(|mut file| file.write_all(&body))
            .map_err(|error| SecretError(error.to_string()))
    }
}

impl SecretStore for FileSecrets {
    fn get(&self, key: SecretKey) -> Result<Option<String>, SecretError> {
        Ok(self.read()?.get(key.name()).cloned())
    }

    fn set(&self, key: SecretKey, value: &str) -> Result<(), SecretError> {
        let _held = self
            .lock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut values = self.read()?;
        values.insert(key.name().to_owned(), value.to_owned());
        self.write(&values)
    }

    fn delete(&self, key: SecretKey) -> Result<(), SecretError> {
        let _held = self
            .lock
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut values = self.read()?;
        if values.remove(key.name()).is_none() {
            return Ok(());
        }
        self.write(&values)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_secret_survives_a_restart_and_a_delete_removes_it() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = dir.path().join(FILE);
        let store = FileSecrets::at(path.clone());
        store.set(SecretKey::DiscogsToken, "tok").expect("a write");

        let reopened = FileSecrets::at(path);
        assert_eq!(
            reopened.get(SecretKey::DiscogsToken).expect("a read"),
            Some("tok".to_owned())
        );
        assert_eq!(
            reopened.get(SecretKey::SoulseekPassword).expect("a read"),
            None
        );

        reopened.delete(SecretKey::DiscogsToken).expect("a delete");
        reopened
            .delete(SecretKey::DiscogsToken)
            .expect("deleting twice is harmless");
        assert_eq!(reopened.get(SecretKey::DiscogsToken).expect("a read"), None);
    }

    #[cfg(unix)]
    #[test]
    fn the_file_is_readable_only_by_its_owner() {
        use std::os::unix::fs::PermissionsExt as _;
        let dir = tempfile::tempdir().expect("a temp dir");
        let store = FileSecrets::new(dir.path());
        store.set(SecretKey::DiscogsToken, "tok").expect("a write");
        let mode = std::fs::metadata(dir.path().join(FILE))
            .expect("the file")
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}
