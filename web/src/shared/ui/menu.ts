import type { IconName } from "./icons";

/** One row in a `UiMenuButton` panel. The parent owns what a key means. */
export type MenuItem = {
  key: string;
  label: string;
  icon: IconName;
  danger?: boolean;
  disabled?: boolean;
};
