// Chart.js needs resolved rgb() colors. Tokens that use light-dark() only resolve on a real element.

let probe: HTMLSpanElement | null = null;

const probeEl = (): HTMLSpanElement => {
  if (probe === null) {
    probe = document.createElement("span");
    probe.hidden = true;
    probe.setAttribute("aria-hidden", "true");
    document.body.appendChild(probe);
  }
  return probe;
};

const readColor = (token: string): string => {
  const el = probeEl();
  el.style.color = "";
  el.style.backgroundColor = "";
  el.style.setProperty("color", `var(${token})`);
  const resolved = getComputedStyle(el).color.trim();
  if (resolved !== "" && resolved !== "rgba(0, 0, 0, 0)") return resolved;
  return getComputedStyle(document.documentElement).getPropertyValue(token).trim();
};

export type ChartPalette = {
  ok: string;
  accent: string;
  warn: string;
  bad: string;
  info: string;
  muted: string;
  fg: string;
  grid: string;
  panel: string;
};

export const chartPalette = (): ChartPalette => ({
  ok: readColor("--color-ok"),
  accent: readColor("--color-accent"),
  warn: readColor("--color-warn"),
  bad: readColor("--color-bad"),
  info: readColor("--color-info"),
  muted: readColor("--color-fg-3"),
  fg: readColor("--color-fg"),
  grid: readColor("--color-line"),
  panel: readColor("--color-panel"),
});

export const chartFontFamily = (): string => {
  const el = probeEl();
  el.style.setProperty("font-family", "var(--font-sans)");
  const resolved = getComputedStyle(el).fontFamily.trim();
  return resolved !== "" ? resolved : "system-ui, sans-serif";
};
