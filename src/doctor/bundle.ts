import { DatabaseSync } from "node:sqlite";

import type { DoctorReport } from "./report.ts";
import { logActivity, recentActivity, recentErrors } from "../monitor/activity-log.ts";

// The bundle someone attaches to an email: the report, the recent log, and the shape of the database. Built on the
// server because the browser cannot read app.db, and because the zip must be reproducible from a bug report.
//
// No zip dependency: a stored (uncompressed) zip is a simple container, and deflate would need a library for a file
// that is a few hundred kilobytes of JSON. Every entry is UTF-8 text.
//
// Deliberately absent: secrets. The API key and the Soulseek password never enter the bundle, and the report carries
// only paths and counts. A file the user emails to a stranger must not contain credentials.

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

type Entry = { name: string; data: Uint8Array };

// Stored zip: local header + data per entry, then a central directory, then the end record.
export const buildZip = (entries: Entry[]): Buffer => {
  const encoder = new TextEncoder();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);
    // Fixed timestamp (1980-01-01): the same inputs must produce the same bytes, so two runs are diffable.
    const dosTime = 0;
    const dosDate = (0 << 9) | (1 << 5) | 1;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(Buffer.from(local), Buffer.from(name), Buffer.from(data));

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.from(central), Buffer.from(name));

    offset += local.length + name.length + data.length;
  }

  const centralBytes = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBytes, end]);
};

export type BundleInput = {
  report: DoctorReport;
  db: DatabaseSync;
  // Everything the user typed into the form, so the report is attached to a real description.
  note: string;
};

const encoder = new TextEncoder();
// How many log lines travel with a report. Enough to tell the story around a failure, small enough to email.
const ACTIVITY_LINES = 300;

export const buildDoctorBundle = (input: BundleInput): { filename: string; bytes: Buffer } => {
  const { report, db } = input;
  const errors = recentErrors(db, new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(), 200);
  // The full log, not just the errors: a report that says "it stopped at 14:02" is far easier to act on when the
  // lines either side are attached. Newest first, capped so the zip stays emailable.
  const activity = recentActivity(db, ACTIVITY_LINES);

  const readme = [
    "darksoulseek diagnostics",
    "",
    `Generated: ${report.generatedAt}`,
    `App version: ${report.appVersion}`,
    `Overall: ${report.overall}`,
    "",
    "Files:",
    "  report.json  - every check, with the numbers it was based on",
    "  report.md    - the same thing, readable",
    "  errors.json  - errors recorded in the last 24 hours",
    `  activity.json - the last ${ACTIVITY_LINES} log lines, including ordinary ones`,
    "  note.txt     - what the sender wrote",
    "",
    "No credentials are included: no API key, no password, no token.",
  ].join("\n");

  const markdown = [
    `# darksoulseek diagnostics`,
    "",
    `- Generated: ${report.generatedAt}`,
    `- App version: ${report.appVersion}`,
    `- Platform: ${report.platform} (Node ${report.nodeVersion})`,
    `- Overall: **${report.overall}**`,
    "",
    "| Check | Status | Detail |",
    "|---|---|---|",
    ...report.checks.map((check) => `| ${check.label} | ${check.status} | ${check.detail.replace(/\|/g, "\\|")} |`),
    "",
    "## Evidence",
    "",
    "```json",
    JSON.stringify(
      report.checks.map(({ id, status, durationMs, evidence }) => ({ id, status, durationMs, evidence })),
      null,
      2,
    ),
    "```",
  ].join("\n");

  const stamp = report.generatedAt.replace(/[:.]/g, "-");
  return {
    filename: `darksoulseek-diagnostics-${stamp}.zip`,
    bytes: buildZip([
      { name: "README.txt", data: encoder.encode(readme) },
      { name: "report.json", data: encoder.encode(JSON.stringify(report, null, 2)) },
      { name: "report.md", data: encoder.encode(markdown) },
      { name: "errors.json", data: encoder.encode(JSON.stringify(errors, null, 2)) },
      { name: "activity.json", data: encoder.encode(JSON.stringify(activity, null, 2)) },
      { name: "note.txt", data: encoder.encode(input.note) },
    ]),
  };
};

// Records that a report was exported, so the activity log shows it happened. Not the contents: the bundle is the
// user's to send, and duplicating it into the database would be a surprise.
export const noteExport = (db: DatabaseSync, overall: string): void => {
  logActivity(db, {
    level: overall === "fail" ? "error" : "info",
    scope: "system",
    releaseId: null,
    message: `Diagnostics exported (overall: ${overall}).`,
  });
};
