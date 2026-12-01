//! The lookup journey's generated matrix: what the search page shows for real peer folders under every reachable
//! network situation.
//!
//! The shape under test is a real captured folder (the Le Knight Club file the corpus kept), served by the fake
//! engine exactly as the network would answer it. The axes are the situations a search can be in: the engine is up
//! or down; the peer answers, is offline, sized-suspect, or silent; the typed words are the full query, the artist
//! alone, or nothing the network knows. Every product combination is generated; `Down` collapses the network axis
//! because no request leaves the app.

use domain::lookup::LookupMode;
use dss_testkit::corpus::{self, OfferRecord};
use dss_testkit::{FakePeer, World};

/// What the network does for this case.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Situation {
    /// The peer answers the full query.
    Online,
    /// The peer answers the artist words alone.
    ArtistOnly,
    /// The peer is in the engine's offline set.
    Offline,
    /// Nobody answers: the words match nothing.
    Nonsense,
    /// The network ignores the full phrase; the wildcarded retry finds it.
    SilencedThenFallback,
    /// The only file's size contradicts its claimed bitrate, so the size check hides it.
    Suspect,
}

impl Situation {
    const ALL: [Self; 6] = [
        Self::Online,
        Self::ArtistOnly,
        Self::Offline,
        Self::Nonsense,
        Self::SilencedThenFallback,
        Self::Suspect,
    ];

    fn query(self, full: &str) -> String {
        match self {
            Self::ArtistOnly => "le knight club".to_owned(),
            Self::Nonsense => "zzz nothing known".to_owned(),
            Self::Online | Self::Offline | Self::SilencedThenFallback | Self::Suspect => {
                full.to_owned()
            }
        }
    }
}

/// The engine the app sees.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Engine {
    Up,
    Down,
}

/// What the page must show.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Expect {
    Offered,
    Nothing,
    Hidden,
    EngineError,
}

#[derive(Debug, Clone, Copy)]
struct Case {
    mode: LookupMode,
    situation: Situation,
    engine: Engine,
}

impl Case {
    fn id(self) -> String {
        let mode = match self.mode {
            LookupMode::Release => "release",
            LookupMode::Track => "track",
        };
        let engine = match self.engine {
            Engine::Up => "up",
            Engine::Down => "down",
        };
        format!("{mode}/{engine}/{:?}", self.situation)
    }
}

#[test]
fn the_lookup_journey_matrix() {
    let cases = cases();
    assert!(!cases.is_empty(), "the matrix is empty");
    let offer = fixture().expect("the committed curated offers load");
    let mut failures = Vec::new();
    for case in &cases {
        if let Err(failure) = run(*case, &offer) {
            failures.push(format!("{}: {failure}", case.id()));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} lookup cases failed:\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n")
    );
    let manifest = corpus::coverage().expect("the committed coverage manifest loads");
    let entry = manifest
        .journey("lookup")
        .expect("lookup is in the coverage manifest");
    assert_eq!(
        usize::try_from(entry.cases).unwrap_or(usize::MAX),
        cases.len(),
        "the coverage manifest's lookup case count is stale"
    );
}

/// The full product, minus the situation axis when the engine is down: no request leaves the app, so what the
/// network would do is not a state the user can be in.
fn cases() -> Vec<Case> {
    let mut cases = Vec::new();
    for mode in [LookupMode::Release, LookupMode::Track] {
        for situation in Situation::ALL {
            cases.push(Case {
                mode,
                situation,
                engine: Engine::Up,
            });
        }
        cases.push(Case {
            mode,
            situation: Situation::Online,
            engine: Engine::Down,
        });
    }
    cases
}

/// The real single-file folder the download journey's ticket was about.
fn fixture() -> Result<OfferRecord, String> {
    corpus::curated()
        .map_err(|error| error.to_string())?
        .into_iter()
        .find(|offer| offer.search == "curated-nulljackal")
        .ok_or_else(|| "the Le Knight Club case is missing".to_owned())
}

fn expected(situation: Situation, engine: Engine) -> Expect {
    if engine == Engine::Down {
        return Expect::EngineError;
    }
    match situation {
        Situation::Online | Situation::ArtistOnly | Situation::SilencedThenFallback => {
            Expect::Offered
        }
        Situation::Offline | Situation::Nonsense => Expect::Nothing,
        Situation::Suspect => Expect::Hidden,
    }
}

fn run(case: Case, offer: &OfferRecord) -> Result<(), String> {
    let expectation = expected(case.situation, case.engine);
    let mut world = World::new();
    let mut peer = FakePeer::new(&offer.peer);
    for file in &offer.files {
        let mut shared = file.shared_file();
        if case.situation == Situation::Suspect {
            // A lossy file far smaller than its claimed bitrate: the size check hides it.
            "Le Knight Club - Crydamoure- Waves I - hidden.mp3".clone_into(&mut shared.path);
            "mp3".clone_into(&mut shared.extension);
            shared.bit_rate = Some(320);
            shared.bit_depth = None;
            shared.sample_rate = None;
            shared.size = 1_000;
        }
        peer = peer.file(shared);
    }
    world.slskd().add_peer(peer);
    if case.situation == Situation::Offline {
        world.slskd().set_online(&offer.peer, false);
    }
    if case.situation == Situation::SilencedThenFallback {
        world.slskd().silence_query(&offer.query);
    }
    if case.engine == Engine::Down {
        world.engine_down();
    }

    let query = case.situation.query(&offer.query);
    if case.engine == Engine::Down {
        let failure = world.lookup_error(&query, case.mode);
        return if failure.contains("Soulseek is not ready") {
            Ok(())
        } else {
            Err(format!("engine down gave {failure:?}"))
        };
    }

    let found = match case.situation {
        Situation::SilencedThenFallback => {
            let fallback = format!("*{}", query.chars().skip(1).collect::<String>());
            world.lookup_retry(&query, case.mode, &[fallback])
        }
        Situation::Online
        | Situation::ArtistOnly
        | Situation::Offline
        | Situation::Nonsense
        | Situation::Suspect => world.lookup(&query, case.mode),
    };
    match expectation {
        Expect::Offered => {
            let Some(first) = found.suggestions.first() else {
                return Err(format!(
                    "expected a folder, got none (peers={}, files={}, hidden={})",
                    found.peers, found.files, found.hidden
                ));
            };
            if first.peer.0 != offer.peer {
                return Err(format!(
                    "offered {} instead of {}",
                    first.peer.0, offer.peer
                ));
            }
            if first.files.is_empty() {
                return Err("the suggestion holds no file".to_owned());
            }
            if case.mode == LookupMode::Track && first.files.len() != 1 {
                return Err(format!(
                    "a track-mode suggestion is one file, got {}",
                    first.files.len()
                ));
            }
            Ok(())
        }
        Expect::Nothing => {
            if found.suggestions.is_empty() && found.peers == 0 {
                Ok(())
            } else {
                Err(format!(
                    "expected nothing, got {} suggestion(s) from {} peers",
                    found.suggestions.len(),
                    found.peers
                ))
            }
        }
        Expect::Hidden => {
            if found.suggestions.is_empty() && found.hidden > 0 {
                Ok(())
            } else {
                Err(format!(
                    "expected the folder hidden, got {} suggestion(s), hidden={}",
                    found.suggestions.len(),
                    found.hidden
                ))
            }
        }
        Expect::EngineError => Err("the engine-error case did not take the error path".to_owned()),
    }
}

/// The coverage manifest must name every refusal the domain can give; this journey's cases cover none of them
/// directly, but the test keeps the manifest honest as a whole (see `corpus_coverage.rs`).
#[test]
fn the_manifest_lists_the_lookup_journey() {
    let manifest = corpus::coverage().expect("the committed coverage manifest loads");
    let entry = manifest.journey("lookup").expect("lookup is declared");
    assert!(entry.cases > 0, "lookup has no cases");
}
