export { commands, events } from "./bindings";
export type {
  CommandError,
  DecadeDto,
  FoldersDto,
  LetterDto,
  ListRequest,
  Notice,
  PreferencesDto,
  QualityTierDto,
  ReleasePage,
  ReleaseRow,
  ReleaseView,
  ScopeDto,
  SettingsDto,
  SortDto,
  StatusDto,
  TrackRow,
} from "./bindings";
export { openInBrowser, pickFolder } from "./native";

/** What a failed command says, for showing next to the control that sent it. */
export const errorMessage = (error: unknown): string => {
  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }
  return String(error);
};
