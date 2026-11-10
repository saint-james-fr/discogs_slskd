import { foldText } from "../import/normalize.ts";
import type { SlskdFile, SlskdSearchResponse } from "../slskd/types.ts";
import { classifyAudio, extensionOf, QUALITY_TIERS, type QualityTier } from "./audio.ts";
import { checkCandidate, type CandidateCheck } from "./transcode-check.ts";

export type CandidateFileDraft = {
  remoteFilename: string;
  size: number;
  extension: string;
  bitRate: number | null;
  bitDepth: number | null;
  sampleRate: number | null;
  length: number | null;
  tier: QualityTier;
};

// One candidate is one folder on one peer. An album is a folder, not a file.
export type CandidateDraft = {
  username: string;
  directory: string;
  files: CandidateFileDraft[];
  fileCount: number;
  totalBytes: number;
  tier: QualityTier;
  // Size against claimed quality. Suspect candidates rank below the rest.
  check: CandidateCheck;
  uploadSpeed: number;
  hasFreeUploadSlot: boolean;
  queueLength: number;
  // Folded folder path, used for matching. A title named after the album would otherwise match a single-track
  // folder, which is why the folder alone decides the artist; see fileNameText for the title half.
  folderText: string;
  // Folded names of the files in the folder, without their paths. A peer files the album under the artist and puts
  // the track in the file name, so the title is often only here ("01 where is my sunshine.mp3"). Never used for the
  // artist: a folder named after the artist is what identifies the release, a file name says the artist on every rip.
  fileNameText: string;
};

const splitPath = (filename: string): { directory: string; baseName: string } => {
  const parts = filename.split(/[\\/]/);
  const baseName = parts.pop() ?? "";
  return { directory: parts.join("\\"), baseName };
};

// The file names of a folder, folded and joined. This is where the track title usually lives.
const fileNameTextOf = (files: readonly CandidateFileDraft[]): string =>
  foldText(files.map((file) => splitPath(file.remoteFilename).baseName).join(" "));

// The tier that most audio files share. Ties go to the better tier.
const dominantTier = (tiers: QualityTier[]): QualityTier => {
  const counts = new Map<QualityTier, number>();
  for (const tier of tiers) {
    counts.set(tier, (counts.get(tier) ?? 0) + 1);
  }
  let best: QualityTier = tiers[0] ?? "other";
  for (const [tier, count] of counts) {
    const bestCount = counts.get(best) ?? 0;
    if (count > bestCount || (count === bestCount && QUALITY_TIERS[tier] < QUALITY_TIERS[best])) {
      best = tier;
    }
  }
  return best;
};

// slskd omits null fields from some JSON responses, so optional values are normalized to null here.
const toFileDraft = (file: SlskdFile, tier: QualityTier): CandidateFileDraft => ({
  remoteFilename: file.filename,
  size: file.size,
  // slskd often sends an empty extension, so store the one derived from the file name.
  extension: extensionOf(file),
  bitRate: file.bitRate ?? null,
  bitDepth: file.bitDepth ?? null,
  sampleRate: file.sampleRate ?? null,
  length: file.length ?? null,
  tier,
});

export const buildCandidates = (responses: SlskdSearchResponse[]): CandidateDraft[] => {
  const drafts: CandidateDraft[] = [];

  for (const response of responses) {
    const byDirectory = new Map<string, CandidateFileDraft[]>();

    for (const file of response.files) {
      // Locked files cannot be downloaded, so they never make a candidate.
      if (file.isLocked) continue;
      const tier = classifyAudio(file);
      if (tier === null) continue;
      const { directory } = splitPath(file.filename);
      const files = byDirectory.get(directory) ?? [];
      files.push(toFileDraft(file, tier));
      byDirectory.set(directory, files);
    }

    for (const [directory, files] of byDirectory) {
      drafts.push({
        username: response.username,
        directory,
        files,
        fileCount: files.length,
        totalBytes: files.reduce((sum, file) => sum + file.size, 0),
        tier: dominantTier(files.map((file) => file.tier)),
        check: checkCandidate(files),
        uploadSpeed: response.uploadSpeed ?? 0,
        hasFreeUploadSlot: response.hasFreeUploadSlot === true,
        queueLength: response.queueLength ?? 0,
        folderText: foldText(directory),
        fileNameText: fileNameTextOf(files),
      });
    }
  }

  return drafts;
};

// One candidate per file. A track lives in a file, so matching a track against a folder name would find the album
// and not the song. The folder is kept for the download, and its name is matched too, because peers often put only
// the track title in the file name ("01 Radioactivity.flac") and leave the artist to the folder.
export const buildTrackCandidates = (responses: SlskdSearchResponse[]): CandidateDraft[] => {
  const drafts: CandidateDraft[] = [];

  for (const response of responses) {
    for (const file of response.files) {
      if (file.isLocked) continue;
      const tier = classifyAudio(file);
      if (tier === null) continue;
      const { directory, baseName } = splitPath(file.filename);
      const draft = toFileDraft(file, tier);
      drafts.push({
        username: response.username,
        directory,
        files: [draft],
        fileCount: 1,
        totalBytes: draft.size,
        tier,
        check: checkCandidate([draft]),
        uploadSpeed: response.uploadSpeed ?? 0,
        hasFreeUploadSlot: response.hasFreeUploadSlot === true,
        queueLength: response.queueLength ?? 0,
        folderText: foldText(`${directory} ${baseName}`),
        // A track candidate is one file, so both halves say the same thing.
        fileNameText: foldText(baseName),
      });
    }
  }

  return drafts;
};
