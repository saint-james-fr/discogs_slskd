const GLYPHS: Readonly<Record<string, string>> = { Control: "⌃", Alt: "⌥", Shift: "⇧", Meta: "⌘" };
const MODIFIER_ORDER = ["Control", "Alt", "Shift", "Meta"];

/** `aria-keyshortcuts` notation (`Shift+Meta+F`) to how macOS shows it (`⇧⌘F`), modifiers in Apple's order. */
export const shortcutGlyphs = (shortcut: string): string => {
  const parts = shortcut.split("+");
  const modifiers = MODIFIER_ORDER.filter((modifier) => parts.includes(modifier)).map(
    (modifier) => GLYPHS[modifier],
  );
  const keys = parts.filter((part) => !(part in GLYPHS)).map((key) => key.toUpperCase());
  return [...modifiers, ...keys].join("");
};
