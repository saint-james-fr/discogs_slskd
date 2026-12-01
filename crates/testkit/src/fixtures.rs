use std::time::Duration;

use domain::{Catalog, DiscogsId, FetchedRelease, FetchedTrack, ListedRelease, Scope, Timestamp};

/// One Discogs release as both endpoints describe it: the collection page entry and the release itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiscogsRelease {
    pub listed: ListedRelease,
    pub fetched: FetchedRelease,
}

impl DiscogsRelease {
    #[must_use]
    pub fn wanted(mut self) -> Self {
        self.listed.scope = Scope::Wantlist;
        self
    }
}

/// A collection release as Discogs would send it. `name` is `"Artist - Title"`.
pub fn release_tracks(discogs: i64, name: &str, tracks: &[(&str, &str)]) -> DiscogsRelease {
    let dated: Vec<(&str, &str, Option<u64>)> = tracks
        .iter()
        .map(|(position, title)| (*position, *title, Some(210)))
        .collect();
    release_tracks_with_durations(discogs, name, &dated)
}

/// The same, with each track's own length: a corpus catalog carries the durations the store has, so a linked
/// pick is matched against the real recording length rather than a test default.
pub fn release_tracks_with_durations(
    discogs: i64,
    name: &str,
    tracks: &[(&str, &str, Option<u64>)],
) -> DiscogsRelease {
    let (artist, title) = name.split_once(" - ").unwrap_or((name, name));
    let catalog = Catalog {
        artist: artist.to_owned(),
        title: title.to_owned(),
        genres: vec!["Electronic".to_owned()],
        ..Catalog::default()
    };
    DiscogsRelease {
        listed: ListedRelease {
            discogs: DiscogsId(discogs),
            scope: Scope::Collection,
            catalog: catalog.clone(),
            added_at: Some(Timestamp(1_700_000_000_000)),
        },
        fetched: FetchedRelease {
            discogs: DiscogsId(discogs),
            master_id: None,
            catalog,
            tracks: tracks
                .iter()
                .map(|(position, track_title, seconds)| FetchedTrack {
                    position: (*position).into(),
                    title: (*track_title).to_owned(),
                    duration: seconds.map(Duration::from_secs),
                })
                .collect(),
        },
    }
}

pub fn release(discogs: i64, name: &str, positions: &[&str]) -> DiscogsRelease {
    let titles: Vec<String> = positions
        .iter()
        .map(|position| format!("Track {position}"))
        .collect();
    let tracks: Vec<(&str, &str)> = positions
        .iter()
        .zip(titles.iter())
        .map(|(position, title)| (*position, title.as_str()))
        .collect();
    release_tracks(discogs, name, &tracks)
}
