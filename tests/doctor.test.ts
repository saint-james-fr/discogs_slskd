import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildDoctorBundle, buildZip } from "../src/doctor/bundle.ts";
import { buildDoctorReport, worstStatus, type DoctorDeps } from "../src/doctor/report.ts";
import { createSchema } from "../src/db/schema.ts";
import { logActivity } from "../src/monitor/activity-log.ts";
import type { AppConfig } from "../src/config.ts";

const config: AppConfig = {
  host: "127.0.0.1",
  port: 0,
  dbPath: "/tmp/test-doctor.db",
  batchSize: 25,
  searchConcurrency: 2,
  searchTimeoutMs: 1_000,
  slskd: null,
  downloadsDir: "/tmp/dl",
  incompleteDir: "/tmp/inc",
  libraryDir: "/tmp/lib",
  discogs: null,
};

const deps = (over: Partial<DoctorDeps> = {}): DoctorDeps => ({
  db: over.db as DatabaseSync,
  config,
  volumes: { downloadsDir: "/tmp/dl", incompleteDir: "/tmp/inc", libraryDir: "/tmp/lib" },
  freeSpace: () => ({ freeBytes: 1_000_000, totalBytes: 2_000_000 }),
  autoHunt: null,
  slskd: null,
  appVersion: "1.0.0",
  nowMs: Date.parse("2026-11-10T12:00:00.000Z"),
  dataDir: "/tmp/darksoulseek-test",
  probeListenPort: async () => ({
    reachable: false,
    detail: "Port check stubbed in tests.",
  }),
  ...over,
});

describe("doctor report", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  const byId = <T extends { id: string }>(checks: T[], id: string): T => {
    const found = checks.find((check) => check.id === id);
    // A missing check is a broken test, not a broken app: say which one vanished.
    if (found === undefined) throw new Error(`no check with id ${id}`);
    return found;
  };

  it("reports an unreadable volume as a failure that names the folder", async () => {
    const report = await buildDoctorReport(
      deps({ db, volumes: { downloadsDir: "/nope", incompleteDir: "/nope", libraryDir: "/nope" }, freeSpace: () => null }),
    );
    const volumes = byId(report.checks, "volumes");
    expect(volumes.status).toBe("fail");
    expect(volumes.detail).toMatch(/Cannot read/);
    // The evidence has to carry the per-path answer, or the failure cannot be argued with.
    expect(JSON.stringify(volumes.evidence)).toContain("/nope");
  });

  it("says idle, not fail, when the event log is simply quiet", async () => {
    // Events exist, but the newest is an hour old: nothing is happening, which is not a fault.
    const old = new Date(Date.parse("2026-11-10T11:00:00.000Z")).toISOString();
    db.prepare("INSERT INTO live_events (created_at, change) VALUES (?, '{}')").run(old);

    const report = await buildDoctorReport(deps({ db }));
    const events = byId(report.checks, "events.flowing");
    expect(events.status).toBe("idle");
    expect(events.detail).toMatch(/Quiet/);
  });

  it("reports flowing events when the newest is recent", async () => {
    const recent = new Date(Date.parse("2026-11-10T11:59:00.000Z")).toISOString();
    db.prepare("INSERT INTO live_events (created_at, change) VALUES (?, '{}')").run(recent);

    const report = await buildDoctorReport(deps({ db }));
    expect((byId(report.checks, "events.flowing")).status).toBe("ok");
  });

  it("warns about a release marked downloaded with no indexed files, rather than failing", async () => {
    db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, in_collection, created_at, updated_at)
       VALUES (1, 'cat', 'A', 'A', 'T', 'downloaded', 1, '2026-01-01', '2026-01-01')`,
    ).run();

    const report = await buildDoctorReport(deps({ db }));
    const orphans = byId(report.checks, "orphans.library");
    // warn, never fail: it inflates a count but stops nothing.
    expect(orphans.status).toBe("warn");
    expect(orphans.detail).toContain("1 release");
    expect(orphans.detail).toContain("intentionally removed");
  });

  it("skips Soulseek when it is not configured, instead of reporting a failure", async () => {
    const report = await buildDoctorReport(deps({ db, slskd: null }));
    expect((byId(report.checks, "slskd.api")).status).toBe("skipped");
    expect((byId(report.checks, "host.port.internet")).status).toBe("warn");
  });

  it("reports incomplete Soulseek credentials from .env", async () => {
    const report = await buildDoctorReport(
      deps({
        db,
        env: { SLSKD_SLSK_USERNAME: "me", SLSKD_SLSK_PASSWORD: "", SLSKD_API_KEY: "k" },
      }),
    );
    expect(byId(report.checks, "host.credentials").status).toBe("fail");
  });

  it("reports a dead slskd as a failure with the reason, not a hang", async () => {
    const report = await buildDoctorReport(
      deps({
        db,
        slskd: { baseUrl: "http://127.0.0.1:1", apiKey: "k" },
        probeSlskd: async () => {
          throw new Error("connect ECONNREFUSED");
        },
      }),
    );
    const slskd = byId(report.checks, "slskd.api");
    expect(slskd.status).toBe("fail");
    expect(slskd.detail).toContain("ECONNREFUSED");
  });

  it("fails the status-count check when a release has no status", async () => {
    // A status of '' is what a half-written import would leave.
    db.prepare(
      `INSERT INTO releases (release_id, catalog_number, artist, artist_normalized, title, status, in_collection, created_at, updated_at)
       VALUES (2, 'cat', 'A', 'A', 'T', '', 1, '2026-01-01', '2026-01-01')`,
    ).run();
    const report = await buildDoctorReport(deps({ db }));
    const funnel = byId(report.checks, "funnel.arithmetic");
    expect(funnel.status).toBe("fail");
  });

  it("states the invariant relationships of auto mode, not an equality between unrelated counts", async () => {
    const report = await buildDoctorReport(
      deps({
        db,
        autoHunt: {
          // A healthy snapshot where needSearch (0) and scopeTotal (0) agree but needDownload does not, which is
          // exactly the shape that a naive "these should match" check would have failed on.
          snapshot: () => ({
            enabled: true,
            filter: { status: "not_searched" },
            counts: { needSearch: 0, searching: 0, needDownload: 12, transferring: 0, diskBlocking: false, pathsBlocking: false },
            scopeTotal: 0,
            pausedReason: null,
            phase: "running" as const,
          }),
        } as never,
      }),
    );
    expect((byId(report.checks, "auto.scope")).status).toBe("ok");
  });

  it("counts only internal errors, so an offline peer does not make a healthy install fail", async () => {
    // A hundred ordinary download failures: expected traffic, not a fault.
    for (let i = 0; i < 100; i += 1) {
      logActivity(db, { level: "error", scope: "download", releaseId: null, message: `track ${i} did not arrive` });
    }
    const report = await buildDoctorReport(deps({ db }));
    expect(byId(report.checks, "errors.recent").status).toBe("ok");
    // And the failures are still visible, as context rather than a verdict.
    const failures = byId(report.checks, "failures.recent");
    expect(failures.status).toBe("ok");
    expect(failures.evidence["total"]).toBe(100);
  });

  it("fails on internal errors past the threshold", async () => {
    for (let i = 0; i < 6; i += 1) {
      logActivity(db, { level: "error", scope: "system", releaseId: null, message: `failure ${i}` });
    }
    const report = await buildDoctorReport(deps({ db }));
    const errors = byId(report.checks, "errors.recent");
    expect(errors.status).toBe("fail");
    expect(errors.evidence["count"]).toBe(6);
  });

  it("ranks the worst status so the page can colour its header", () => {
    expect(worstStatus(["ok", "idle"])).toBe("ok");
    expect(worstStatus(["ok", "warn"])).toBe("warn");
    expect(worstStatus(["warn", "fail"])).toBe("fail");
    expect(worstStatus(["ok", "skipped"])).toBe("skipped");
  });

  it("turns a throwing check into a readable failure instead of an empty page", async () => {
    const broken = new DatabaseSync(":memory:"); // no schema: every query throws
    const report = await buildDoctorReport(deps({ db: broken }));
    expect(report.checks.length).toBeGreaterThan(0);
    expect(report.checks.every((check) => typeof check.detail === "string" && check.detail !== "")).toBe(true);
    broken.close();
  });
});

describe("doctor bundle", () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(":memory:");
    createSchema(db);
  });

  afterEach(() => {
    db.close();
  });

  // Walk the central directory rather than guessing at offsets: a local header's name length varies per entry, so
  // "the 30 bytes before the name" only holds for the first one.
  const readEntry = (zip: Buffer, name: string): string | null => {
    const eocd = zip.lastIndexOf(Buffer.from("504b0506", "hex"));
    if (eocd === -1) return null;
    const entries = zip.readUInt16LE(eocd + 10);
    let offset = zip.readUInt32LE(eocd + 16);
    for (let index = 0; index < entries; index += 1) {
      const nameLength = zip.readUInt16LE(offset + 28);
      const extraLength = zip.readUInt16LE(offset + 30);
      const commentLength = zip.readUInt16LE(offset + 32);
      const localOffset = zip.readUInt32LE(offset + 42);
      const entryName = zip.subarray(offset + 46, offset + 46 + nameLength).toString("utf8");
      if (entryName === name) {
        const localNameLength = zip.readUInt16LE(localOffset + 26);
        const localExtraLength = zip.readUInt16LE(localOffset + 28);
        const size = zip.readUInt32LE(localOffset + 18);
        const dataStart = localOffset + 30 + localNameLength + localExtraLength;
        return zip.subarray(dataStart, dataStart + size).toString("utf8");
      }
      offset += 46 + nameLength + extraLength + commentLength;
    }
    return null;
  };

  it("produces a readable zip with the report, the errors, the activity and the note", async () => {
    logActivity(db, { level: "info", scope: "search", releaseId: null, message: "a routine line" });
    const report = await buildDoctorReport(deps({ db }));
    const bundle = buildDoctorBundle({ report, db, note: "it broke" });

    expect(bundle.filename).toMatch(/^darksoulseek-diagnostics-.*\.zip$/);
    expect(bundle.bytes.subarray(0, 4).toString("hex")).toBe("504b0304");
    expect(readEntry(bundle.bytes, "report.json")).toContain("\"checks\"");
    expect(readEntry(bundle.bytes, "note.txt")).toBe("it broke");
    expect(readEntry(bundle.bytes, "README.txt")).toContain("No credentials are included");
    // The full log travels too: "it stopped at 14:02" is only actionable with the lines either side.
    const activity = JSON.parse(readEntry(bundle.bytes, "activity.json") ?? "{}") as { items: { message: string }[] };
    expect(activity.items.map((entry) => entry.message)).toContain("a routine line");
    expect(readEntry(bundle.bytes, "slskd-log.txt")).toContain("# slskd engine log");
    expect(readEntry(bundle.bytes, "server-log.txt")).toContain("# API server log");
  });

  it("never includes a credential", async () => {
    const report = await buildDoctorReport(deps({ db }));
    const bundle = buildDoctorBundle({ report, db, note: "x" });
    // Check the entry that would carry it, not the whole archive: the README legitimately says "no password" and
    // would otherwise satisfy a naive search for the word.
    const payload = [
      readEntry(bundle.bytes, "report.json"),
      readEntry(bundle.bytes, "errors.json"),
      readEntry(bundle.bytes, "note.txt"),
      readEntry(bundle.bytes, "context.json"),
    ].join("\n");
    expect(payload).not.toContain("apiKey");
    expect(payload).not.toContain("SLSKD_API_KEY");
    expect(payload).not.toContain("SLSKD_SLSK_PASSWORD");
    // The real risk is a value, not a key name: the config never reaches the report at all.
    expect(payload).not.toContain("contact@maxencerobinet.fr");
  });

  it("is deterministic, so two runs of the same report produce the same bytes", async () => {
    const report = await buildDoctorReport(deps({ db }));
    const input = {
      report,
      db,
      note: "same",
      slskdLogPath: "/tmp/slskd.log",
      serverLogPath: "/tmp/server.log",
      context: { commitSha: "abc1234", workingTreeDirty: false, settings: { mode: "strict" } },
    };
    const first = buildDoctorBundle(input).bytes;
    const second = buildDoctorBundle(input).bytes;
    expect(first.equals(second)).toBe(true);
  });

  it("marks errors.json truncated when the 24h window has more rows than the cap", async () => {
    const report = await buildDoctorReport(deps({ db }));
    const at = new Date(Date.parse(report.generatedAt) - 60_000).toISOString();
    const insert = db.prepare(
      "INSERT INTO activity_log (created_at, level, scope, release_id, message) VALUES (?, 'error', 'download', NULL, ?)",
    );
    for (let i = 0; i < 205; i += 1) {
      insert.run(at, `failure ${i}`);
    }
    const errors = JSON.parse(readEntry(buildDoctorBundle({ report, db, note: "" }).bytes, "errors.json") ?? "{}") as {
      total: number;
      truncated: boolean;
      items: unknown[];
    };
    expect(errors.total).toBe(205);
    expect(errors.truncated).toBe(true);
    expect(errors.items).toHaveLength(200);
  });

  it("builds a valid zip container for several entries", () => {
    const encoder = new TextEncoder();
    const zip = buildZip([
      { name: "a.txt", data: encoder.encode("alpha") },
      { name: "b.txt", data: encoder.encode("beta") },
    ]);
    // End-of-central-directory record: signature, then two entries.
    const eocd = zip.lastIndexOf(Buffer.from("504b0506", "hex"));
    expect(eocd).toBeGreaterThan(0);
    expect(zip.readUInt16LE(eocd + 8)).toBe(2);
  });
});
