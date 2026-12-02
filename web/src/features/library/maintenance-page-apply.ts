import { maintenanceFilesLabel } from "./maintenance-page-batch";

export const maintenanceApplyLabel = (args: {
  tagChanges: number;
  deletions: number;
  staleClears: number;
  applyRetag: boolean;
  applyDelete: boolean;
  applyClearStale: boolean;
}): string => {
  const parts = [
    args.applyRetag && args.tagChanges > 0 ? `Retag ${maintenanceFilesLabel(args.tagChanges)}` : null,
    args.applyDelete && args.deletions > 0 ? `Delete ${maintenanceFilesLabel(args.deletions)}` : null,
    args.applyClearStale && args.staleClears > 0
      ? `Clear ${maintenanceFilesLabel(args.staleClears)} broken refs`
      : null,
  ].filter((part) => part !== null);
  if (parts.length === 0) {
    return args.tagChanges + args.deletions + args.staleClears === 0
      ? "Nothing left in this report"
      : "Turn on an action above";
  }
  return parts.join(" · ");
};

export const canApplyMaintenanceSelection = (args: {
  tagChanges: number;
  deletions: number;
  staleClears: number;
  applyRetag: boolean;
  applyDelete: boolean;
  applyClearStale: boolean;
}): boolean =>
  (args.applyRetag && args.tagChanges > 0) ||
  (args.applyDelete && args.deletions > 0) ||
  (args.applyClearStale && args.staleClears > 0);
