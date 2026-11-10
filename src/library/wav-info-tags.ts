import { readFileSync, writeFileSync } from "node:fs";
import wavefile from "wavefile";

import { isTagEmpty, type LogicalTagPatch } from "./tag-patch.ts";

const { WaveFile } = wavefile;

type WavInfoField = "INAM" | "IART" | "IPRD" | "IGNR" | "ICMT" | "ICRD";

const WAV_TAG_MAP: { key: keyof LogicalTagPatch; tag: WavInfoField; asYear?: boolean }[] = [
  { key: "title", tag: "INAM" },
  { key: "artist", tag: "IART" },
  { key: "album", tag: "IPRD" },
  { key: "genre", tag: "IGNR" },
  { key: "comment", tag: "ICMT" },
  { key: "year", tag: "ICRD", asYear: true },
];

// Rekordbox reads RIFF LIST/INFO on WAV, not ID3. wavefile writes INFO only — no id3 chunk.
export const writeWavInfoFillEmpty = (path: string, patch: LogicalTagPatch): boolean => {
  const bytes = readFileSync(path);
  const wav = new WaveFile(bytes);
  let changed = false;

  for (const { key, tag, asYear } of WAV_TAG_MAP) {
    const raw = patch[key];
    if (raw === undefined) continue;
    const value = asYear ? (typeof raw === "number" ? String(raw) : undefined) : String(raw);
    if (value === undefined || value.trim() === "") continue;
    const current = wav.getTag(tag) as string | null;
    if (!isTagEmpty(current ?? undefined)) continue;
    wav.setTag(tag, value);
    changed = true;
  }

  if (!changed) return false;
  writeFileSync(path, wav.toBuffer());
  return true;
};
