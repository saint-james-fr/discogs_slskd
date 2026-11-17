//! The parts of Discogs' JSON this app reads. Unknown fields are ignored; fields Discogs sometimes omits default.
//! See <https://www.discogs.com/developers>.

use serde::Deserialize;

#[derive(Debug, Deserialize)]
pub(super) struct Identity {
    pub(super) username: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct Pagination {
    pub(super) pages: u32,
}

#[derive(Debug, Deserialize)]
pub(super) struct CollectionPage {
    pub(super) pagination: Pagination,
    pub(super) releases: Vec<ListItem>,
}

#[derive(Debug, Deserialize)]
pub(super) struct WantsPage {
    pub(super) pagination: Pagination,
    pub(super) wants: Vec<ListItem>,
}

/// A collection or wantlist entry. Both lists share `basic_information`.
#[derive(Debug, Deserialize)]
pub(super) struct ListItem {
    #[serde(default)]
    pub(super) date_added: String,
    pub(super) basic_information: BasicInformation,
}

#[derive(Debug, Deserialize)]
pub(super) struct BasicInformation {
    pub(super) id: i64,
    pub(super) title: String,
    #[serde(default)]
    pub(super) year: i64,
    #[serde(default)]
    pub(super) thumb: String,
    #[serde(default)]
    pub(super) cover_image: String,
    #[serde(default)]
    pub(super) genres: Vec<String>,
    #[serde(default)]
    pub(super) styles: Vec<String>,
    #[serde(default)]
    pub(super) artists: Vec<ArtistRef>,
    #[serde(default)]
    pub(super) labels: Vec<LabelRef>,
    #[serde(default)]
    pub(super) formats: Vec<FormatRef>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ArtistRef {
    pub(super) name: String,
    /// The text Discogs writes between this artist and the next: `","`, `"&"`, `"Feat."`.
    #[serde(default)]
    pub(super) join: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct LabelRef {
    pub(super) name: String,
    #[serde(default)]
    pub(super) catno: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct FormatRef {
    pub(super) name: String,
    /// A string (`"2"` for a double LP), absent on a single copy.
    #[serde(default)]
    pub(super) qty: Option<String>,
    #[serde(default)]
    pub(super) descriptions: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct Release {
    pub(super) id: i64,
    pub(super) title: String,
    #[serde(default)]
    pub(super) year: i64,
    #[serde(default)]
    pub(super) genres: Vec<String>,
    #[serde(default)]
    pub(super) styles: Vec<String>,
    #[serde(default)]
    pub(super) artists: Vec<ArtistRef>,
    #[serde(default)]
    pub(super) labels: Vec<LabelRef>,
    #[serde(default)]
    pub(super) formats: Vec<FormatRef>,
    #[serde(default)]
    pub(super) images: Vec<Image>,
    #[serde(default)]
    pub(super) tracklist: Vec<TracklistEntry>,
}

#[derive(Debug, Deserialize)]
pub(super) struct Image {
    #[serde(rename = "type")]
    pub(super) kind: String,
    pub(super) uri: String,
    #[serde(default)]
    pub(super) uri150: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct TracklistEntry {
    /// `"track"`, `"heading"` (a section title) or `"index"` (a group whose parts are `sub_tracks`).
    #[serde(rename = "type_", default)]
    pub(super) kind: String,
    #[serde(default)]
    pub(super) position: String,
    #[serde(default)]
    pub(super) title: String,
    #[serde(default)]
    pub(super) duration: String,
    #[serde(default)]
    pub(super) sub_tracks: Vec<TracklistEntry>,
}
