// index.html copies this key so a saved choice applies before the first paint.
export const THEME_KEY = "discogs_slskd.theme";

export const THEME_CHOICES = ["system", "light", "dark"] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];

export const themeChoice = (stored: string | null): ThemeChoice =>
  stored === "light" || stored === "dark" || stored === "system" ? stored : "system";

// null leaves color-scheme on :root, which follows the system.
export const themeAttribute = (choice: ThemeChoice): "light" | "dark" | null =>
  choice === "system" ? null : choice;

export const readThemeChoice = (): ThemeChoice => {
  if (typeof localStorage === "undefined") return "system";
  return themeChoice(localStorage.getItem(THEME_KEY));
};

export const applyTheme = (choice: ThemeChoice): void => {
  const root = document.documentElement;
  const attr = themeAttribute(choice);
  if (attr === null) delete root.dataset.theme;
  else root.dataset.theme = attr;
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(THEME_KEY, choice);
};
