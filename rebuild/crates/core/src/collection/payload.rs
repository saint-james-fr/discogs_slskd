//! The parts of Discogs' JSON this app reads. Unknown fields are ignored; fields Discogs sometimes omits default.
//! See <https://www.discogs.com/developers>.
#![expect(
    clippy::disallowed_types,
    reason = "list entries are parsed one by one from untyped JSON, as the Discogs adapter may"
)]

use serde::{Deserialize, Deserializer};

/// Discogs sends `null` for some fields it usually fills; read it as the field's default.
fn null_as_default<'de, D, T>(deserializer: D) -> Result<T, D::Error>
where
    D: Deserializer<'de>,
    T: Default + Deserialize<'de>,
{
    Ok(Option::<T>::deserialize(deserializer)?.unwrap_or_default())
}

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
    /// Parsed one by one (`ListItem`), so one odd entry doesn't cost the page.
    pub(super) releases: Vec<serde_json::Value>,
}

#[derive(Debug, Deserialize)]
pub(super) struct WantsPage {
    pub(super) pagination: Pagination,
    pub(super) wants: Vec<serde_json::Value>,
}

/// A collection or wantlist entry. Both lists share `basic_information`.
#[derive(Debug, Deserialize)]
pub(super) struct ListItem {
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) date_added: String,
    pub(super) basic_information: BasicInformation,
}

#[derive(Debug, Deserialize)]
pub(super) struct BasicInformation {
    pub(super) id: i64,
    pub(super) title: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) year: i64,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) thumb: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) cover_image: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) genres: Vec<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) styles: Vec<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) artists: Vec<ArtistRef>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) labels: Vec<LabelRef>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) formats: Vec<FormatRef>,
}

#[derive(Debug, Deserialize)]
pub(super) struct ArtistRef {
    pub(super) name: String,
    /// The text Discogs writes between this artist and the next: `","`, `"&"`, `"Feat."`.
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) join: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct LabelRef {
    pub(super) name: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) catno: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct FormatRef {
    pub(super) name: String,
    /// A string (`"2"` for a double LP), absent on a single copy.
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) qty: Option<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) descriptions: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct Release {
    pub(super) id: i64,
    /// The master link Discogs gives a pressing, absent on a release no master groups.
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) master_id: Option<i64>,
    pub(super) title: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) year: i64,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) genres: Vec<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) styles: Vec<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) artists: Vec<ArtistRef>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) labels: Vec<LabelRef>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) formats: Vec<FormatRef>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) images: Vec<Image>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) tracklist: Vec<TracklistEntry>,
}

#[derive(Debug, Deserialize)]
pub(super) struct Image {
    #[serde(rename = "type")]
    pub(super) kind: String,
    pub(super) uri: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) uri150: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct TracklistEntry {
    /// `"track"`, `"heading"` (a section title) or `"index"` (a group whose parts are `sub_tracks`).
    #[serde(rename = "type_", default)]
    pub(super) kind: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) position: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) title: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) duration: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) sub_tracks: Vec<TracklistEntry>,
}

/// `GET /masters/{id}/versions`: the pressings of one record. A version entry carries no tracklist, only its id is
/// read here; the caller fetches the pressings it needs one at a time and stops at the first that names the files.
#[derive(Debug, Deserialize)]
pub(super) struct MasterVersions {
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) versions: Vec<MasterVersion>,
}

#[derive(Debug, Deserialize)]
pub(super) struct MasterVersion {
    pub(super) id: i64,
}

/// One row of `GET /database/search`. The title arrives as `"Artist - Title"`, and the year is text.
#[derive(Debug, Deserialize)]
pub(super) struct SearchResults {
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) results: Option<Vec<SearchResult>>,
}

#[derive(Debug, Deserialize)]
pub(super) struct SearchResult {
    pub(super) id: i64,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) title: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) year: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) label: Vec<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) format: Vec<String>,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) catno: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) thumb: String,
    #[serde(default, deserialize_with = "null_as_default")]
    pub(super) cover_image: String,
}
