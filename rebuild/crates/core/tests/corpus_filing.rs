//! The filing journey's generated matrix: real downloaded file names meeting real catalog titles.
//!
//! The function under test is `file_into_library_for_transfer`, driven against the fake filesystem and tagger the
//! scenarios use. The names are the corpus's: a captured FLAC album track, an MP3 album track and the single WAV.
//! The axes are whether the release was linked to a catalog (the title written is the file's or Discogs's), and what
//! the destination folder already holds — nothing, the same track (a retry reuses it), or the same track while a
//! second source is added (a new name with a clash suffix).

use std::collections::HashSet;
use std::path::PathBuf;

use domain::search::cover_tracklist;
use domain::{Catalog, Position, Release, ReleaseBuilder, ReleaseId, TransferId};
use dss_core::library::{
    LibraryFs, file_into_library_for_transfer, library_track_file_name, pick_album_folder,
    unique_file_name,
};
use dss_core::settings::Folders;
use dss_testkit::corpus::{self, OfferRecord};
use dss_testkit::{FakeLibraryFs, FakeTagger};

/// Whether the release carries the file's own credit or a catalog's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TitleSource {
    Unlinked,
    Linked,
}

/// What the album folder already holds at the destination.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Existing {
    /// Nothing: the file is written under its own name.
    None,
    /// The same track from an earlier attempt: the retry reuses the path, no duplicate.
    SameTrack,
    /// The same track while a second source is added: the new copy gets ` (2)`.
    SecondSource,
}

#[derive(Debug, Clone, Copy)]
struct Case {
    offer: &'static str,
    title: TitleSource,
    existing: Existing,
}

impl Case {
    fn id(self) -> String {
        let title = match self.title {
            TitleSource::Unlinked => "unlinked",
            TitleSource::Linked => "linked",
        };
        let existing = match self.existing {
            Existing::None => "free",
            Existing::SameTrack => "same-track",
            Existing::SecondSource => "second-source",
        };
        format!("{}/{title}/{existing}", self.offer)
    }
}

#[test]
fn the_filing_journey_matrix() {
    let cases = cases();
    assert!(!cases.is_empty(), "the matrix is empty");
    let mut failures = Vec::new();
    let mut run_cases = 0;
    for case in &cases {
        if !reachable(*case) {
            continue;
        }
        run_cases += 1;
        if let Err(failure) = run(*case) {
            failures.push(format!("{}: {failure}", case.id()));
        }
    }
    assert!(run_cases > 0, "no filing case was reachable");
    assert!(
        failures.is_empty(),
        "{} of {} filing cases failed:\n{}",
        failures.len(),
        run_cases,
        failures.join("\n")
    );
    let manifest = corpus::coverage().expect("the committed coverage manifest loads");
    let entry = manifest
        .journey("filing")
        .expect("filing is in the coverage manifest");
    assert_eq!(
        usize::try_from(entry.cases).unwrap_or(usize::MAX),
        run_cases,
        "the coverage manifest's filing case count is stale"
    );
}

fn cases() -> Vec<Case> {
    let mut cases = Vec::new();
    for offer in [
        "curated-album-flac",
        "curated-album-mp3",
        "curated-nulljackal",
    ] {
        for title in [TitleSource::Unlinked, TitleSource::Linked] {
            for existing in [Existing::None, Existing::SameTrack, Existing::SecondSource] {
                cases.push(Case {
                    offer,
                    title,
                    existing,
                });
            }
        }
    }
    cases
}

/// A link is only reachable when the folder holds a catalog track; the single WAV has no Discogs release at all.
fn reachable(case: Case) -> bool {
    if case.title == TitleSource::Unlinked {
        return true;
    }
    match offer(case.offer) {
        Ok(offer) => matches!(linked_track(&offer), Ok(Some(_))),
        Err(_) => false,
    }
}

fn run(case: Case) -> Result<(), String> {
    let offer = offer(case.offer)?;
    let files = audio_files(&offer);
    let source = files.first().ok_or("the offer has no audio file")?;
    let remote = source.path.clone();
    let name = base_name(&remote).to_owned();

    let fixture = fixture(&offer, case.title)?;
    let library = FakeLibraryFs::new();
    let tagger = FakeTagger::new();
    let folders = Folders {
        downloads: PathBuf::from("/music/downloads"),
        incomplete: PathBuf::from("/music/incomplete"),
        library: PathBuf::from("/music/library"),
    };
    library
        .write_bytes(&folders.downloads.join(&name), b"audio")
        .map_err(|error| format!("writing the download: {error}"))?;

    let album = pick_album_folder(
        &folders.library,
        &fixture.artist,
        &fixture.album,
        ReleaseId(1),
        None,
        &HashSet::new(),
    );
    let file_name = library_track_file_name(&fixture.track_title, &remote);
    let own = album.join(&file_name);
    if case.existing != Existing::None {
        library
            .write_bytes(&own, b"already here")
            .map_err(|error| format!("seeding the existing file: {error}"))?;
    }
    let expected = match case.existing {
        Existing::None | Existing::SameTrack => own.clone(),
        Existing::SecondSource => unique_file_name(&album, &file_name, |path| library.exists(path)),
    };
    let second_source = case.existing == Existing::SecondSource;

    let filed = file_into_library_for_transfer(
        &library,
        &tagger,
        &folders,
        &fixture.release,
        ReleaseId(1),
        &TransferId("1:1".to_owned()),
        &fixture.position,
        &remote,
        second_source,
        &HashSet::new(),
    )
    .map_err(|error| format!("filing: {error}"))?;

    if filed != expected {
        return Err(format!(
            "filed at {}, expected {}",
            filed.display(),
            expected.display()
        ));
    }
    if !library.exists(&filed) {
        return Err("the filed path is not on disk".to_owned());
    }
    let files_in_album = library.paths_under(&album).len();
    let expected_files = if case.existing == Existing::SecondSource {
        2
    } else {
        1
    };
    if files_in_album != expected_files {
        return Err(format!(
            "the album holds {files_in_album} file(s), expected {expected_files}"
        ));
    }
    let applied = tagger.applied();
    if applied.len() != 1 {
        return Err(format!(
            "tags applied {} time(s), expected once",
            applied.len()
        ));
    }
    let (tagged, patch) = &applied[0];
    if tagged != &filed {
        return Err(format!(
            "tagged {}, filed {}",
            tagged.display(),
            filed.display()
        ));
    }
    if patch.title.as_deref() != Some(fixture.track_title.as_str()) {
        return Err(format!(
            "tagged title {:?}, expected {:?}",
            patch.title, fixture.track_title
        ));
    }
    if patch.artist.as_deref() != Some(fixture.artist.as_str()) {
        return Err(format!(
            "tagged artist {:?}, expected {:?}",
            patch.artist, fixture.artist
        ));
    }
    if patch.track_number.as_deref() != Some(fixture.position.0.as_str()) {
        return Err(format!(
            "tagged track number {:?}, expected {:?}",
            patch.track_number, fixture.position
        ));
    }
    Ok(())
}

/// The release side of the case: the credit and the track the file must be written as.
struct Fixture {
    release: Release,
    position: Position,
    track_title: String,
    artist: String,
    album: String,
}

fn fixture(offer: &OfferRecord, title: TitleSource) -> Result<Fixture, String> {
    let files = audio_files(offer);
    match title {
        TitleSource::Unlinked => {
            let (artist, album) = domain::guess_credit(&offer.directory);
            let guessed = domain::tracklist_of(&files);
            let track = guessed.first().ok_or("the folder has no track")?;
            let position = Position(track.position.clone());
            let mut builder = ReleaseBuilder::new(ReleaseId(1))
                .catalog(Catalog {
                    artist: artist.clone(),
                    title: album.clone(),
                    ..Catalog::default()
                })
                .tracks(&[position.0.as_str()])
                .track_title(&position.0, &track.title);
            if let Some(seconds) = track.duration_secs {
                builder = builder.duration(&position.0, u64::from(seconds));
            }
            Ok(Fixture {
                release: builder
                    .build()
                    .map_err(|error| format!("building the release: {error}"))?,
                position,
                track_title: track.title.clone(),
                artist,
                album,
            })
        }
        TitleSource::Linked => {
            let catalog = corpus::catalog(offer.discogs.ok_or("the offer has no Discogs id")?)
                .map_err(|error| error.to_string())?
                .ok_or("the offer has no captured catalog")?;
            let (position, track) =
                linked_track(offer)?.ok_or("the folder holds no catalog track")?;
            let mut builder = ReleaseBuilder::new(ReleaseId(1))
                .catalog(Catalog {
                    artist: catalog.artist.clone(),
                    title: catalog.title.clone(),
                    ..Catalog::default()
                })
                .tracks(&[position.0.as_str()])
                .track_title(&position.0, &track.title);
            if let Some(seconds) = track
                .duration_ms
                .and_then(|ms| u64::try_from(ms).ok())
                .map(|ms| ms / 1000)
            {
                builder = builder.duration(&position.0, seconds);
            }
            Ok(Fixture {
                release: builder
                    .build()
                    .map_err(|error| format!("building the release: {error}"))?,
                position,
                track_title: track.title,
                artist: catalog.artist,
                album: catalog.title,
            })
        }
    }
}

/// The catalog track a captured file holds, if any.
fn linked_track(offer: &OfferRecord) -> Result<Option<(Position, corpus::CatalogTrack)>, String> {
    let Some(discogs) = offer.discogs else {
        return Ok(None);
    };
    let Some(catalog) = corpus::catalog(discogs).map_err(|error| error.to_string())? else {
        return Ok(None);
    };
    let files = audio_files(offer);
    let titles: Vec<&str> = catalog
        .tracks
        .iter()
        .map(|track| track.title.as_str())
        .collect();
    let paths: Vec<&str> = files.iter().map(|file| file.path.as_str()).collect();
    let mapping = cover_tracklist(&titles, &paths);
    for (index, mapped) in mapping.iter().enumerate() {
        if mapped.is_some() {
            return Ok(Some((
                Position(catalog.tracks[index].position.clone()),
                catalog.tracks[index].clone(),
            )));
        }
    }
    Ok(None)
}

fn offer(search: &str) -> Result<OfferRecord, String> {
    corpus::curated()
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|offer| offer.search == search)
        .ok_or_else(|| format!("{search} is not curated"))
}

fn audio_files(offer: &OfferRecord) -> Vec<domain::SourceFile> {
    offer
        .files
        .iter()
        .filter(|file| {
            domain::search::classify(&file.path, &file.extension, file.bit_rate).is_some()
        })
        .map(corpus::FileRecord::source_file)
        .collect()
}

fn base_name(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}
