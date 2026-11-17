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
pub fn release(discogs: i64, name: &str, positions: &[&str]) -> DiscogsRelease {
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
            catalog,
            tracks: positions
                .iter()
                .map(|position| FetchedTrack {
                    position: (*position).into(),
                    title: format!("Track {position}"),
                    duration: Some(Duration::from_secs(210)),
                })
                .collect(),
        },
    }
}
