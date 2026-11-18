export { commands, events } from "./bindings";
export type {
  ActiveTransferDto,
  AutoScopeDto,
  CandidateDto,
  CommandError,
  EngineStatusDto,
  DecadeDto,
  FoldersDto,
  LetterDto,
  LibraryPage,
  MatchDto,
  PaletteHitDto,
  ListRequest,
  AutoView,
  HandlingRow,
  PausedDto,
  ScheduleDto,
  NeedsYouView,
  Notice,
  PreferencesDto,
  QualityTierDto,
  ReleaseRow,
  ReleaseView,
  ScopeDto,
  StatisticsView,
  SeverityDto,
  SettingsDto,
  SortDto,
  StatusDto,
  TrackRow,
  TransferStateDto,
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
