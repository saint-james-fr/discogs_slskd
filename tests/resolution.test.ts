import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { coverTracklist, tracklistOf } from "../src/discogs/tracklist.ts";
import { readStoredTracklist } from "../src/discogs/tracklist-cache.ts";
import { expectedFileCount, isIncomplete } from "../src/search/completeness.ts";
import { planMixForPositions } from "../src/search/mix-plan.ts";
import { DEFAULT_TIER_ORDER } from "../src/search/audio.ts";
import { getResolution, isContested, pickResolutionColumns, recommendationForPlan } from "../src/search/resolution.ts";
import { listReleases } from "../src/releases/list-releases.ts";
import type { CandidateRow } from "../src/search/ranked-candidates.ts";

const row = (overrides: Partial<CandidateRow>): CandidateRow => ({
  id: 1,
  peer_username: "peer",
  directory: "Music\\Artist\\Album",
  file_count: 4,
  total_bytes: 1000,
  quality_tier: "flac",
  upload_speed: 100,
  free_upload_slots: 1,
  queue_length: 0,
  score: 1,
  match_strength: "strict",
  is_chosen: 0,
  check_verdict: "clean",
  check_checked_files: 4,
  check_suspect_files: 0,
  ...overrides,
});

describe("expectedFileCount", () => {
  it("is the lower median of the folders that hold more than one file", () => {
    expect(expectedFileCount([1, 9, 9, 10, 12])).toBe(9);
    expect(expectedFileCount([4, 11])).toBe(4);
  });

  it("is null when nobody offers more than one file, so a single is never called incomplete", () => {
    expect(expectedFileCount([1, 1, 1])).toBeNull();
    expect(expectedFileCount([])).toBeNull();
  });
});

describe("isIncomplete", () => {
  it("flags a folder well short of the expected count", () => {
    expect(isIncomplete(4, 11)).toBe(true);
    expect(isIncomplete(1, 7)).toBe(true);
  });

  it("leaves a folder that is one short, or has no reference", () => {
    expect(isIncomplete(10, 11)).toBe(false);
    expect(isIncomplete(1, null)).toBe(false);
    // Two files against an expected two is a single or a one-track rip, not a missing disk.
    expect(isIncomplete(2, 2)).toBe(false);
  });
});

describe("isContested", () => {
  it("flags a top candidate that is short of tracks a lower tier holds", () => {
    // 1 file against peers offering 7, and a lower tier holds the 7.
    const top = row({ id: 1, quality_tier: "flac", file_count: 1 });
    const fuller = row({ id: 2, quality_tier: "mp3_320", file_count: 7 });
    expect(isContested(top, [top, fuller])).toBe(true);
  });

  it("does not flag a complete-looking top that a lower tier merely outnumbers", () => {
    // The 7-file FLAC is a maxi single against a 9-file CD single: nothing is missing, only more versions exist.
    // Flagging this held 16 of 29 releases on a real collection and left the bulk button with nothing to send.
    const top = row({ id: 1, quality_tier: "flac", file_count: 7 });
    expect(isContested(top, [top, row({ id: 2, quality_tier: "mp3_320", file_count: 9 })])).toBe(false);
  });

  it("does not flag the same tier one file apart, nor a lower tier with fewer files", () => {
    const top = row({ id: 1, quality_tier: "flac", file_count: 4 });
    expect(isContested(top, [top, row({ id: 2, quality_tier: "flac", file_count: 5 })])).toBe(false);
    expect(isContested(top, [top, row({ id: 2, quality_tier: "mp3_320", file_count: 4 })])).toBe(false);
  });

  it("does not flag a short folder when nobody offers a complete copy", () => {
    // Every peer has one file: a single, not a missing disk. No reference, no flag.
    const top = row({ id: 1, quality_tier: "flac", file_count: 1 });
    expect(isContested(top, [top, row({ id: 2, quality_tier: "mp3_320", file_count: 1 })])).toBe(false);
  });
});

describe("pickResolutionColumns", () => {
  const input = (id: number, tier: string, files: number, covered: string) => ({
    row: { id, quality_tier: tier, file_count: files },
    tracks: covered.split("").map((flag) => ({ covered: flag === "1" })),
  });

  it("drops a third column that only repeats an earlier folder's coverage", () => {
    const plan = [
      input(1, "wav", 1, "01000000"),
      input(2, "flac", 10, "11111111"),
      input(3, "flac", 10, "11111111"),
      input(4, "mp3_320", 8, "11111110"),
    ];
    const picked = pickResolutionColumns(plan);
    expect(picked.map((row) => row.row.id)).toEqual([1, 2, 4]);
  });
});

describe("coverTracklist", () => {
  const tracklist = [
    { position: "1", title: "Parisienne Girl" },
    { position: "2", title: "Summer's Ended" },
    { position: "3", title: "Shine On (Remastered)" },
  ];

  it("matches titles against peer file names with a number and the artist in front", () => {
    const covered = coverTracklist(tracklist, [
      { remoteFilename: "Music\\Incognito - Jazz Funk\\01 - Incognito - Jazz Funk - Parisienne Girl.flac" },
      { remoteFilename: "Music\\Incognito - Jazz Funk\\02. Summer's Ended.flac" },
    ]);
    expect(covered.map((track) => track.covered)).toEqual([true, true, false]);
  });

  it("does not give the album title the first file that merely contains it", () => {
    const covered = coverTracklist(
      [
        { position: "A1", title: "One Love" },
        { position: "A5", title: "Rose in the Dark" },
      ],
      [
        { remoteFilename: "Music\\Cleo Sol\\Cleo Sol - Rose in the Dark - 01 - One Love.flac" },
        { remoteFilename: "Music\\Cleo Sol\\Cleo Sol - Rose in the Dark - 05 - Rose in the Dark.flac" },
      ],
    );
    expect(covered.map((track) => track.remoteFilename)).toEqual([
      "Music\\Cleo Sol\\Cleo Sol - Rose in the Dark - 01 - One Love.flac",
      "Music\\Cleo Sol\\Cleo Sol - Rose in the Dark - 05 - Rose in the Dark.flac",
    ]);
  });

  it("still matches a title when the file only adds a short note", () => {
    const covered = coverTracklist([{ position: "1", title: "Title" }], [
      { remoteFilename: "Music\\X\\01 Artist - Title (Live).flac" },
    ]);
    expect(covered[0]?.covered).toBe(true);
  });

  it("ignores a reissue note Discogs appends to the title", () => {
    const covered = coverTracklist([{ position: "3", title: "Shine On (Remastered)" }], [
      { remoteFilename: "Music\\X\\03 Shine On.flac" },
    ]);
    expect(covered[0]?.covered).toBe(true);
  });

  it("matches when peers keep a mix name Discogs shortens or misspells", () => {
    const covered = coverTracklist(
      [
        { position: "A2", title: "Sun, Moon & 12 Stars (Guess Who Mix)" },
        { position: "B1", title: "Keep The Hidden Treasures (Tech-No Jaz Mix)" },
      ],
      [
        { remoteFilename: "02 - Glenn Underground - Sun, Moon & 12 Stars (Guess Who Mix).flac" },
        { remoteFilename: "03 - Glenn Underground - Keep The Hidden Treasures (Tech-No Jazz Mix).flac" },
      ],
    );
    expect(covered.map((track) => track.covered)).toEqual([true, true]);
  });

  it("drops headings, which are section titles rather than tracks", () => {
    expect(
      tracklistOf({
        id: 1,
        tracklist: [
          { type_: "heading", position: "", title: "Side A", duration: "" },
          { type_: "track", position: "A1", title: "One", duration: "3:00" },
        ],
      }),
    ).toEqual([{ position: "A1", title: "One" }]);
  });

  it("keeps an index entry's nested tracks, so a suite is not a lost tracklist", () => {
    expect(
      tracklistOf({
        id: 1,
        tracklist: [
          {
            type_: "index",
            position: "",
            title: "Suite",
            duration: "",
            sub_tracks: [
              { position: "1", title: "Part One" },
              { position: "2", title: "Part Two" },
            ],
          },
          { type_: "track", position: "B1", title: "Last", duration: "" },
        ],
      }),
    ).toEqual([
      { position: "1", title: "Part One" },
      { position: "2", title: "Part Two" },
      { position: "B1", title: "Last" },
    ]);
  });

  it("keeps an index entry that has no nested tracks as a track of its own", () => {
    expect(
      tracklistOf({
        id: 1,
        tracklist: [{ type_: "index", position: "1", title: "Continuous Mix", duration: "1:02:00" }],
      }),
    ).toEqual([{ position: "1", title: "Continuous Mix" }]);
  });
});

describe("readStoredTracklist", () => {
  it("tells an unfetched release from one with an empty tracklist", () => {
    expect(readStoredTracklist(null)).toBeNull();
    expect(readStoredTracklist("[]")).toEqual([]);
    expect(readStoredTracklist('[{"position":"1","title":"One"}]')).toEqual([{ position: "1", title: "One" }]);
    expect(readStoredTracklist("not json")).toBeNull();
  });
});

describe("recommendationForPlan", () => {
  const tracklist = [
    { position: "1", title: "One" },
    { position: "2", title: "Two" },
  ];

  it("cherry: no recommendation until at least one track is selected", () => {
    expect(
      recommendationForPlan(
        undefined,
        [],
        { picks: [], missing: [], candidateIds: [] },
        tracklist,
        DEFAULT_TIER_ORDER,
        null,
        false,
        "cherry",
        0,
      ),
    ).toBeNull();
  });

  it("cherry: recommends one folder when every selected track is in the same peer", () => {
    const tracks = [
      {
        position: "1",
        title: "One",
        options: [
          {
            rank: 1,
            candidateId: 7,
            username: "peer-a",
            tier: "flac" as const,
            verdict: "ok" as const,
            file: { id: 101, name: "01.flac", remoteFilename: "01.flac", size: 1, bitRate: null },
          },
        ],
      },
      {
        position: "2",
        title: "Two",
        options: [
          {
            rank: 1,
            candidateId: 7,
            username: "peer-a",
            tier: "flac" as const,
            verdict: "ok" as const,
            file: { id: 102, name: "02.flac", remoteFilename: "02.flac", size: 1, bitRate: null },
          },
        ],
      },
    ];
    const mix = planMixForPositions(tracks, DEFAULT_TIER_ORDER, new Set(["1", "2"]));
    const rec = recommendationForPlan(
      undefined,
      [],
      mix,
      tracklist,
      DEFAULT_TIER_ORDER,
      null,
      false,
      "cherry",
      2,
      [{ id: 7, folderName: "Album FLAC", tier: "flac" }],
    );
    expect(rec?.kind).toBe("folder");
    expect(rec?.candidateId).toBe(7);
    expect(rec?.summary).toContain("selected tracks");
  });

  it("cherry: partial when a selected track is missing on the network", () => {
    const tracks = [
      {
        position: "1",
        title: "One",
        options: [
          {
            rank: 1,
            candidateId: 1,
            username: "peer",
            tier: "mp3_320" as const,
            verdict: "ok" as const,
            file: { id: 1, name: "01.mp3", remoteFilename: "01.mp3", size: 1, bitRate: 320 },
          },
        ],
      },
      { position: "2", title: "Two", options: [] },
    ];
    const mix = planMixForPositions(tracks, DEFAULT_TIER_ORDER, new Set(["1", "2"]));
    const rec = recommendationForPlan(
      undefined,
      [],
      mix,
      tracklist,
      DEFAULT_TIER_ORDER,
      null,
      false,
      "cherry",
      2,
    );
    expect(rec?.kind).toBe("partial_mix");
    expect(rec?.summary).toContain("1 of 2 selected");
  });
});

describe("getResolution", () => {
  // Two candidates of one release: a single FLAC file, and a full MP3 album. The trade-off the modal exists for.
  const seed = (db: DatabaseSync, tracklist: string | null): void => {
    const now = "2026-11-07T12:00:00.000Z";
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at, tracklist) VALUES (?, 'CAT', 'Incognito', 'incognito', 'Jazz Funk', 'candidates_found', ?, ?, ?)",
    ).run(1, now, now, tracklist);
    db.prepare(
      "INSERT INTO searches (id, release_id, slskd_search_id, query, state, response_count, started_at) VALUES (1, 1, 'x', 'incognito jazz funk', 'completed', 2, ?)",
    ).run(now);
    const candidate = (id: number, peer: string, tier: string, files: number) => {
      db.prepare(
        `INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, check_verdict)
         VALUES (?, 1, 1, ?, ?, ?, 1000, ?, 1, 'strict', 'clean')`,
      ).run(id, peer, `Music\\\\${peer}`, files, tier);
      for (let index = 1; index <= files; index += 1) {
        db.prepare(
          "INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (?, ?, 1000, ?)",
        ).run(id, `Music\\\\${peer}\\\\0${index} Track ${index}.${tier === "flac" ? "flac" : "mp3"}`, tier === "flac" ? "flac" : "mp3");
      }
    };
    candidate(1, "single", "flac", 1);
    candidate(2, "album", "mp3_320", 4);
  };

  it("acquire rank puts the full album first and recommends that folder", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seed(db, JSON.stringify([1, 2, 3, 4].map((n) => ({ position: String(n), title: `Track ${n}` }))));

    const resolution = getResolution(db, 1);
    expect(resolution).not.toBeNull();
    expect(resolution?.candidates.map((candidate) => candidate.username)).toEqual(["album", "single"]);
    expect(resolution?.isContested).toBe(false);
    expect(resolution?.recommendation?.kind).toBe("folder");
    expect(resolution?.recommendation?.candidateId).toBe(2);
    expect(resolution?.candidates[0]?.coveredCount).toBe(4);
    expect(resolution?.candidates[1]?.coveredCount).toBe(1);
    expect(resolution?.tracklist).toHaveLength(4);
    expect(resolution?.trackPlans).toHaveLength(4);
  });

  it("recommends a full mix when contested and the top folder is short of tracks", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const tracklist = [
      { position: "A", title: "Fine Time" },
      { position: "B1", title: "Don't Do It" },
      { position: "B2", title: "Fine Line" },
    ];
    const now = "2026-11-10T12:00:00.000Z";
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at, tracklist) VALUES (1, 'CAT', 'New Order', 'new order', 'Fine Time', 'candidates_found', ?, ?, ?)",
    ).run(now, now, JSON.stringify(tracklist));
    db.prepare(
      "INSERT INTO searches (id, release_id, slskd_search_id, query, state, response_count, started_at) VALUES (1, 1, 'x', 'new order fine time', 'completed', 2, ?)",
    ).run(now);
    db.prepare(
      `INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, check_verdict)
       VALUES (1, 1, 1, 'happily', 'Music\\\\happily\\\\Fine Time', 1, 1000, 'flac', 1, 'strict', 'clean')`,
    ).run();
    db.prepare(
      `INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, check_verdict)
       VALUES (2, 1, 1, 'early', 'Music\\\\early', 2, 1000, 'other', 1, 'strict', 'clean')`,
    ).run();
    db.prepare(
      `INSERT INTO candidates (id, search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, check_verdict)
       VALUES (3, 1, 1, 'sekhu', 'Music\\\\sekhu', 4, 1000, 'mp3_320', 1, 'strict', 'clean')`,
    ).run();
    db.prepare("INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (1, '01 Fine Time.flac', 1000, 'flac')").run();
    for (const [index, title] of ["Don't Do It", "Fine Line"].entries()) {
      db.prepare("INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (2, ?, 1000, 'mp3')").run(
        `0${index + 2} ${title}.mp3`,
      );
    }
    for (let index = 1; index <= 4; index += 1) {
      db.prepare("INSERT INTO candidate_files (candidate_id, remote_filename, size, extension) VALUES (3, ?, 1000, 'mp3')").run(
        `0${index} Unrelated Compilation Track ${index}.mp3`,
      );
    }

    const resolution = getResolution(db, 1);
    expect(resolution?.isContested).toBe(true);
    expect(resolution?.mix?.missing).toEqual([]);
    expect(resolution?.recommendation?.kind).toBe("full_mix");
    expect(resolution?.recommendation?.summary).toContain("no single folder");
  });

  it("gives the plan one pick per track and no mix without a tracklist", () => {
    const withList = new DatabaseSync(":memory:");
    createSchema(withList);
    seed(withList, JSON.stringify([1, 2, 3, 4].map((n) => ({ position: String(n), title: `Track ${n}` }))));
    const resolution = getResolution(withList, 1);
    // The FLAC single holds one track, the MP3 album all four: the plan fills the other three from the album.
    expect(resolution?.mix?.picks).toHaveLength(4);
    expect(new Set(resolution?.mix?.picks.map((pick) => pick.candidateId)).size).toBe(2);
    expect(resolution?.mix?.missing).toEqual([]);

    const withoutList = new DatabaseSync(":memory:");
    createSchema(withoutList);
    seed(withoutList, null);
    expect(getResolution(withoutList, 1)?.mix).toBeNull();
  });

  it("reports each track's own bitrate and file, so two folders of one tier can be told apart", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seed(db, JSON.stringify([{ position: "1", title: "Track 1" }]));
    db.prepare(
      "UPDATE candidate_files SET bit_rate = 320 WHERE candidate_id = 2",
    ).run();

    const candidate = getResolution(db, 1)?.candidates[1];
    expect(candidate?.tracks[0]?.covered).toBe(true);
    expect(candidate?.tracks[0]?.file?.bitRate).toBe(320);
    expect(candidate?.files[0]?.name).toBe("01 Track 1.mp3");
  });

  it("reports no tracklist and no contested choice on a release with a single source", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    seed(db, null);
    db.prepare("DELETE FROM candidate_files WHERE candidate_id = 2").run();
    db.prepare("DELETE FROM candidates WHERE id = 2").run();

    const resolution = getResolution(db, 1);
    expect(resolution?.tracklist).toBeNull();
    expect(resolution?.candidates[0]?.tracks).toEqual([]);
    expect(resolution?.candidates[0]?.coveredCount).toBeNull();
    expect(resolution?.isContested).toBe(false);
  });

  it("is null for a release that does not exist", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    expect(getResolution(db, 999)).toBeNull();
  });
});

describe("the list flag and the dialog agree", () => {
  // The list decides the flag in one query for a whole page; the dialog decides it per release. They must not
  // drift, or a row shows a Download button that sends the very folder the dialog would have questioned.
  it("flags the same releases as getResolution().isContested", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const now = "2026-11-07T12:00:00.000Z";
    const seedRelease = (releaseId: number, candidates: { tier: string; files: number }[]) => {
      db.prepare(
        "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at) VALUES (?, 'CAT', 'Artist', 'artist', 'Album', 'candidates_found', ?, ?)",
      ).run(releaseId, now, now);
      db.prepare(
        "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at) VALUES (?, 'x', 'artist album', 'completed', ?, ?)",
      ).run(releaseId, candidates.length, now);
      const searchId = (db.prepare("SELECT MAX(id) AS id FROM searches").get() as { id: number }).id;
      candidates.forEach((candidate, index) => {
        db.prepare(
          `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, check_verdict)
           VALUES (?, ?, ?, ?, ?, 1000, ?, 1, 'strict', 'clean')`,
        ).run(searchId, releaseId, `peer-${index}`, `Music\\\\${index}`, candidate.files, candidate.tier);
      });
    };

    // Contested: FLAC single against a full MP3 album.
    seedRelease(1, [
      { tier: "flac", files: 1 },
      { tier: "mp3_320", files: 8 },
    ]);
    // Not contested: same tier, one file apart.
    seedRelease(2, [
      { tier: "flac", files: 4 },
      { tier: "flac", files: 5 },
    ]);
    // Not contested: the lower tier holds fewer files too.
    seedRelease(3, [
      { tier: "flac", files: 8 },
      { tier: "mp3_320", files: 3 },
    ]);
    // Not contested: the FLAC is complete, the MP3 simply carries two more versions of the same tracks.
    seedRelease(4, [
      { tier: "flac", files: 7 },
      { tier: "mp3_320", files: 9 },
    ]);

    const page = listReleases(db, { status: "candidates_found", limit: 50, offset: 0 }, new Map());
    const flagged = page.items.filter((item) => item.hasContestedCandidates).map((item) => item.releaseId);
    const fromDialog = page.items
      .filter((item) => getResolution(db, item.releaseId)?.isContested === true)
      .map((item) => item.releaseId);

    expect(flagged).toEqual(fromDialog);
    expect(flagged).toEqual([1]);
  });

  // The peer median counts what the other peers share, not what the release holds. A peer offering the 12" of a 7"
  // adds its acapella to the median, which made a complete 2-track single look one file short and opened a dialog
  // offering a lower quality copy that holds nothing more. The stored Discogs tracklist is the real answer.
  it("judges completeness against the release's own track count, not a peer's longer edition", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const now = "2026-11-07T12:00:00.000Z";
    db.prepare(
      "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, created_at, updated_at) VALUES (1, 'CAT', 'Artist', 'artist', 'Album', 'candidates_found', ?, ?)",
    ).run(now, now);
    db.prepare(
      "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at) VALUES (1, 'x', 'artist album', 'completed', 2, ?)",
    ).run(now);
    // Three peers: the 320 folder is the 7" (2 tracks), the MP3 folders are the 12" with the acapella (3 files).
    for (const [index, candidate] of [
      { tier: "mp3_320", files: 2 },
      { tier: "mp3_low", files: 3 },
      { tier: "mp3_low", files: 3 },
    ].entries()) {
      db.prepare(
        `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, check_verdict)
         VALUES (1, 1, ?, ?, ?, 1000, ?, 1, 'strict', 'clean')`,
      ).run(`peer-${index}`, `Music\\\\${index}`, candidate.files, candidate.tier);
    }

    // Without a tracklist the median is 3 and the 2-file copy looks short: the old behaviour, still the fallback.
    expect(getResolution(db, 1)?.isContested).toBe(true);
    expect(listReleases(db, { status: "candidates_found", limit: 50, offset: 0 }, new Map()).items[0]?.hasContestedCandidates).toBe(true);

    // With the release's own two tracks, the 320 folder is complete: no dialog, and the bulk send takes it.
    db.prepare("UPDATE releases SET tracklist = ? WHERE release_id = 1").run(
      JSON.stringify([
        { position: "A", title: "Happiness Is Just Around The Bend" },
        { position: "B", title: "Happiness Is Dub Around The Bend" },
      ]),
    );
    expect(getResolution(db, 1)?.isContested).toBe(false);
    const page = listReleases(db, { status: "candidates_found", limit: 50, offset: 0 }, new Map());
    expect(page.items[0]?.hasContestedCandidates).toBe(false);
    expect(page.missingTracklists).toEqual([]);
  });

  // The route only learns it needs a tracklist from this list, so a flagged release without one must be reported.
  it("reports the flagged releases whose tracklist would settle them", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    const now = "2026-11-07T12:00:00.000Z";
    const seedRelease = (releaseId: number, tracklist: string | null) => {
      db.prepare(
        "INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, tracklist, created_at, updated_at) VALUES (?, 'CAT', 'Artist', 'artist', 'Album', 'candidates_found', ?, ?, ?)",
      ).run(releaseId, tracklist, now, now);
      db.prepare(
        "INSERT INTO searches (release_id, slskd_search_id, query, state, response_count, started_at) VALUES (?, 'x', 'artist album', 'completed', 2, ?)",
      ).run(releaseId, now);
      for (const [index, candidate] of [
        { tier: "flac", files: 1 },
        { tier: "mp3_320", files: 8 },
      ].entries()) {
        db.prepare(
          `INSERT INTO candidates (search_id, release_id, peer_username, directory, file_count, total_bytes, quality_tier, score, match_strength, check_verdict)
           VALUES ((SELECT id FROM searches WHERE release_id = ?), ?, ?, 'Music', ?, 1000, ?, 1, 'strict', 'clean')`,
        ).run(releaseId, releaseId, `peer-${index}`, candidate.files, candidate.tier);
      }
    };
    seedRelease(1, null);
    seedRelease(2, JSON.stringify(Array.from({ length: 8 }, (_, n) => ({ position: String(n + 1), title: `Track ${n + 1}` }))));

    const page = listReleases(db, { status: "candidates_found", limit: 50, offset: 0 }, new Map());
    // Release 2 is flagged either way: one file against eight real tracks. Release 1 needs its tracklist first.
    expect(page.items.filter((item) => item.hasContestedCandidates).map((item) => item.releaseId)).toEqual([1, 2]);
    expect(page.missingTracklists).toEqual([1]);
  });
});
