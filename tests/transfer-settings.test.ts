import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

import { createSchema } from "../src/db/schema.ts";
import { loadTransferSettings, saveTransferSettings, transferTimeoutsOf } from "../src/settings/transfer-settings.ts";

describe("transfer settings", () => {
  it("reads defaults and persists changes", () => {
    const db = new DatabaseSync(":memory:");
    createSchema(db);
    expect(loadTransferSettings(db)).toEqual({ stallMinutes: 2, queueWaitMinutes: 5 });
    saveTransferSettings(db, { stallMinutes: 4, queueWaitMinutes: 10 });
    expect(transferTimeoutsOf(db)).toEqual({ stallAfterMs: 240_000, queueWaitLimitMs: 600_000 });
  });
});
