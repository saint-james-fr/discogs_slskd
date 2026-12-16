export { commands, events } from "./bindings";
export type {
  ActiveTransferDto,
  ActiveTransferLineDto,
  AutoScopeDto,
  BatchResultDto,
  BatchRowDto,
  CandidateDto,
  CatalogDto,
  CoverArtOutcomeDto,
  CommandError,
  ConnectionDto,
  EngineStatusDto,
  EntryDto,
  DecadeDto,
  DuplicateCopyDto,
  DuplicateDto,
  FoldersDto,
  HealthDto,
  HealthRowDto,
  MaintenanceApplyOptions,
  MaintenanceProgress,
  JobFailureDto,
  JobGroupDto,
  JobsView,
  LetterDto,
  LibraryPage,
  MaintenanceDto,
  MatchDto,
  PaletteHitDto,
  PickedTrackDto,
  PickDto,
  PlanDto,
  ListRequest,
  LookupDto,
  ArtworkVariantDto,
  AutoView,
  HandlingRow,
  ScanReleaseArtworkDto,
  PausedDto,
  ScheduleDto,
  NeedsYouView,
  Notice,
  PreferencesDto,
  QualityTierDto,
  ReportFileDto,
  ReleaseRow,
  ReleaseView,
  RunningDto,
  ScopeDto,
  StatisticsView,
  SettingsDto,
  SortDto,
  SourceCheckDto,
  SourceFileDto,
  StatusDto,
  StoppedDto,
  SuggestionDto,
  TimelineRowDto,
  TrackPickDto,
  TrackRow,
  TransferStateDto,
  UpdateActionDto,
  UpdateCheckDto,
} from "./bindings";
export { downloadTextFile, openInBrowser, pickFolder, pickSavePath, revealInFileManager } from "./native";
export { inShell } from "./transport";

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
