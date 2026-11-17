use std::time::Duration;

use domain::{DiscogsId, Scope, SyncedRelease, SyncedTrack};

/// A collection release as Discogs would send it. `name` is `"Artist - Title"`.
pub fn release(discogs: i64, name: &str, positions: &[&str]) -> SyncedRelease {
    let (artist, title) = name.split_once(" - ").unwrap_or((name, name));
    SyncedRelease {
        discogs: DiscogsId(discogs),
        artist: artist.to_owned(),
        title: title.to_owned(),
        scope: Scope::Collection,
        tracks: positions
            .iter()
            .map(|position| SyncedTrack {
                position: (*position).into(),
                title: format!("Track {position}"),
                duration: Some(Duration::from_secs(210)),
            })
            .collect(),
    }
}
