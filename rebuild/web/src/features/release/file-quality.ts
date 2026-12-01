import type { SourceFileDto } from "@/shared/ipc";

const LOSSLESS = new Set(["flac", "wav", "aif", "aiff", "alac"]);

/**
 * What one file is, as the tracklist says it: `FLAC 16/44`, `MP3 320`, or just the extension when the peer sent no
 * detail. The folder's tier is a summary; this is the file the plan would take.
 */
export const fileQuality = (file: SourceFileDto | null | undefined): string => {
  if (!file) {
    return "—";
  }
  const extension = file.extension.trim().toUpperCase();
  if (extension === "") {
    return "—";
  }
  if (LOSSLESS.has(extension.toLowerCase())) {
    if (file.bitDepth !== null && file.sampleRate !== null) {
      return `${extension} ${String(file.bitDepth)}/${String(Math.round(file.sampleRate / 1000))}`;
    }
    return extension;
  }
  // slskd reports a lossy file's bitrate in kbps, not bits per second.
  if (file.bitRate !== null) {
    return `${extension} ${String(Math.round(file.bitRate))}`;
  }
  return extension;
};
