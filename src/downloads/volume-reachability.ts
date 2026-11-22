import { readdir } from "node:fs/promises";
import { dirname } from "node:path";

import { defaultFreeSpace, type FreeSpaceReader } from "./disk-guard.ts";
import { DownloadError } from "./queue-downloads.ts";

export type VolumePathId = "downloads" | "incomplete" | "library";

export type VolumePath = {
  id: VolumePathId;
  label: string;
  path: string;
  reachable: boolean;
};

export type VolumePaths = {
  downloadsDir: string;
  incompleteDir?: string;
  libraryDir: string;
};

export type VolumeReachabilityReport = {
  paths: VolumePath[];
  ok: boolean;
  // Paths this process may not read. Not an outage: another process can hold the rights and be writing fine, so
  // these never fail the report. Surfaced only so Diagnostics can explain a permission oddity.
  denials?: VolumeDiagnostic[];
};

export type VolumeDiagnostic = { id: VolumePathId; path: string; failure: "denied" };

const PATH_SPECS: readonly { id: VolumePathId; label: string; key: keyof VolumePaths }[] = [
  { id: "downloads", label: "Downloads", key: "downloadsDir" },
  { id: "incomplete", label: "Incomplete", key: "incompleteDir" },
  { id: "library", label: "Library", key: "libraryDir" },
];

const canStat = (read: FreeSpaceReader, path: string): boolean => read(path) !== null;

// statfs answers "is the filesystem registered", not "can this process read it". An SMB share whose session
// dropped still stats fine while every readdir returns EPERM: the app showed 423 GB free and a healthy status
// bar while every folder read failed. So a path only counts as reachable when it can actually be listed.
//
// Asynchronous on purpose: this runs on the poll tick and on Settings, against a share that may have gone slow, and
// a synchronous readdir there parks the event loop for as long as the share takes to answer.
export type FolderLister = (path: string) => Promise<ListResult>;

// Why a listing failed, because the two cases need opposite handling:
//  - "denied" is EPERM/EACCES. It means *this process* may not look, which says nothing about the share: a
//    terminal, a GUI app and a headless server can have different TCC and POSIX rights on the same mount. Every
//    process I could spawn denied it while the folder was demonstrably fine. It must never pause downloads or
//    ask for a remount, so it is diagnostic only.
//  - "unreadable" is everything else: the share is gone (ENOENT, EIO, ESTALE, a timeout). That is a real outage.
export type ListFailure = "denied" | "unreadable";

export type ListResult = { ok: true } | { ok: false; failure: ListFailure };

const listErrorCode = (error: unknown): string =>
  typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";

const realListerDetailed: FolderLister = async (path) => {
  try {
    await readdir(path);
    return { ok: true };
  } catch (error) {
    const code = listErrorCode(error);
    return { ok: false, failure: code === "EPERM" || code === "EACCES" ? "denied" : "unreadable" };
  }
};

// The library folder is created on the first finished album, so a missing one is normal and says nothing about the
// volume. Its parent is what has to be readable. A denial on either is still only a denial.
const resolvePath = async (
  read: FreeSpaceReader,
  id: VolumePathId,
  path: string,
  list: FolderLister,
): Promise<ListResult> => {
  if (path === "") return { ok: true };
  const direct = await list(path);
  if (direct.ok) return direct;
  if (id !== "library") return direct;
  const parent = dirname(path);
  if (parent === path) return direct;
  // A library that does not exist yet on a volume that is there is fine; the volume is what matters.
  if (direct.failure === "unreadable" && canStat(read, parent)) return { ok: true };
  return list(parent);
};

export type ReachabilityOptions = {
  // Probe with a real readdir instead of trusting statfs. statfs alone said "healthy" about an SMB share that
  // answered EPERM to every readdir: the app showed 423 GB free while every folder read failed. Off by default
  // because it costs a filesystem call per path; the poll tick and Settings turn it on.
  probeReadable?: boolean;
  // Injected listing, for tests.
  list?: FolderLister;
  // The caller supplies the free-space reader AND drives reachability through it (a test simulating an outage).
  // Such a caller's answer wins: probing the real disk would contradict the simulation it is driving.
  honourInjectedReader?: boolean;
};

const statLister = (read: FreeSpaceReader): FolderLister => async (path) =>
  canStat(read, path) ? { ok: true } : { ok: false, failure: "unreadable" };

// The decision, in one place so the rule is auditable:
//  - listed                         → reachable
//  - refused because this process   → NOT evidence of an outage. Another process (the GUI app this server runs
//    may not read it (EPERM/EACCES)    inside, or the user's own Finder) can have the right and be writing fine.
//                                     Reported as reachable, with the denial kept as a diagnostic.
//  - any other failure              → unreadable, a real outage.
const reachableFrom = (result: ListResult): boolean => result.ok || result.failure === "denied";

export const readVolumeReachability = async (
  dirs: VolumePaths,
  read: FreeSpaceReader = defaultFreeSpace,
  options: ReachabilityOptions = {},
): Promise<VolumeReachabilityReport> => {
  // Three answers, in order: an explicit lister, then the real filesystem when the caller asked for the probe,
  // then the injected reader. The probe is skipped when the caller drove reachability through its own reader, so
  // a test that says "the volume is down" is not overruled by a readdir of a directory that still exists.
  const probe = options.probeReadable === true && options.honourInjectedReader !== true;
  const list: FolderLister = options.list ?? (probe ? realListerDetailed : statLister(read));
  const paths: VolumePath[] = [];
  const denials: VolumeDiagnostic[] = [];
  for (const spec of PATH_SPECS) {
    const path = (dirs[spec.key] ?? "").trim();
    if (spec.id === "incomplete" && path === "") continue;
    const result = await resolvePath(read, spec.id, path, list);
    if (!result.ok && result.failure === "denied" && path !== "") {
      // Kept for the diagnostics screen. Deliberately not an outage.
      denials.push({ id: spec.id, path, failure: "denied" });
    }
    paths.push({
      id: spec.id,
      label: spec.label,
      path,
      reachable: result.ok || result.failure === "denied",
    });
  }
  const report: VolumeReachabilityReport = { paths, ok: paths.every((entry) => entry.reachable) };
  return denials.length === 0 ? report : { ...report, denials };
};

export const volumeOutageMessage = (report: VolumeReachabilityReport): string => {
  const names = report.paths.filter((entry) => !entry.reachable).map((entry) => entry.label.toLowerCase());
  if (names.length === 0) return "A library or download folder could not be read.";
  const list =
    names.length === 1
      ? names[0]
      : names.length === 2
        ? `${names[0]} and ${names[1]}`
        : `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
  return (
    `Paused: the ${list} folder could not be read. The volume is unmounted, a network share dropped, or the app ` +
    "lost permission to it. Reconnect it or fix the path in Settings; downloads resume on their own."
  );
};

export const requireReachableVolumes = async (
  dirs: VolumePaths,
  read?: FreeSpaceReader,
  options: ReachabilityOptions = {},
): Promise<void> => {
  const report = await readVolumeReachability(dirs, read, options);
  if (report.ok) return;
  throw new DownloadError(volumeOutageMessage(report), 503);
};
