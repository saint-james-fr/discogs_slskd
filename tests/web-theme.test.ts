import { describe, expect, it } from "vitest";

import { themeAttribute, themeChoice } from "../web/src/theme.ts";

describe("themeChoice", () => {
  it("keeps a saved appearance and treats anything else as the system", () => {
    expect(themeChoice("light")).toBe("light");
    expect(themeChoice("dark")).toBe("dark");
    expect(themeChoice("system")).toBe("system");
    expect(themeChoice(null)).toBe("system");
    expect(themeChoice("sepia")).toBe("system");
  });

  it("writes light or dark onto the document and leaves system unset", () => {
    expect(themeAttribute("light")).toBe("light");
    expect(themeAttribute("dark")).toBe("dark");
    expect(themeAttribute("system")).toBeNull();
  });
});
