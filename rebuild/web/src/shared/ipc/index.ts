export { commands, events } from "./bindings";
export type {
  ActiveTransferDto,
  AutoScopeDto,
  CandidateDto,
  CommandError,
  ConnectionDto,
  EngineStatusDto,
  EntryDto,
  DecadeDto,
  DuplicateDto,
  FoldersDto,
  LetterDto,
  LibraryPage,
  MatchDto,
  PaletteHitDto,
  ListRequest,
  LookupDto,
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
  RunningDto,
  ScopeDto,
  StatisticsView,
  SettingsDto,
  SortDto,
  StatusDto,
  StoppedDto,
  SuggestionDto,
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
