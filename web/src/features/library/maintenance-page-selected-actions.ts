import { commands, type HealthRowDto } from "@/shared/ipc";

import { maintenanceRowIsName, maintenanceRowIsTag } from "./maintenance-display";
import { maintenanceFilesLabel, runMaintenanceBatch } from "./maintenance-page-batch";
import { auditRowKey, missingRowKey, untrackedRowKey } from "./maintenance-row-settle";

type BatchState = Parameters<typeof runMaintenanceBatch>[4];

export const startRenameAllNames = (args: {
  rows: HealthRowDto[];
  stopRequested: () => boolean;
  batchState: BatchState;
  completeAuditRow: (row: HealthRowDto) => void;
}): void => {
  const targets = args.rows.filter((row) => maintenanceRowIsName(row));
  if (targets.length === 0) {
    return;
  }
  const ok = window.confirm(
    `Rename ${maintenanceFilesLabel(targets.length)} to their Discogs titles?\n\nEvery app holding the old paths — Rekordbox, playlists, cue sheets — stops resolving them. Each move is logged so they can be reconciled.`,
  );
  if (!ok) {
    return;
  }
  void runMaintenanceBatch(
    "rename",
    targets,
    (batch) => commands.renameTracks(batch),
    (row) => {
      args.completeAuditRow(row);
    },
    args.batchState,
    args.stopRequested,
  );
};

export const startFileAllMissing = (args: {
  rows: { release: number; position: string; path: string }[];
  stopRequested: () => boolean;
  batchState: BatchState;
  completeMissingRow: (row: { path: string }) => void;
}): void => {
  if (args.rows.length === 0) {
    return;
  }
  void runMaintenanceBatch(
    "file",
    args.rows,
    (batch) => commands.fileTracks(batch),
    (row) => {
      args.completeMissingRow(row);
    },
    args.batchState,
    args.stopRequested,
  );
};

export const runSelectedNameActions = (args: {
  kind: "rename" | "tag";
  selected: ReadonlySet<string>;
  rows: HealthRowDto[];
  stopRequested: () => boolean;
  batchState: BatchState;
  completeAuditRow: (row: HealthRowDto) => void;
  clearSelection: () => void;
}): void => {
  const targets = args.rows.filter((row) => {
    if (!args.selected.has(auditRowKey(row))) {
      return false;
    }
    return args.kind === "rename" ? maintenanceRowIsName(row) : maintenanceRowIsTag(row);
  });
  if (targets.length === 0) {
    return;
  }
  if (args.kind === "rename") {
    const ok = window.confirm(
      `Rename ${maintenanceFilesLabel(targets.length)} to their Discogs titles?\n\nMoves are logged in library-renames.tsv.`,
    );
    if (!ok) {
      return;
    }
    void runMaintenanceBatch(
      "rename",
      targets,
      (batch) => commands.renameTracks(batch),
      (row) => {
        args.completeAuditRow(row);
      },
      args.batchState,
      args.stopRequested,
    ).then(() => {
      args.clearSelection();
    });
    return;
  }
  void (async () => {
    for (const row of targets) {
      if (args.stopRequested()) {
        break;
      }
      await commands.writeTrackTags(row.release, row.position);
      args.completeAuditRow(row);
    }
    args.clearSelection();
  })();
};

export const runSelectedBrokenActions = (args: {
  selected: ReadonlySet<string>;
  rows: HealthRowDto[];
  completeAuditRow: (row: HealthRowDto) => void;
  clearSelection: () => void;
}): void => {
  const targets = args.rows.filter((row) => args.selected.has(auditRowKey(row)));
  void (async () => {
    for (const row of targets) {
      await commands.clearStaleFiled(row.release, row.position);
      args.completeAuditRow(row);
    }
    args.clearSelection();
  })();
};

export const runSelectedMissingActions = (args: {
  selected: ReadonlySet<string>;
  rows: { release: number; position: string; path: string }[];
  stopRequested: () => boolean;
  batchState: BatchState;
  completeMissingRow: (row: { path: string }) => void;
  clearSelection: () => void;
}): void => {
  const targets = args.rows.filter((row) => args.selected.has(missingRowKey(row.path)));
  if (targets.length === 0) {
    return;
  }
  void runMaintenanceBatch(
    "file",
    targets,
    (batch) => commands.fileTracks(batch),
    (row) => {
      args.completeMissingRow(row);
    },
    args.batchState,
    args.stopRequested,
  ).then(() => {
    args.clearSelection();
  });
};

export const runSelectedUntrackedActions = (args: {
  selected: ReadonlySet<string>;
  rows: { path: string }[];
  completeUntrackedRow: (path: string) => void;
  clearSelection: () => void;
}): void => {
  const targets = args.rows.filter((row) => args.selected.has(untrackedRowKey(row.path)));
  if (
    targets.length === 0 ||
    !window.confirm(
      `Delete ${String(targets.length)} untracked file(s)?\n\nPaths are appended to library-deletes.tsv.`,
    )
  ) {
    return;
  }
  void (async () => {
    for (const row of targets) {
      await commands.deleteUntracked(row.path);
      args.completeUntrackedRow(row.path);
    }
    args.clearSelection();
  })();
};
