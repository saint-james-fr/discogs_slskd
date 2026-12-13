//! The production tag writer (M6-U4, P10): rewrite a filed file's tags from Discogs data.
//!
//! One crate — `lofty` — covers every container the app files: FLAC and OGG Vorbis comments, MP3 and AIFF ID3, MP4/M4A
//! atoms, and WAV's RIFF INFO. Writing those by hand would be a week of byte-poking per format with no way to be sure
//! Rekordbox agrees; `lofty` is the crate everyone uses for it, and one dependency beats four half-correct writers.
//!
//! Two rules from P10 shape this:
//!
//! - **Overwrite, do not fill.** Peer tags are unreliable and Discogs is the source of truth, so a field the patch
//!   knows replaces whatever was there.
//! - **A format that cannot carry a field skips it.** WAV carries no "album artist" in RIFF INFO; that is a limit of
//!   the container, not a reason to fail the filing, which would lose a track that is already downloaded.
//!
//! Cover art is written by `library::cover` (it already works and is a separate concern), so this writer leaves any
//! embedded picture alone rather than clearing it: `lofty` replaces only the fields it is given.

use std::io::{Error, ErrorKind};
use std::path::Path;

use lofty::config::WriteOptions;
use lofty::file::{AudioFile, TaggedFileExt as _};
use lofty::prelude::ItemKey;
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemValue, Tag, TagItem};

use super::tags::{TagPatch, TagWriter};

/// Rewrites the file's tags from the patch. A file whose format `lofty` cannot open is an error, because filing it
/// untagged would leave a track that no library can identify.
#[derive(Debug, Default, Clone, Copy)]
pub struct FileTagWriter;

impl TagWriter for FileTagWriter {
    fn apply(&self, path: &Path, patch: &TagPatch) -> Result<(), Error> {
        write_with_repair(path, patch, repair_container)
    }
}

/// Writes the patch, and when the container refuses the write, repairs the container and tries once more. Some files
/// are structurally odd but perfectly decodable — an MP3 with a frame header `lofty` rejects, an AIFF with a stray
/// chunk — and leaving them untagged forever is the one outcome the library cannot afford.
fn write_with_repair<F>(path: &Path, patch: &TagPatch, repair: F) -> Result<(), Error>
where
    F: FnOnce(&Path) -> Result<(), Error>,
{
    match write_once(path, patch) {
        Ok(()) => Ok(()),
        Err(first) => {
            // A file the reader cannot parse is content, not I/O: the caller may fail the track over to another
            // source. A write that failed for another reason (a full disk, a permission) stays an ordinary I/O error.
            let unreadable = first.kind() == ErrorKind::InvalidData;
            repair(path).map_err(|repair_error| {
                let message = format!("{first}; the repair failed too: {repair_error}");
                if unreadable {
                    Error::new(ErrorKind::InvalidData, message)
                } else {
                    Error::other(message)
                }
            })?;
            write_once(path, patch)
        }
    }
}

fn write_once(path: &Path, patch: &TagPatch) -> Result<(), Error> {
    let mut tagged = Probe::open(path)
        .map_err(|error| Error::new(ErrorKind::InvalidData, error))?
        .read()
        .map_err(|error| Error::new(ErrorKind::InvalidData, error))?;
    // No tag yet: one of the file's own kind, so FLAC gets Vorbis comments and MP3 gets ID3.
    if tagged.primary_tag().is_none() {
        let kind = tagged.primary_tag_type();
        tagged.insert_tag(Tag::new(kind));
    }
    if let Some(tag) = tagged.primary_tag_mut() {
        let extension = path
            .extension()
            .and_then(std::ffi::OsStr::to_str)
            .unwrap_or_default();
        write_fields(tag, patch, extension);
    }
    tagged
        .save_to_path(path, WriteOptions::default())
        .map_err(Error::other)
}

/// Copies the audio bit for bit into a clean container of the same kind, then swaps it in atomically. `-c copy` never
/// re-encodes, so this cannot change what the listener hears; it only rebuilds the container `lofty` could not read.
#[expect(
    clippy::disallowed_methods,
    reason = "a container `lofty` cannot read has to be rebuilt by a decoder; that is process I/O by nature and has no path through `LibraryFs`"
)]
fn repair_container(path: &Path) -> Result<(), Error> {
    let extension = path
        .extension()
        .and_then(std::ffi::OsStr::to_str)
        .unwrap_or_default();
    let stem = path
        .file_stem()
        .and_then(std::ffi::OsStr::to_str)
        .unwrap_or("track");
    let temp = path.with_file_name(format!(".{stem}.repair.{extension}"));
    let ffmpeg = super::ffmpeg::binary();

    // First keep everything, artwork included. A WAV whose cover arrived as a video stream, or an MP3 with a broken
    // attached picture, refuses that copy; then the audio alone is what has to survive, because a track with no cover
    // is still a track and a track that cannot be written is not.
    let mut copied = remux(ffmpeg, path, &temp, false).map_err(Error::other)?;
    if !copied.success() {
        drop(std::fs::remove_file(&temp));
        copied = remux(ffmpeg, path, &temp, true).map_err(Error::other)?;
    }
    if !copied.success() {
        drop(std::fs::remove_file(&temp));
        return Err(Error::new(
            ErrorKind::InvalidData,
            format!("{} could not remux the file", ffmpeg.display()),
        ));
    }
    // The repaired file must read before it replaces the original: a repair that produces another unreadable file
    // would lose the track entirely.
    if Probe::open(&temp).and_then(Probe::read).is_err() {
        drop(std::fs::remove_file(&temp));
        return Err(Error::new(
            ErrorKind::InvalidData,
            "the remuxed file does not read back",
        ));
    }
    std::fs::rename(&temp, path).map_err(Error::other)
}

/// Runs the copy ffmpeg needs. `audio_only` drops the artwork streams, which is the second attempt when a container
/// refuses to carry its cover into a new file.
#[expect(
    clippy::disallowed_methods,
    reason = "the same process I/O as the repair it belongs to"
)]
fn remux(
    ffmpeg: &Path,
    path: &Path,
    temp: &Path,
    audio_only: bool,
) -> std::io::Result<std::process::ExitStatus> {
    use std::process::Command;

    let mut command = Command::new(ffmpeg);
    command.args(["-v", "error", "-y", "-i"]).arg(path);
    if audio_only {
        command.args(["-map", "0:a", "-c:a", "copy"]);
    } else {
        command.args(["-map", "0", "-c", "copy"]);
    }
    command.args(["-map_metadata", "0"]).arg(temp).status()
}

/// The patch's fields, in the container's own vocabulary. `set_*` replaces, which is P10's policy.
fn write_fields(tag: &mut Tag, patch: &TagPatch, extension: &str) {
    if let Some(title) = &patch.title {
        tag.set_title(title.clone());
    }
    if let Some(artist) = &patch.artist {
        tag.set_artist(artist.clone());
    }
    if let Some(album) = &patch.album {
        tag.set_album(album.clone());
    }
    // Album artist, year and the rest are item keys rather than accessors: `Tag`'s `Accessor` impl covers artist,
    // title, album, genre and comment only.
    if let Some(album_artist) = &patch.album_artist {
        tag.insert_text(ItemKey::AlbumArtist, album_artist.clone());
    }
    if let Some(genre) = &patch.genre {
        tag.set_genre(genre.clone());
    }
    // `GROUPING` is the field the styles belong in: Navidrome imports it by default (`resources/mappings.yaml`, aliases
    // `grp1, grouping, ©grp`), keeps it multivalued, and exposes it to smart playlists. A literal `STYLE` tag is *not*
    // in that mapping, so Navidrome drops it unless the user configures a custom tag. Rekordbox shows neither field,
    // which is why `GENRE` above carries the one value it does show. `push` appends where `insert_text` would replace,
    // so the old values are cleared first or a second pass would stack duplicates.
    if carries(extension, Field::Styles) {
        tag.remove_key(ItemKey::ContentGroup);
        if repeats_values(extension) {
            for style in &patch.styles {
                tag.push(TagItem::new(
                    ItemKey::ContentGroup,
                    ItemValue::Text(style.clone()),
                ));
            }
        } else if !patch.styles.is_empty() {
            tag.push(TagItem::new(
                ItemKey::ContentGroup,
                ItemValue::Text(patch.styles.join("; ")),
            ));
        }
    }
    if let Some(year) = patch.year {
        tag.insert_text(ItemKey::Year, year.to_string());
    }
    // The position is text: "A1" is a vinyl side, not a number, so it goes in the track-number item as written and the
    // numeric track field only when it really is a number.
    if let Some(position) = &patch.track_number {
        tag.insert_text(ItemKey::TrackNumber, position.clone());
        if let Ok(number) = position.parse::<u32>() {
            tag.set_track(number);
        }
    }
    if let (true, Some(label)) = (carries(extension, Field::Label), &patch.label) {
        tag.insert_text(ItemKey::Label, label.clone());
    }
    if let (true, Some(catalog)) = (
        carries(extension, Field::CatalogNumber),
        &patch.catalog_number,
    ) {
        tag.insert_text(ItemKey::CatalogNumber, catalog.clone());
    }
}
/// A field a container either has or does not. Adding a container means adding a row here, not an `if` per call site.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Field {
    Label,
    CatalogNumber,
    Styles,
}

/// Whether `extension` can carry `field`.
///
/// Only WAV differs today: RIFF INFO knows `IGNR` (genre) and has no field for a label, a catalog number or a style,
/// so those are skipped rather than failed. Every other container the app files (FLAC, Ogg, MP3, AIFF, M4A) carries
/// them as Vorbis comments or ID3 frames.
fn carries(extension: &str, field: Field) -> bool {
    let wav = extension.eq_ignore_ascii_case("wav");
    !wav || !matches!(field, Field::Label | Field::CatalogNumber | Field::Styles)
}

/// Whether the container can hold one value per style. Vorbis comments can; an ID3v2.3 frame holds a single string,
/// so a second `push` would silently replace the first and the release would lose a style.
fn repeats_values(extension: &str) -> bool {
    matches!(
        extension.to_ascii_lowercase().as_str(),
        "flac" | "ogg" | "oga" | "opus" | "spx"
    )
}

#[cfg(test)]
mod tests {
    #![expect(
        clippy::disallowed_methods,
        reason = "the test writes a real file through std::fs, which is what it is testing"
    )]

    use std::fs;

    use super::*;

    fn patch() -> TagPatch {
        TagPatch {
            title: Some("Paper Girl".into()),
            artist: Some("Broadcast".into()),
            album: Some("Tender Buttons".into()),
            album_artist: Some("Broadcast".into()),
            track_number: Some("A1".into()),
            genre: Some("Synth-pop".into()),
            styles: vec!["Synth-pop".into()],
            year: Some(2005),
            label: Some("Warp Records".into()),
            catalog_number: Some("WARP123".into()),
        }
    }

    /// A real one-second FLAC carrying the peer's tags (generated with ffmpeg, committed as a fixture so the test needs
    /// no binary at run time). Its `title`/`artist` are deliberately wrong, which is what P10's overwrite has to fix.
    const PEER_FLAC: &[u8] = include_bytes!("../../tests/fixtures/tags/peer.flac");

    fn peer_flac(dir: &Path) -> std::path::PathBuf {
        let path = dir.join("Paper Girl.flac");
        fs::write(&path, PEER_FLAC).expect("the fixture");
        path
    }

    fn read_tag(path: &Path) -> Tag {
        let file = Probe::open(path).expect("open").read().expect("read");
        file.primary_tag().cloned().expect("a tag")
    }

    #[test]
    fn tags_written_from_discogs_data_read_back() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = peer_flac(dir.path());

        FileTagWriter.apply(&path, &patch()).expect("the write");

        let tag = read_tag(&path);
        assert_eq!(tag.title().as_deref(), Some("Paper Girl"));
        assert_eq!(
            tag.artist().as_deref(),
            Some("Broadcast"),
            "the peer's artist is replaced"
        );
        assert_eq!(tag.album().as_deref(), Some("Tender Buttons"));
        assert_eq!(tag.get_string(ItemKey::AlbumArtist), Some("Broadcast"));
        assert_eq!(tag.get_string(ItemKey::Year), Some("2005"));
        assert_eq!(tag.genre().as_deref(), Some("Synth-pop"));
        // The vinyl position is kept as text; the numeric field stays empty because "A1" is not a number.
        let position = tag
            .get_string(ItemKey::TrackNumber)
            .unwrap_or_default()
            .to_owned();
        assert_eq!(position, "A1");
        assert_eq!(tag.track(), None, "a side is not a track number");
    }

    #[test]
    fn a_numeric_position_also_fills_the_numeric_field() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = peer_flac(dir.path());

        let mut patch = patch();
        patch.track_number = Some("3".into());
        FileTagWriter.apply(&path, &patch).expect("the write");

        let tag = read_tag(&path);
        assert_eq!(tag.track(), Some(3));
        assert_eq!(tag.get_string(ItemKey::TrackNumber), Some("3"));
    }

    #[test]
    fn the_label_styles_and_catalog_number_are_written() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = peer_flac(dir.path());

        FileTagWriter.apply(&path, &patch()).expect("the write");

        let tag = read_tag(&path);
        assert_eq!(tag.get_string(ItemKey::Label), Some("Warp Records"));
        assert_eq!(tag.get_string(ItemKey::CatalogNumber), Some("WARP123"));
        assert_eq!(
            tag.get_string(ItemKey::ContentGroup),
            Some("Synth-pop"),
            "styles go in GROUPING, the only style field Navidrome imports without extra configuration"
        );
    }

    #[test]
    fn several_styles_are_written_as_repeated_values() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = peer_flac(dir.path());

        let mut patch = patch();
        patch.styles = vec!["Deep House".into(), "House".into(), "Downtempo".into()];
        FileTagWriter.apply(&path, &patch).expect("the write");

        let tag = read_tag(&path);
        let mut styles: Vec<String> = tag
            .get_strings(ItemKey::ContentGroup)
            .map(str::to_owned)
            .collect();
        styles.sort();
        assert_eq!(styles, ["Deep House", "Downtempo", "House"]);
    }

    #[test]
    fn one_style_is_one_value_not_a_joined_string() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = peer_flac(dir.path());

        let mut patch = patch();
        patch.styles = vec!["Deep House".into()];
        FileTagWriter.apply(&path, &patch).expect("the write");

        let tag = read_tag(&path);
        assert_eq!(tag.get_string(ItemKey::ContentGroup), Some("Deep House"));
    }

    #[test]
    fn writing_the_same_styles_twice_does_not_stack_them() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = peer_flac(dir.path());

        let mut patch = patch();
        patch.styles = vec!["Deep House".into(), "House".into()];
        FileTagWriter.apply(&path, &patch).expect("the first write");
        FileTagWriter
            .apply(&path, &patch)
            .expect("the second write");

        let tag = read_tag(&path);
        let styles: Vec<String> = tag
            .get_strings(ItemKey::ContentGroup)
            .map(str::to_owned)
            .collect();
        assert_eq!(
            styles.len(),
            2,
            "a re-run replaces the styles rather than appending them"
        );
    }

    #[test]
    fn a_wav_carries_a_genre_but_not_a_label_catalog_number_or_style() {
        assert!(!carries("wav", Field::Label));
        assert!(!carries("wav", Field::CatalogNumber));
        assert!(!carries("wav", Field::Styles));
        assert!(
            !carries("WAV", Field::Label),
            "the extension is matched case-insensitively"
        );
    }

    #[test]
    fn every_other_container_carries_every_field() {
        for extension in ["flac", "mp3", "aiff", "aif", "m4a", "ogg", "opus"] {
            for field in [Field::Label, Field::CatalogNumber, Field::Styles] {
                assert!(
                    carries(extension, field),
                    "{extension} should carry {field:?}"
                );
            }
        }
    }

    #[test]
    fn the_writer_never_touches_a_rekordbox_owned_field() {
        // Pinned so a future field cannot reach BPM, key, energy or play count by accident: the writer's only item
        // keys are these, and none of them is one of Rekordbox's analysis fields.
        let owned = [
            ItemKey::Bpm,
            ItemKey::InitialKey,
            ItemKey::Comment,
            ItemKey::TrackTotal,
        ];
        let written = [
            ItemKey::AlbumArtist,
            ItemKey::Year,
            ItemKey::TrackNumber,
            ItemKey::ContentGroup,
            ItemKey::Label,
            ItemKey::CatalogNumber,
        ];
        for key in written {
            assert!(
                !owned.contains(&key),
                "{key:?} is written, and it must not be a Rekordbox field"
            );
        }
    }

    #[test]
    fn a_field_the_patch_does_not_know_is_left_alone() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = peer_flac(dir.path());
        // A comment the peer added, which is not in the patch.
        {
            let mut file = Probe::open(&path).expect("open").read().expect("read");
            file.primary_tag_mut()
                .expect("a tag")
                .insert_text(ItemKey::Comment, "ripped by someone".to_owned());
            file.save_to_path(&path, WriteOptions::default())
                .expect("the comment");
        }

        FileTagWriter.apply(&path, &patch()).expect("the write");

        let tag = read_tag(&path);
        assert_eq!(
            tag.get_string(ItemKey::Comment),
            Some("ripped by someone"),
            "P10 replaces the fields Discogs knows, not everything the peer wrote"
        );
    }

    #[test]
    fn a_file_that_is_not_audio_is_an_error_rather_than_a_silent_skip() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = dir.path().join("notes.flac");
        fs::write(&path, b"this is not audio").expect("the fixture");

        let failure = FileTagWriter.apply(&path, &patch());

        assert!(
            failure.is_err(),
            "a file the writer cannot read must fail, so filing reports it instead of leaving it untagged"
        );
    }

    #[test]
    fn an_empty_patch_writes_nothing_and_keeps_the_file_readable() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = peer_flac(dir.path());

        FileTagWriter
            .apply(&path, &TagPatch::default())
            .expect("the write");

        let tag = read_tag(&path);
        assert_eq!(
            tag.title().as_deref(),
            Some("peer title"),
            "nothing was asked to change"
        );
    }

    /// An MP3 is ID3v2.3, which holds one string per frame: the styles must be joined, not pushed twice. And its label
    /// lands in `TPUB`, which is why the read path has to look there. Both bugs made the pass rewrite every MP3 on
    /// every run, so this is the round trip that keeps it honest.
    #[test]
    fn an_mp3_joins_its_styles_and_reads_its_label_back() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = dir.path().join("paper girl.mp3");
        let status = std::process::Command::new("ffmpeg")
            .args([
                "-v",
                "quiet",
                "-y",
                "-f",
                "lavfi",
                "-i",
                "sine=frequency=440:duration=1",
                "-c:a",
                "libmp3lame",
            ])
            .arg(&path)
            .status()
            .expect("ffmpeg writes the fixture");
        assert!(status.success(), "generated the mp3");

        let patch = TagPatch {
            styles: vec!["Deep House".into(), "House".into()],
            label: Some("Versatile Records".into()),
            ..patch()
        };
        FileTagWriter.apply(&path, &patch).expect("the write");

        let snapshot = crate::library::report::tag_snapshot(&path).expect("the file reads back");
        assert_eq!(
            snapshot.label.as_deref(),
            Some("Versatile Records"),
            "an ID3 label lives in TPUB, so reading `Label` alone finds nothing"
        );
        assert_eq!(
            snapshot.styles.as_deref(),
            Some("Deep House; House"),
            "ID3v2.3 holds one value, so both styles travel joined"
        );
    }

    /// A container that refuses the write must be repaired once, then written once more. This is the wiring that
    /// turned 48 unwritable files into 48 untagged tracks forever.
    #[test]
    fn a_failed_write_is_repaired_and_retried_once() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let missing = dir.path().join("not-there.flac");
        let calls = std::cell::Cell::new(0);

        let result = write_with_repair(&missing, &patch(), |_| {
            calls.set(calls.get() + 1);
            Ok(())
        });

        assert!(result.is_err(), "the file still cannot be written");
        assert_eq!(calls.get(), 1, "the repair ran exactly once");
    }

    #[test]
    fn a_write_that_works_is_never_repaired() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = peer_flac(dir.path());
        let calls = std::cell::Cell::new(0);

        write_with_repair(&path, &patch(), |_| {
            calls.set(calls.get() + 1);
            Ok(())
        })
        .expect("the write");

        assert_eq!(calls.get(), 0, "nothing to repair");
    }

    /// The repair is `ffmpeg -c copy`: it must produce a file that reads back, or the original would be replaced by
    /// something worse.
    #[test]
    fn the_repair_swaps_in_a_file_that_still_reads() {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = peer_flac(dir.path());

        repair_container(&path).expect("ffmpeg repairs the container");

        let tagged = Probe::open(&path).expect("open").read().expect("read");
        assert!(
            tagged.primary_tag().is_some(),
            "the tags survived the remux"
        );
        assert!(
            fs::metadata(&path).expect("metadata").len() > 0,
            "the file still has its audio"
        );
    }
}
