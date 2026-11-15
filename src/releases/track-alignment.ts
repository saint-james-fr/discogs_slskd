import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { DOWNLOAD_STATE, type DownloadState } from "../db/schema.ts";
import { coverTracklist, type TracklistEntry } from "../discogs/tracklist.ts";
import { readStoredTracklist } from "../discogs/tracklist-cache.ts";
import { defaultPathExists, type PathExists } from "../downloads/disk-guard.ts";
import { albumTrackCoverage, type AlbumTrackCoverage } from "../library/album-coverage.ts";
import { gapQueuePlanOf, type GapSourceOption } from "./gap-queue.ts";
import type { QualityTier } from "../search/audio.ts";
import { loadMatchSettings } from "../settings/match-settings.ts";
import { incompleteAlbumReleaseIds } from "./incomplete-album.ts";

type AlignmentCandidateFile = {
  id: number;
  remoteFilename: string;
};

type AlignmentCandidate = {
  username: string;
  missingFileIds: number[];
  files: AlignmentCandidateFile[];
};

type AlignmentDownload = {
  state: DownloadState;
  peerUsername: string;
  name: string;
};

export type TrackAlignmentKind = "in_library" | "acquisition_gap" | "skipped" | "stale_index";

export type TrackAlignmentRow = {
  position: string;
  title: string;
  kind: TrackAlignmentKind;
  libraryFile: string | null;
  downloadState: DownloadState | null;
  peerUsername: string | null;
  sourceFileId: number | null;
  sourceTier: string | null;
  sourceBelowFloor: boolean;
  bitRate: number | null;
  sourceOptions: GapSourceOption[];
  sourceOptionTotal: number;
};

export type ReleaseTrackSpine = {
  coverage: AlbumTrackCoverage | null;
  rows: TrackAlignmentRow[];
  incompleteActive: boolean;
  canOptIn: boolean;
  canDismiss: boolean;
  libraryIndexDrift: boolean;
  queueableGaps: number;
  belowFloorAny: boolean;
  missingOnNetwork: number;
  tierOrder: QualityTier[];
  floorTier: QualityTier | null;
};

const parseWantedPositions = (value: string | null): string[] | null => {
  if (value === null) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed) || !parsed.every((entry) => typeof entry === "string")) return null;
    return parsed;
  } catch {
    return null;
  }
};

const fileBaseName = (path: string): string =>
  path.split(/[\\/]/).filter((part) => part !== "").pop() ?? path;

const downloadStateForFile = (
  remoteFilename: string,
  downloads: readonly AlignmentDownload[],
): { state: DownloadState; peerUsername: string } | null => {
  const want = fileBaseName(remoteFilename);
  const active = new Set<string>([
    DOWNLOAD_STATE.queued,
    DOWNLOAD_STATE.downloading,
    DOWNLOAD_STATE.completed,
    DOWNLOAD_STATE.failed,
  ]);
  for (const row of downloads) {
    if (!active.has(row.state)) continue;
    if (fileBaseName(row.name) !== want) continue;
    return { state: row.state, peerUsername: row.peerUsername };
  }
  return null;
};

// One Discogs row per track: what is on disk, what is in flight, and who could still supply a gap.
// `exists` is the cached check. This runs on the release panel request and asks about every stored file, so an
// uncached stat per file is what made opening a release hang while the share was wedged.
export const releaseTrackSpineOf = (
  db: DatabaseSync,
  releaseId: number,
  candidates: readonly AlignmentCandidate[],
  downloads: readonly AlignmentDownload[],
  exists: PathExists = defaultPathExists,
): ReleaseTrackSpine => {
  const meta = db
    .prepare(
      `SELECT status, tracklist, partial_mix_at, incomplete_album_dismissed_at, partial_mix_wanted_positions
       FROM releases WHERE release_id = ?`,
    )
    .get(releaseId) as
    | {
        status: string;
        tracklist: string | null;
        partial_mix_at: string | null;
        incomplete_album_dismissed_at: string | null;
        partial_mix_wanted_positions: string | null;
      }
    | undefined;

  const coverage = albumTrackCoverage(db, releaseId);
  const tracklist = readStoredTracklist(meta?.tracklist ?? null);
  const libraryPaths = (
    db.prepare("SELECT path FROM library_files WHERE release_id = ? ORDER BY path").all(releaseId) as { path: string }[]
  ).map((row) => row.path);

  let libraryIndexDrift = false;
  for (const path of libraryPaths) {
    if (!exists(path)) {
      libraryIndexDrift = true;
      break;
    }
  }

  const incompleteActive = incompleteAlbumReleaseIds(db).includes(releaseId);
  const dismissed = meta?.incomplete_album_dismissed_at !== null;
  const wantedExplicit = parseWantedPositions(meta?.partial_mix_wanted_positions ?? null);
  const wantedSet =
    wantedExplicit !== null
      ? new Set(wantedExplicit)
      : tracklist !== null
        ? new Set(tracklist.map((entry) => entry.position))
        : null;

  const libraryCovered = coverTracklist(
    tracklist ?? [],
    libraryPaths.map((path) => ({ remoteFilename: path })),
  );
  const coveredByPosition = new Map(
    libraryCovered.map((track) => [track.position, track.remoteFilename as string | null]),
  );

  const gapPlan = gapQueuePlanOf(db, releaseId);
  const pickOf = new Map(gapPlan?.picks.map((pick) => [pick.position, pick]) ?? []);
  const optionsOf = gapPlan?.optionsByPosition ?? {};
  const optionTotalsOf = gapPlan?.optionTotalsByPosition ?? {};
  const { tierOrder, floorTier } = loadMatchSettings(db);

  const emptyRowExtras = { sourceOptions: [] as GapSourceOption[], sourceOptionTotal: 0 };

  const rows: TrackAlignmentRow[] = [];
  if (tracklist === null || tracklist.length === 0) {
    return {
      coverage,
      rows,
      incompleteActive,
      canOptIn: false,
      canDismiss: incompleteActive,
      libraryIndexDrift,
      queueableGaps: 0,
      belowFloorAny: false,
      missingOnNetwork: 0,
      tierOrder,
      floorTier,
    };
  }

  const uncoveredCount = libraryCovered.filter((track) => !track.covered).length;
  const canOptIn =
    meta?.status === "downloaded" &&
    !dismissed &&
    !incompleteActive &&
    uncoveredCount > 0 &&
    meta.partial_mix_at === null;

  for (const entry of tracklist) {
    // What is on disc is on disc, wanted or not: a hunt that narrows the wanted set to the gaps
    // must not relabel a filed track "Skipped". Only an uncovered, unwanted track is skipped.
    const libMatch = coveredByPosition.get(entry.position) ?? null;
    const wanted = wantedSet === null || wantedSet.has(entry.position);
    if (!wanted && libMatch === null) {
      rows.push({
        position: entry.position,
        title: entry.title,
        kind: "skipped",
        libraryFile: null,
        downloadState: null,
        peerUsername: null,
        sourceFileId: null,
        sourceTier: null,
        sourceBelowFloor: false,
        bitRate: null,
        ...emptyRowExtras,
      });
      continue;
    }

    if (libMatch !== null) {
      const onDisk = exists(libMatch);
      rows.push({
        position: entry.position,
        title: entry.title,
        kind: onDisk ? "in_library" : "stale_index",
        libraryFile: basename(libMatch),
        downloadState: null,
        peerUsername: null,
        sourceFileId: null,
        sourceTier: null,
        sourceBelowFloor: false,
        bitRate: null,
        ...emptyRowExtras,
      });
      continue;
    }

    const pick = pickOf.get(entry.position);
    let downloadState: DownloadState | null = null;
    let downloadPeer: string | null = null;
    if (pick !== undefined) {
      const dl = downloadStateForFile(
        candidates.flatMap((c) => c.files).find((f) => f.id === pick.fileId)?.remoteFilename ?? "",
        downloads,
      );
      if (dl !== null) {
        downloadState = dl.state;
        downloadPeer = dl.peerUsername;
      }
    }

    const positionOptions = optionsOf[entry.position] ?? [];
    rows.push({
      position: entry.position,
      title: entry.title,
      kind: "acquisition_gap",
      libraryFile: null,
      downloadState,
      peerUsername: pick?.username ?? downloadPeer,
      sourceFileId: pick?.fileId ?? null,
      sourceTier: pick?.tier ?? null,
      sourceBelowFloor: pick?.belowFloor ?? false,
      bitRate: pick?.bitRate ?? null,
      sourceOptions: positionOptions,
      sourceOptionTotal: optionTotalsOf[entry.position] ?? positionOptions.length,
    });
  }

  return {
    coverage,
    rows,
    incompleteActive,
    canOptIn,
    canDismiss: incompleteActive && !dismissed,
    libraryIndexDrift,
    queueableGaps: gapPlan?.picks.length ?? 0,
    belowFloorAny: gapPlan?.belowFloorAny ?? false,
    missingOnNetwork: gapPlan?.missingOnNetwork.length ?? 0,
    tierOrder,
    floorTier,
  };
};
