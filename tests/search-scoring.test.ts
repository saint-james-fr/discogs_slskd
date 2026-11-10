import { describe, expect, it } from "vitest";

import { classifyAudio, DEFAULT_TIER_ORDER, extensionOf, isBelowFloor, type QualityTier } from "../src/search/audio.ts";
import { buildCandidates, type CandidateDraft } from "../src/search/group-candidates.ts";
import {
  compareCandidates,
  evaluateCandidates,
  matchCandidate,
  type ReleaseForMatch,
} from "../src/search/match.ts";
import { buildSearchText, matchBasisFromQuery, searchTextVariants } from "../src/search/build-query.ts";
import { DEFAULT_MATCH_SETTINGS, type MatchSettings } from "../src/settings/match-settings.ts";
import type { SlskdFile, SlskdSearchResponse } from "../src/slskd/types.ts";

const STRICT: MatchSettings = { ...DEFAULT_MATCH_SETTINGS };
const LOOSE: MatchSettings = { ...DEFAULT_MATCH_SETTINGS, mode: "loose" };

const file = (overrides: Partial<SlskdFile> & { filename: string }): SlskdFile => ({
  size: 1000,
  extension: "",
  bitRate: null,
  bitDepth: null,
  sampleRate: null,
  length: null,
  isLocked: false,
  ...overrides,
});

const release: ReleaseForMatch = {
  artistNormalized: "Daft Punk",
  title: "Discovery",
  catalogNumber: "VIRGIN 1234",
};

const draftWith = (overrides: Partial<CandidateDraft>): CandidateDraft => ({
  username: "peer",
  directory: "Music\\Daft Punk\\Discovery",
  files: [],
  fileCount: 1,
  totalBytes: 1000,
  tier: "flac",
  check: { verdict: "clean", checkedFiles: 1, suspectFiles: 0 },
  uploadSpeed: 100,
  hasFreeUploadSlot: true,
  queueLength: 0,
  folderText: "music daft punk discovery 01 one more time",
  // File names carry the track title, so a folder named only after the artist still matches.
  fileNameText: "",
  ...overrides,
});

describe("classifyAudio", () => {
  it("ranks flac, wav and mp3 by quality", () => {
    expect(classifyAudio(file({ filename: "a\\01.flac", extension: "flac" }))).toBe("flac");
    expect(classifyAudio(file({ filename: "a\\01.wav", extension: "wav" }))).toBe("wav");
    expect(classifyAudio(file({ filename: "a\\01.mp3", extension: "mp3", bitRate: 320 }))).toBe("mp3_320");
    expect(classifyAudio(file({ filename: "a\\01.mp3", extension: "mp3", bitRate: 192 }))).toBe("mp3_low");
    expect(classifyAudio(file({ filename: "a\\01.mp3", extension: "mp3", bitRate: null }))).toBe("other");
  });

  // slskd reports an average bitrate and cannot tell CBR from VBR, so a V0 rip lands in 220-280 kbps. Judging that as
  // "low" filed real V0 albums under Low quality and a 320 floor then refused to send them unattended.
  it("treats a VBR V0/V1 average as 320-grade, not low", () => {
    expect(classifyAudio(file({ filename: "a\\01.mp3", extension: "mp3", bitRate: 244 }))).toBe("mp3_320");
    expect(classifyAudio(file({ filename: "a\\01.mp3", extension: "mp3", bitRate: 280 }))).toBe("mp3_320");
    expect(classifyAudio(file({ filename: "a\\01.mp3", extension: "mp3", bitRate: 220 }))).toBe("mp3_320");
    // A 128 or 192 rip keeps its place below the floor.
    expect(classifyAudio(file({ filename: "a\\01.mp3", extension: "mp3", bitRate: 219 }))).toBe("mp3_low");
    expect(classifyAudio(file({ filename: "a\\01.mp3", extension: "mp3", bitRate: 128 }))).toBe("mp3_low");
  });

  it("returns null for non-audio files", () => {
    expect(classifyAudio(file({ filename: "a\\cover.jpg", extension: "jpg" }))).toBeNull();
    expect(classifyAudio(file({ filename: "a\\album.log", extension: "log" }))).toBeNull();
  });

  it("derives the extension from the filename when slskd leaves it empty", () => {
    expect(extensionOf(file({ filename: "a\\01 Track.FLAC", extension: "" }))).toBe("flac");
    expect(classifyAudio(file({ filename: "a\\01 Track.flac", extension: "" }))).toBe("flac");
  });
});

describe("buildCandidates", () => {
  const response = (files: SlskdFile[]): SlskdSearchResponse => ({
    username: "peer-a",
    token: 1,
    files,
    lockedFiles: [],
    hasFreeUploadSlot: true,
    queueLength: 0,
    uploadSpeed: 500,
  });

  it("groups audio files by folder and uses the dominant tier", () => {
    const drafts = buildCandidates([
      response([
        file({ filename: "Music\\Daft Punk\\Discovery\\01.flac", extension: "flac" }),
        file({ filename: "Music\\Daft Punk\\Discovery\\02.flac", extension: "flac" }),
        file({ filename: "Music\\Daft Punk\\Discovery\\cover.jpg", extension: "jpg" }),
        file({ filename: "Music\\Daft Punk\\Discovery\\03.mp3", extension: "mp3", bitRate: 320 }),
      ]),
    ]);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]?.directory).toBe("Music\\Daft Punk\\Discovery");
    expect(drafts[0]?.fileCount).toBe(3);
    expect(drafts[0]?.tier).toBe("flac");
  });

  it("matches on the folder path, not on file names", () => {
    const [draft] = buildCandidates([
      response([file({ filename: "Music\\Kraftwerk - Minimum Maximum\\Trans Europe Express.flac", extension: "flac" })]),
    ]);
    expect(draft).toBeDefined();
    expect(draft?.folderText).toBe("music kraftwerk minimum maximum");
    const result = matchCandidate(
      draftWith({ folderText: draft?.folderText ?? "" }),
      { artistNormalized: "Kraftwerk", title: "Trans Europe Express", catalogNumber: "" },
      STRICT,
    );
    expect(result.passes).toBe(false);
  });

  it("stores the extension derived from the file name when slskd sends none", () => {
    const [draft] = buildCandidates([
      response([file({ filename: "Music\\X\\01 Track.MP3", extension: "", bitRate: 320 })]),
    ]);
    expect(draft?.files[0]?.extension).toBe("mp3");
  });

  it("never uses locked files", () => {
    const drafts = buildCandidates([
      response([file({ filename: "Music\\X\\01.flac", extension: "flac", isLocked: true })]),
    ]);
    expect(drafts).toHaveLength(0);
  });
});

describe("matchCandidate", () => {
  it("strict needs both the artist and the title as whole words", () => {
    expect(matchCandidate(draftWith({}), release, STRICT).passes).toBe(true);
    expect(
      matchCandidate(draftWith({ folderText: "music discovery only" }), release, STRICT).passes,
    ).toBe(false);
    expect(
      matchCandidate(draftWith({ folderText: "music daft punk unrelated" }), release, STRICT).passes,
    ).toBe(false);
  });

  it("does not match a title inside a longer word", () => {
    const result = matchCandidate(draftWith({ folderText: "daft punk rediscovery" }), release, STRICT);
    expect(result.passes).toBe(false);
  });

  it("loose accepts most of the words", () => {
    const result = matchCandidate(draftWith({ folderText: "daft punk discovery remastered" }), release, LOOSE);
    expect(result.passes).toBe(true);
    const miss = matchCandidate(draftWith({ folderText: "daft unrelated" }), release, LOOSE);
    expect(miss.passes).toBe(false);
  });

  it("adds a bonus when the catalog number is in the names, and marks it", () => {
    const withCatalog = matchCandidate(draftWith({ folderText: "daft punk discovery virgin 1234" }), release, STRICT);
    const without = matchCandidate(draftWith({}), release, STRICT);
    expect(withCatalog.score).toBeGreaterThan(without.score);
    expect(withCatalog.matchStrength).toBe("strict+catalog");
  });

  it("ignores the catalog bonus when the setting is off", () => {
    const result = matchCandidate(
      draftWith({ folderText: "daft punk discovery virgin 1234" }),
      release,
      { ...DEFAULT_MATCH_SETTINGS, catalogSignal: false },
    );
    expect(result.matchStrength).toBe("strict");
  });

  it("matches a Various compilation by title only", () => {
    const compilation: ReleaseForMatch = { artistNormalized: "Various", title: "Fabric 01", catalogNumber: "" };
    const result = matchCandidate(draftWith({ folderText: "fabric 01 mixed" }), compilation, STRICT);
    expect(result.passes).toBe(true);
  });

  // Peers file the album under the artist and put the track in the file name, so the title is often only there.
  it("finds the title in the file names when the folder only holds the artist", () => {
    const result = matchCandidate(
      draftWith({
        folderText: "music cameo",
        fileNameText: "01 she s mine 02 word up",
      }),
      { artistNormalized: "Cameo", title: "She's Mine", catalogNumber: "" },
      STRICT,
    );
    expect(result.passes).toBe(true);
  });

  // The artist must still be in the folder: a file name says the artist on any rip that bothers to.
  it("does not take the artist from the file names", () => {
    const result = matchCandidate(
      draftWith({ folderText: "music unfinished 1985", fileNameText: "cameo she s mine" }),
      { artistNormalized: "Cameo", title: "She's Mine", catalogNumber: "" },
      STRICT,
    );
    expect(result.passes).toBe(false);
  });

  it("matches the A side of an A/B title", () => {
    const result = matchCandidate(
      draftWith({ folderText: "music alex attias ed motta patinete" }),
      { artistNormalized: "Alex Attias & Ed Motta", title: "Patinete / Sus 4 Jam", catalogNumber: "" },
      STRICT,
    );
    expect(result.passes).toBe(true);
  });

  it("matches the first artist of a credit line, with or without The", () => {
    const buggles: ReleaseForMatch = {
      artistNormalized: "The Buggles",
      title: "Video Killed The Radio Star",
      catalogNumber: "",
    };
    expect(
      matchCandidate(
        draftWith({ folderText: "music buggles video killed the radio star" }),
        buggles,
        STRICT,
      ).passes,
    ).toBe(true);
    const duo: ReleaseForMatch = {
      artistNormalized: "Cappra & Devoe",
      title: "You Are Everything To Me",
      catalogNumber: "",
    };
    expect(
      matchCandidate(
        draftWith({ folderText: "music cappra you are everything to me" }),
        duo,
        STRICT,
      ).passes,
    ).toBe(true);
  });
});

describe("ranking", () => {
  it("puts a flac candidate above a faster mp3 candidate", () => {
    const flac = { draft: draftWith({ tier: "flac", uploadSpeed: 10 }), score: 1, matchStrength: "strict" };
    const mp3 = { draft: draftWith({ tier: "mp3_320", uploadSpeed: 9999 }), score: 1, matchStrength: "strict" };
    expect([mp3, flac].sort(compareCandidates)[0]).toBe(flac);
  });

  it("follows the tier order from settings, so WAV can outrank FLAC", () => {
    const flac = { draft: draftWith({ tier: "flac" }), score: 1, matchStrength: "strict" };
    const wav = { draft: draftWith({ tier: "wav" }), score: 1, matchStrength: "strict" };
    const order: QualityTier[] = ["wav", "flac", "alac", "mp3_320", "mp3_low", "other"];
    expect([flac, wav].sort((a, b) => compareCandidates(a, b, order))[0]).toBe(wav);
  });

  it("flags a tier below the floor, and nothing when there is no floor", () => {
    const order = DEFAULT_MATCH_SETTINGS.tierOrder;
    expect(isBelowFloor(order, "mp3_low", "mp3_320")).toBe(true);
    expect(isBelowFloor(order, "mp3_320", "mp3_320")).toBe(false);
    expect(isBelowFloor(order, "flac", "mp3_320")).toBe(false);
    expect(isBelowFloor(order, "mp3_low", null)).toBe(false);
  });

  it("breaks ties on speed, then free slots, then queue", () => {
    const slow = { draft: draftWith({ uploadSpeed: 10 }), score: 1, matchStrength: "strict" };
    const fast = { draft: draftWith({ uploadSpeed: 500 }), score: 1, matchStrength: "strict" };
    expect([slow, fast].sort(compareCandidates)[0]).toBe(fast);

    const busy = { draft: draftWith({ uploadSpeed: 500, hasFreeUploadSlot: false }), score: 1, matchStrength: "strict" };
    const free = { draft: draftWith({ uploadSpeed: 500, hasFreeUploadSlot: true }), score: 1, matchStrength: "strict" };
    expect([busy, free].sort(compareCandidates)[0]).toBe(free);

    const longQueue = {
      draft: draftWith({ uploadSpeed: 500, hasFreeUploadSlot: true, queueLength: 50 }),
      score: 1,
      matchStrength: "strict",
    };
    const shortQueue = {
      draft: draftWith({ uploadSpeed: 500, hasFreeUploadSlot: true, queueLength: 2 }),
      score: 1,
      matchStrength: "strict",
    };
    expect([longQueue, shortQueue].sort(compareCandidates)[0]).toBe(shortQueue);
  });

  it("puts WAV before FLAC in the default tier order", () => {
    expect(DEFAULT_TIER_ORDER.indexOf("wav")).toBeLessThan(DEFAULT_TIER_ORDER.indexOf("flac"));
  });

  it("keeps only the best folder from each peer", () => {
    const drafts = [
      draftWith({ username: "peer-a", fileCount: 4, uploadSpeed: 500, directory: "Music\\A\\Thin" }),
      draftWith({ username: "peer-a", fileCount: 6, uploadSpeed: 10, directory: "Music\\A\\Full" }),
      draftWith({ username: "peer-b", fileCount: 5, uploadSpeed: 100 }),
    ];
    const ranked = evaluateCandidates(drafts, release, STRICT);
    expect(ranked.map((entry) => entry.draft.username).sort()).toEqual(["peer-a", "peer-b"]);
    expect(ranked.find((entry) => entry.draft.username === "peer-a")?.draft.fileCount).toBe(6);
  });

  it("puts a full folder above a single track of the same release in the same tier", () => {
    const single = { draft: draftWith({ fileCount: 1 }), score: 1, matchStrength: "strict" };
    const full = { draft: draftWith({ fileCount: 4 }), score: 1, matchStrength: "strict" };
    expect([single, full].sort(compareCandidates)[0]).toBe(full);
    // The extra file of a 5 against a 4 is not a partial copy: speed still decides.
    const fuller = { draft: draftWith({ fileCount: 5, uploadSpeed: 1 }), score: 1, matchStrength: "strict" };
    const same = { draft: draftWith({ fileCount: 4, uploadSpeed: 500 }), score: 1, matchStrength: "strict" };
    expect([fuller, same].sort(compareCandidates)[0]).toBe(same);
  });

  it("leaves a cross-tier trade-off alone, so a complete mp3 still outranks nothing and a flac stays first", () => {
    const flacSingle = { draft: draftWith({ tier: "flac", fileCount: 1 }), score: 1, matchStrength: "strict" };
    const mp3Full = { draft: draftWith({ tier: "mp3_320", fileCount: 4 }), score: 1, matchStrength: "strict" };
    expect([mp3Full, flacSingle].sort(compareCandidates)[0]).toBe(flacSingle);
  });

  it("drops non-matching candidates and caps the list", () => {
    const drafts = [
      draftWith({ username: "good" }),
      draftWith({ username: "bad", folderText: "unrelated folder" }),
    ];
    const ranked = evaluateCandidates(drafts, release, STRICT);
    expect(ranked.map((entry) => entry.draft.username)).toEqual(["good"]);
  });
});

describe("buildSearchText", () => {
  it("uses artist and title, and title only for Various", () => {
    expect(buildSearchText({ artistNormalized: "Daft Punk", title: "Discovery" })).toBe("daft punk discovery");
    expect(buildSearchText({ artistNormalized: "Various", title: "Fabric 01" })).toBe("fabric 01");
  });
});

describe("searchTextVariants", () => {
  it("keeps the full name and adds the A side under the first artist", () => {
    expect(
      searchTextVariants({ artistNormalized: "Alex Attias & Ed Motta", title: "Patinete / Sus 4 Jam" }),
    ).toEqual(["alex attias ed motta patinete sus 4 jam", "alex attias patinete"]);
  });

  it("drops the leading The from the shorter query", () => {
    expect(searchTextVariants({ artistNormalized: "The Buggles", title: "Video Killed The Radio Star" })).toEqual([
      "the buggles video killed the radio star",
      "buggles video killed the radio star",
    ]);
  });

  it("has nothing to fall back to when the full name is already the shortest form", () => {
    expect(searchTextVariants({ artistNormalized: "Daft Punk", title: "Discovery" })).toEqual([
      "daft punk discovery",
    ]);
  });

  it("searches a Various compilation by its A side only", () => {
    expect(searchTextVariants({ artistNormalized: "Various", title: "2000 Black: Good Good 2" })).toEqual([
      "2000 black good good 2",
    ]);
  });
});

// A manual search judges answers by the words that were typed, because those are the words Soulseek was asked for.
describe("matchBasisFromQuery", () => {
  it("splits 'Artist - Title' into the two halves matching needs", () => {
    expect(matchBasisFromQuery("Kerri Chandler - Track 1")).toMatchObject({
      artistNormalized: "kerri chandler",
      title: "Track 1",
    });
  });

  // Nobody types the dash. The whole query is the title, and no artist is required.
  it("names no artist when there is no separator", () => {
    expect(matchBasisFromQuery("kerri chandler track 1")).toMatchObject({
      artistNormalized: "",
      title: "kerri chandler track 1",
    });
  });

  it("carries no catalog number, since the typed words do not have one", () => {
    expect(matchBasisFromQuery("Kerri Chandler - Track 1").catalogNumber).toBe("");
  });
});

// A query with no artist half must not reject every answer: only the title is required then.
describe("matchCandidate without an artist", () => {
  it("matches on the title alone", () => {
    const result = matchCandidate(
      draftWith({ folderText: "kerri chandler track 1 bigga mix" }),
      { artistNormalized: "", title: "kerri chandler track 1", catalogNumber: "" },
      STRICT,
    );
    expect(result.passes).toBe(true);
  });

  it("still rejects a folder that does not hold the title", () => {
    const result = matchCandidate(
      draftWith({ folderText: "someone else entirely" }),
      { artistNormalized: "", title: "kerri chandler track 1", catalogNumber: "" },
      STRICT,
    );
    expect(result.passes).toBe(false);
  });
});

// The real failure: Discogs named a white-label that merely mentions the artist, so every real answer scored zero.
// Judged against the typed words as well, the answers the user was looking for come back.
describe("evaluateCandidates with the typed words as a second basis", () => {
  const answer = draftWith({
    username: "fx.z",
    folderText: "kerri chandler kerri chandler track 1 bigga mix",
  });

  it("finds nothing when the Discogs name is the only basis", () => {
    const misnamed: ReleaseForMatch = {
      artistNormalized: "risksoundsystem",
      title: "Tsiy (Kerri Chandler Instrumental)",
      catalogNumber: "",
    };
    expect(evaluateCandidates([answer], misnamed, STRICT, false)).toHaveLength(0);
  });

  it("finds it once the typed words count too", () => {
    const misnamed: ReleaseForMatch = {
      artistNormalized: "risksoundsystem",
      title: "Tsiy (Kerri Chandler Instrumental)",
      catalogNumber: "",
    };
    const typed = matchBasisFromQuery("kerri chandler track 1");
    const ranked = evaluateCandidates([answer], misnamed, STRICT, false, typed);
    expect(ranked).toHaveLength(1);
  });

  it("keeps the better of the two scores, so a correct Discogs name still ranks its answer first", () => {
    const correct: ReleaseForMatch = {
      artistNormalized: "kerri chandler",
      title: "track 1",
      catalogNumber: "",
    };
    const typed = matchBasisFromQuery("kerri chandler track 1");
    const ranked = evaluateCandidates([answer], correct, STRICT, false, typed);
    expect(ranked[0]?.matchStrength).toBe("strict");
  });
});
