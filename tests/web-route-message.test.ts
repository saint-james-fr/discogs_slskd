import { afterEach, describe, expect, it, vi } from "vitest";

import {
  parseLiveMessage,
  routeMessage,
  type LiveSubscription,
} from "../web/src/live/route-message.ts";

const subscriber = (kinds: LiveSubscription["kinds"]) => {
  const onChange = vi.fn();
  const onResync = vi.fn();
  const subscription: LiveSubscription = { kinds, onChange, onResync };
  return { subscription, onChange, onResync };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("routeMessage", () => {
  it("calls only the subscribers that list the change's kind", () => {
    const releases = subscriber(["release"]);
    const batches = subscriber(["batch"]);
    const subscriptions = new Set([releases.subscription, batches.subscription]);

    routeMessage({ type: "change", id: "1-0", change: { kind: "release", releaseId: 7 } }, subscriptions);

    expect(releases.onChange).toHaveBeenCalledWith({ kind: "release", releaseId: 7 });
    expect(batches.onChange).not.toHaveBeenCalled();
  });

  it("calls every subscriber's resync once", () => {
    const first = subscriber(["release"]);
    const second = subscriber(["batch", "activity"]);

    routeMessage({ type: "resync" }, new Set([first.subscription, second.subscription]));

    expect(first.onResync).toHaveBeenCalledTimes(1);
    expect(second.onResync).toHaveBeenCalledTimes(1);
    expect(first.onChange).not.toHaveBeenCalled();
  });
});

describe("parseLiveMessage", () => {
  it("parses a change with its id", () => {
    expect(parseLiveMessage(JSON.stringify({ type: "change", id: "5-1", change: { kind: "collection" } }))).toEqual({
      type: "change",
      id: "5-1",
      change: { kind: "collection" },
    });
  });

  it("parses resync", () => {
    expect(parseLiveMessage(JSON.stringify({ type: "resync" }))).toEqual({ type: "resync" });
  });

  it("ignores a change with an unknown kind, without throwing", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(parseLiveMessage(JSON.stringify({ type: "change", id: "5-1", change: { kind: "mystery" } }))).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it("drops malformed input and logs it", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    expect(parseLiveMessage("not json")).toBeNull();
    expect(parseLiveMessage(JSON.stringify({ type: "change", id: "5-1", change: { kind: "release" } }))).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
