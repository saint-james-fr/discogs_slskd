//! Discogs payloads to domain inputs. Discogs data is messy; every rule here keeps a release fetchable rather than
//! failing it for good.

use std::collections::HashSet;
use std::time::Duration;

use domain::{
    Catalog, DiscogsId, DiscogsMatch, FetchedRelease, FetchedTrack, ListedRelease, Position, Scope,
    Timestamp,
};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use super::payload::{
    ArtistRef, BasicInformation, FormatRef, Image, LabelRef, ListItem, Release, SearchResult,
    TracklistEntry,
};

pub(super) fn listed(item: ListItem, scope: Scope) -> ListedRelease {
    let info: BasicInformation = item.basic_information;
    ListedRelease {
        discogs: DiscogsId(info.id),
        scope,
        added_at: timestamp(&item.date_added),
        catalog: Catalog {
            artist: artist_line(&info.artists),
            title: info.title.trim().to_owned(),
            year: year(info.year),
            genres: clean_list(info.genres),
            styles: clean_list(info.styles),
            label: label_line(&info.labels),
            catalog_number: catalog_line(&info.labels),
            format: format_line(&info.formats),
            cover_url: image_url(&info.cover_image),
            thumb_url: image_url(&info.thumb),
        },
    }
}

pub(super) fn fetched(release: Release) -> FetchedRelease {
    let cover = primary_image(&release.images);
    FetchedRelease {
        discogs: DiscogsId(release.id),
        master_id: release.master_id.map(DiscogsId),
        catalog: Catalog {
            artist: artist_line(&release.artists),
            title: release.title.trim().to_owned(),
            year: year(release.year),
            genres: clean_list(release.genres),
            styles: clean_list(release.styles),
            label: label_line(&release.labels),
            catalog_number: catalog_line(&release.labels),
            format: format_line(&release.formats),
            cover_url: cover.and_then(|image| image_url(&image.uri)),
            thumb_url: cover.and_then(|image| image_url(&image.uri150)),
        },
        tracks: tracks(&release.tracklist),
    }
}

/// `"Domu Feat. Face"` from `[{Domu, join: "Feat."}, {Face (4)}]`. Discogs numbers artists who share a name
/// (`"Face (4)"`); the number is not part of the name anyone searches for.
fn artist_line(artists: &[ArtistRef]) -> String {
    let mut line = String::new();
    let mut join = "";
    for (index, artist) in artists.iter().enumerate() {
        let name = without_disambiguation(artist.name.trim());
        if index > 0 {
            match join {
                "" => line.push(' '),
                "," | ";" => {
                    line.push_str(join);
                    line.push(' ');
                }
                other => {
                    line.push(' ');
                    line.push_str(other);
                    line.push(' ');
                }
            }
        }
        line.push_str(name);
        join = artist.join.trim();
    }
    line
}

fn without_disambiguation(name: &str) -> &str {
    let Some(open) = name.rfind(" (") else {
        return name;
    };
    let suffix = &name[open + 2..];
    match suffix.strip_suffix(')') {
        Some(number) if !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()) => {
            &name[..open]
        }
        Some(_) | None => name,
    }
}

/// Discogs writes 0 for an unknown year.
fn year(value: i64) -> Option<u16> {
    u16::try_from(value)
        .ok()
        .filter(|year| (1..=9999).contains(year))
}

fn clean_list(values: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    values
        .into_iter()
        .map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty() && seen.insert(value.clone()))
        .collect()
}

fn joined(values: impl IntoIterator<Item = String>) -> Option<String> {
    let kept = clean_list(values.into_iter().collect());
    (!kept.is_empty()).then(|| kept.join(", "))
}

/// The labels, with Discogs' numeric disambiguators removed the way `artist_line` removes them from artists.
///
/// Discogs writes `"Archive (2)"` for the second label of that name; the number is not part of the label and reads as
/// noise in a file tag. `clean_list` then drops the duplicate that removal can create — Discogs lists the same label
/// once per catalogue number, so a release with two catnos on one label arrives as two `LabelRef`s.
fn label_line(labels: &[LabelRef]) -> Option<String> {
    joined(
        labels
            .iter()
            .map(|label| without_disambiguation(label.name.trim()).to_owned()),
    )
}

/// Discogs writes `"none"` for a release without a catalog number.
fn catalog_line(labels: &[LabelRef]) -> Option<String> {
    joined(
        labels
            .iter()
            .map(|label| label.catno.trim().to_owned())
            .filter(|catno| !catno.eq_ignore_ascii_case("none")),
    )
}

/// `"Vinyl"` + `["LP", "Album"]` reads `"Vinyl, LP, Album"`; a double LP keeps its count, `"2xVinyl, LP"`.
fn format_line(formats: &[FormatRef]) -> Option<String> {
    let parts = formats.iter().filter_map(|format| {
        let mut fields: Vec<String> = std::iter::once(&format.name)
            .chain(&format.descriptions)
            .map(|field| field.trim().to_owned())
            .filter(|field| !field.is_empty())
            .collect();
        let copies = format
            .qty
            .as_deref()
            .and_then(|qty| qty.trim().parse::<u32>().ok())
            .unwrap_or(1);
        let first = fields.first_mut()?;
        if copies > 1 {
            *first = format!("{copies}x{first}");
        }
        Some(fields.join(", "))
    });
    let line = parts.collect::<Vec<_>>().join("; ");
    (!line.is_empty()).then_some(line)
}

fn primary_image(images: &[Image]) -> Option<&Image> {
    images
        .iter()
        .find(|image| image.kind == "primary")
        .or_else(|| images.first())
}

/// Discogs sends an empty string, or a spacer image, when there is no picture.
fn image_url(url: &str) -> Option<String> {
    let url = url.trim();
    (!url.is_empty() && !url.ends_with("spacer.gif")).then(|| url.to_owned())
}

fn timestamp(text: &str) -> Option<Timestamp> {
    let parsed = OffsetDateTime::parse(text.trim(), &Rfc3339).ok()?;
    i64::try_from(parsed.unix_timestamp_nanos() / 1_000_000)
        .ok()
        .map(Timestamp)
}

/// Tracks in sleeve order. Headings are section titles and index entries group their sub-tracks, so neither is a
/// track. A track without a position is numbered by its place (`#3`), and a repeated position gets a suffix
/// (`A1#2`): Discogs allows both, and a position is a track's identity here.
///
/// The exception is a tracklist whose positions are all plain numbers and still repeat: a digital release that
/// Discogs lists as "1" on every row. A suffix there (`1`, `1#2`, `1#3`) would end up as the track number in the
/// tags, so the rows are numbered by their place in the sleeve instead (`1`, `2`, `3`), which is what the positions
/// were meant to say. Vinyl sides (`A`, `A`, `A`) keep the suffix: their order is not a number.
fn tracks(tracklist: &[TracklistEntry]) -> Vec<FetchedTrack> {
    let mut flat = Vec::new();
    for entry in tracklist {
        match entry.kind.as_str() {
            "index" => {
                for (part, sub) in entry.sub_tracks.iter().enumerate() {
                    let position = match (sub.position.trim(), entry.position.trim()) {
                        ("", "") => String::new(),
                        ("", group) => format!("{group}.{}", part + 1),
                        (own, _) => own.to_owned(),
                    };
                    flat.push((position, sub));
                }
            }
            "heading" => {}
            _ => flat.push((entry.position.trim().to_owned(), entry)),
        }
    }

    flat.retain(|(position, entry)| !position.is_empty() || !entry.title.trim().is_empty());
    let renumber = repeats_plain_numbers(&flat);

    let mut seen = HashSet::new();
    flat.into_iter()
        .enumerate()
        .map(|(index, (position, entry))| {
            let base = if renumber {
                (index + 1).to_string()
            } else if position.is_empty() {
                format!("#{}", index + 1)
            } else {
                position
            };
            let mut unique = base.clone();
            let mut copy = 1;
            while !seen.insert(unique.clone()) {
                copy += 1;
                unique = format!("{base}#{copy}");
            }
            FetchedTrack {
                position: Position(unique),
                title: entry.title.trim().to_owned(),
                duration: duration(&entry.duration),
            }
        })
        .collect()
}

/// Whether the positions that are there are all plain numbers and at least one repeats. Blank positions do not
/// count against it: they are numbered by their place anyway.
fn repeats_plain_numbers(flat: &[(String, &TracklistEntry)]) -> bool {
    let mut seen = HashSet::new();
    let mut repeated = false;
    for (position, _) in flat.iter().filter(|(position, _)| !position.is_empty()) {
        if !position.bytes().all(|byte| byte.is_ascii_digit()) {
            return false;
        }
        repeated |= !seen.insert(position.as_str());
    }
    repeated
}

/// `"4:38"` or `"1:02:03"`. Discogs leaves it empty when unknown.
fn duration(text: &str) -> Option<Duration> {
    let mut seconds: u64 = 0;
    let mut parts = 0;
    for part in text.trim().split(':') {
        let value: u64 = part.trim().parse().ok()?;
        if parts > 0 && value >= 60 {
            return None;
        }
        seconds = seconds.checked_mul(60)?.checked_add(value)?;
        parts += 1;
    }
    (2..=3)
        .contains(&parts)
        .then(|| Duration::from_secs(seconds))
}

/// A search row as the manual search page shows it. Discogs sends `"Artist - Title"`, so a spaced dash splits it;
/// a title with no dash is kept whole and the artist stays empty rather than being invented.
pub(super) fn search_match(row: SearchResult) -> DiscogsMatch {
    let (artist, title) = row
        .title
        .split_once(" - ")
        .map_or(("", row.title.as_str()), |(artist, title)| {
            (artist.trim(), title.trim())
        });
    DiscogsMatch {
        discogs: DiscogsId(row.id),
        artist: artist.to_owned(),
        title: title.to_owned(),
        year: row.year.trim().parse().ok(),
        label: joined(row.label),
        format: joined(row.format),
        catalog_number: Some(row.catno).filter(|number| !number.trim().is_empty()),
        thumb_url: Some(row.thumb).filter(|url| !url.is_empty()),
        cover_url: Some(row.cover_image).filter(|url| !url.is_empty()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(name: &str) -> FetchedRelease {
        let path = format!(
            "{}/tests/fixtures/discogs/{name}.json",
            env!("CARGO_MANIFEST_DIR")
        );
        let text = std::fs::read_to_string(path).unwrap();
        fetched(serde_json::from_str::<Release>(&text).unwrap())
    }

    fn positions(release: &FetchedRelease) -> Vec<&str> {
        release
            .tracks
            .iter()
            .map(|track| track.position.0.as_str())
            .collect()
    }

    #[test]
    fn a_recorded_vinyl_release_keeps_its_side_positions_and_metadata() {
        let release = release("release_1873013");
        assert_eq!(release.discogs, DiscogsId(1_873_013));
        assert_eq!(release.catalog.artist, "Pink Floyd");
        assert_eq!(release.catalog.title, "The Dark Side Of The Moon");
        assert_eq!(release.catalog.year, Some(1973));
        assert_eq!(release.catalog.label.as_deref(), Some("Harvest"));
        assert_eq!(
            release.catalog.format.as_deref(),
            Some("Vinyl, LP, Album, Stereo")
        );
        assert!(release.catalog.cover_url.is_some());
        assert_eq!(positions(&release)[..3], ["A1", "A2", "A3"]);
        assert!(release.tracks.iter().all(|track| track.duration.is_none()));
    }

    #[test]
    fn a_disambiguated_artist_loses_the_number_and_durations_parse() {
        let release = release("release_1135862");
        assert_eq!(release.catalog.artist, "Pia");
        assert_eq!(
            release.tracks[0].duration,
            Some(Duration::from_secs(4 * 60 + 38))
        );
    }

    #[test]
    fn a_release_without_tracks_or_images_parses_empty() {
        let release = release("release_744914");
        assert!(release.tracks.is_empty());
        assert_eq!(release.catalog.cover_url, None);
        assert_eq!(release.catalog.catalog_number, None);
        assert_eq!(release.catalog.format, None);
    }

    #[test]
    fn headings_are_dropped_index_parts_become_tracks_and_blank_positions_are_numbered() {
        let release = release("release_edited_headings_index_blank");
        let positions = positions(&release);
        assert!(!release.tracks.iter().any(|track| track.title == "Side One"));
        assert!(
            !release
                .tracks
                .iter()
                .any(|track| track.title == "Hidden Medley")
        );
        assert_eq!(positions[positions.len() - 3..], ["16a", "16.2", "#18"]);
        assert_eq!(
            release.tracks.last().map(|track| track.title.as_str()),
            Some("Outro")
        );
        let unique: HashSet<_> = positions.iter().collect();
        assert_eq!(unique.len(), positions.len());
    }

    #[test]
    fn repeated_positions_get_a_suffix() {
        let entry = |position: &str, title: &str| TracklistEntry {
            kind: "track".into(),
            position: position.into(),
            title: title.into(),
            duration: String::new(),
            sub_tracks: Vec::new(),
        };
        let parsed = tracks(&[entry("A", "One"), entry("A", "Two"), entry("A", "Three")]);
        let positions: Vec<_> = parsed
            .iter()
            .map(|track| track.position.0.as_str())
            .collect();
        assert_eq!(positions, ["A", "A#2", "A#3"]);
    }

    #[test]
    fn a_digital_release_listed_as_track_one_throughout_is_numbered_by_its_place() {
        let entry = |position: &str, title: &str| TracklistEntry {
            kind: "track".into(),
            position: position.into(),
            title: title.into(),
            duration: "3:10".into(),
            sub_tracks: Vec::new(),
        };
        let parsed = tracks(&[
            entry("1", "Lumière"),
            entry("1", "Maelle"),
            entry("1", "Sciel"),
            entry("", "Verso"),
        ]);
        let positions: Vec<_> = parsed
            .iter()
            .map(|track| track.position.0.as_str())
            .collect();
        assert_eq!(positions, ["1", "2", "3", "4"]);
        let titles: Vec<_> = parsed.iter().map(|track| track.title.as_str()).collect();
        assert_eq!(
            titles,
            ["Lumière", "Maelle", "Sciel", "Verso"],
            "sleeve order"
        );
    }

    #[test]
    fn numbers_that_do_not_repeat_keep_the_positions_discogs_gave() {
        let entry = |position: &str, title: &str| TracklistEntry {
            kind: "track".into(),
            position: position.into(),
            title: title.into(),
            duration: String::new(),
            sub_tracks: Vec::new(),
        };
        // A gap is Discogs' own numbering (a track left off the listing), not a defect to repair.
        let parsed = tracks(&[entry("1", "One"), entry("3", "Three"), entry("4", "Four")]);
        let positions: Vec<_> = parsed
            .iter()
            .map(|track| track.position.0.as_str())
            .collect();
        assert_eq!(positions, ["1", "3", "4"]);
        // A side letter that repeats is not a number: it keeps its suffix, as `repeated_positions_get_a_suffix` pins.
        let mixed = tracks(&[entry("1", "One"), entry("1", "Again"), entry("A", "Side")]);
        let positions: Vec<_> = mixed
            .iter()
            .map(|track| track.position.0.as_str())
            .collect();
        assert_eq!(positions, ["1", "1#2", "A"]);
    }

    #[test]
    fn a_label_loses_its_discogs_disambiguator() {
        let label = |name: &str| LabelRef {
            name: name.into(),
            catno: "X".into(),
        };

        assert_eq!(
            label_line(&[label("Archive (2)")]).as_deref(),
            Some("Archive")
        );
        assert_eq!(
            label_line(&[label("Black Market Records (4)"), label("Big Life")]).as_deref(),
            Some("Black Market Records, Big Life")
        );
    }

    #[test]
    fn one_label_listed_once_per_catalogue_number_is_written_once() {
        // Discogs sends the same label twice when a release has two catalogue numbers on it.
        let label = |catno: &str| LabelRef {
            name: "The Rocket Record Company".into(),
            catno: catno.into(),
        };

        assert_eq!(
            label_line(&[label("5C 062-99 506"), label("5C 062-99506")]).as_deref(),
            Some("The Rocket Record Company")
        );
    }

    #[test]
    fn a_parenthetical_that_is_part_of_the_name_is_kept() {
        let label = |name: &str| LabelRef {
            name: name.into(),
            catno: "X".into(),
        };

        assert_eq!(
            label_line(&[label("Jazzanova Compost Records (JCR)")]).as_deref(),
            Some("Jazzanova Compost Records (JCR)"),
            "only a numeric disambiguator is removed"
        );
    }

    #[test]
    fn artist_joins_read_like_the_sleeve() {
        let artist = |name: &str, join: &str| ArtistRef {
            name: name.into(),
            join: join.into(),
        };
        let cases = [
            (
                vec![artist("Domu", "Feat."), artist("Face (4)", "")],
                "Domu Feat. Face",
            ),
            (
                vec![artist("A", ","), artist("B", "&"), artist("C", "")],
                "A, B & C",
            ),
            (vec![artist("Sun (Ra)", "")], "Sun (Ra)"),
            (vec![artist("X", ""), artist("Y", "")], "X Y"),
        ];
        for (artists, expected) in cases {
            assert_eq!(artist_line(&artists), expected);
        }
    }

    #[test]
    fn durations_and_years_refuse_nonsense() {
        assert_eq!(duration("1:02:03"), Some(Duration::from_secs(3723)));
        assert_eq!(duration(""), None);
        assert_eq!(duration("4:75"), None);
        assert_eq!(duration("12"), None);
        assert_eq!(year(0), None);
        assert_eq!(year(1999), Some(1999));
    }

    #[test]
    fn list_dates_carry_their_offset() {
        assert_eq!(
            timestamp("2020-01-19T14:19:11-08:00"),
            Some(Timestamp(1_579_472_351_000))
        );
        assert_eq!(timestamp(""), None);
    }
}
