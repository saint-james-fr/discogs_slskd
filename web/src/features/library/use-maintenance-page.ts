import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter, type LocationQuery } from "vue-router";

import {
  commands,
  errorMessage,
  type BatchResultDto,
  type BatchRowDto,
  type DuplicateCopyDto,
  type DuplicateDto,
  type HealthDto,
  type HealthRowDto,
  type MaintenanceApplyOptions,
  type MaintenanceDto,
  type MatchDto,
  type ReportFileDto,
  type ScopeDto,
} from "@/shared/ipc";
import { revealInFileManager } from "@/shared/ipc/native";
import { inShell } from "@/shared/ipc/transport";
import type { SummaryCell } from "@/shared/ui/UiSummaryStrip.vue";
import { pathInLibrary, reportStemFromPath } from "./maintenance-display";
import type { PillTone } from "@/shared/ui/UiPill.vue";
import {
  defaultMaintenanceLane,
  maintenanceLaneQuery,
  maintenanceTabItems,
  queryForMaintenanceLane,
  type MaintenanceLane,
  type MaintenanceTabItem,
} from "./maintenance-lanes";
import {
  ROW_SETTLE_MS,
  auditRowKey,
  dupeGroupRowKey,
  missingRowKey,
  orphanRowKey,
  untrackedRowKey,
} from "./maintenance-row-settle";

const releaseFromRoute = (routeQuery: LocationQuery): number | null => {
  const raw = routeQuery.release;
  if (raw === undefined || raw === null) {
    return null;
  }
  const text = Array.isArray(raw) ? raw[0] : raw;
  if (text === null || text === undefined) {
    return null;
  }
  const id = Number(text);
  return Number.isInteger(id) && id > 0 ? id : null;
};

export const useMaintenancePage = () => {
  const route = useRoute();
  const router = useRouter();
  const queryClient = useQueryClient();
  const scope = ref<number | null>(releaseFromRoute(route.query));

  const maintenance = useQuery({
    queryKey: computed(() => ["library-maintenance", scope.value] as const),
    queryFn: async () => {
      const key = ["library-maintenance", scope.value] as const;
      const previous = queryClient.getQueryData<MaintenanceDto>(key);
      const next = await commands.libraryMaintenance(scope.value);
      if (next.canceled && previous !== undefined) {
        return previous;
      }
      return next;
    },
    enabled: false,
  });

  const scanResult = computed((): MaintenanceDto | undefined => maintenance.data.value);

  const view = computed((): HealthDto | undefined => {
    const data = maintenance.data.value;
    if (data === undefined || data.canceled) {
      return undefined;
    }
    return data.health;
  });

  const reports = useQuery({
    queryKey: ["library-reports"] as const,
    queryFn: () => commands.listLibraryReports(),
  });

  const settings = useQuery({
    queryKey: ["settings"] as const,
    queryFn: () => commands.getSettings(),
  });

  const libraryRoot = computed(() => settings.data.value?.folders?.library);

  const maintenanceReports = computed((): ReportFileDto[] =>
    (reports.data.value ?? []).filter((report) => report.kind === "maintenance"),
  );

  const refresh = () => {
    void maintenance.refetch();
  };

  const scanAll = () => {
    scope.value = null;
    const lane = maintenanceLaneQuery(route.query) ?? "names";
    void router.replace({ name: "library-maintenance", query: queryForMaintenanceLane(lane, null) });
    void maintenance.refetch();
  };

  const hydrateFromDisk = async () => {
    if (scope.value !== null) {
      return;
    }
    if (maintenance.data.value !== undefined) {
      return;
    }
    if (maintenanceReports.value.length === 0) {
      return;
    }
    try {
      const data = await commands.loadLibraryMaintenance(null);
      queryClient.setQueryData(["library-maintenance", null], data);
    } catch {
      // Only release-scoped reports (or nothing loadable) — hub stays empty until a full scan.
    }
  };

  watch(
    maintenanceReports,
    () => {
      void hydrateFromDisk();
    },
    { immediate: true },
  );

  onMounted(() => {
    if (scope.value !== null) {
      void maintenance.refetch();
    }
  });

  const settled = ref<Record<string, number>>({});
  const fixed = ref<string[]>([]);
  const filed = ref<string[]>([]);
  const deleted = ref<string[]>([]);
  const confirming = ref<ReadonlySet<string>>(new Set());

  const settleRow = (key: string, remove: () => void) => {
    confirming.value = new Set([...confirming.value, key]);
    window.setTimeout(() => {
      const next = new Set(confirming.value);
      next.delete(key);
      confirming.value = next;
      remove();
    }, ROW_SETTLE_MS);
  };

  const isRowSettling = (key: string): boolean => confirming.value.has(key);

  const markFixed = (row: HealthRowDto) => {
    fixed.value = [...fixed.value, auditRowKey(row)];
    settled.value = { ...settled.value, [row.class]: (settled.value[row.class] ?? 0) + 1 };
  };

  const completeAuditRow = (row: HealthRowDto) => {
    settleRow(auditRowKey(row), () => {
      markFixed(row);
    });
  };

  const completeMissingRow = (row: { path: string }) => {
    settleRow(missingRowKey(row.path), () => {
      filed.value = [...filed.value, row.path];
    });
  };

  const completeUntrackedRow = (path: string) => {
    settleRow(untrackedRowKey(path), () => {
      deleted.value = [...deleted.value, path];
    });
  };

  const completeDupeGroup = (group: DuplicateDto) => {
    settleRow(dupeGroupRowKey(group), () => undefined);
  };

  const auditRows = computed(() =>
    (view.value?.rows ?? []).filter((row) => !fixed.value.includes(auditRowKey(row))),
  );
  const brokenRows = computed(() =>
    auditRows.value.filter((row) => row.class === "missing_file" || row.class === "unreadable"),
  );
  const nameLaneClasses = new Set(["name_wrong", "tag_wrong", "no_title_tag", "title_wrong", "disagree"]);
  const rows = computed(() => auditRows.value.filter((row) => nameLaneClasses.has(row.class)));
  const missingOnDisk = computed(() =>
    (view.value?.missingOnDisk ?? []).filter((row) => !filed.value.includes(row.path)),
  );
  const untracked = computed(() =>
    (view.value?.untracked ?? []).filter((row) => !deleted.value.includes(row.path)),
  );
  const droppedDupes = ref<string[]>([]);
  const dupeKeepers = ref<Record<string, string>>({});
  const duplicateGroups = computed(() =>
    (view.value?.duplicates ?? [])
      .map((group) => ({
        ...group,
        copyPaths: (group.copyPaths ?? []).filter((copy) => !droppedDupes.value.includes(copy.path)),
      }))
      .filter((group) => group.copyPaths.length > 1),
  );
  const missingByPath = computed(() => {
    const map = new Map<string, { release: number; position: string; path: string; title: string }>();
    for (const row of view.value?.missingOnDisk ?? []) {
      map.set(row.path, row);
    }
    return map;
  });
  const missingForPath = (path: string) => missingByPath.value.get(path);
  const dupeKey = (group: DuplicateDto) => `${String(group.release)}:${group.title}`;
  const dupeKeeper = (group: DuplicateDto) => dupeKeepers.value[dupeKey(group)];
  const pickDupeKeeper = (group: DuplicateDto, copy: DuplicateCopyDto) => {
    dupeKeepers.value = { ...dupeKeepers.value, [dupeKey(group)]: copy.path };
  };

  const summary = computed(() => {
    const base = view.value?.summary;
    if (base === undefined) {
      return undefined;
    }
    const gone = (cls: string) => settled.value[cls] ?? 0;
    return {
      ...base,
      agree:
        base.agree +
        gone("name_wrong") +
        gone("tag_wrong") +
        gone("no_title_tag") +
        gone("title_wrong") +
        gone("disagree") +
        gone("missing_file") +
        gone("unreadable"),
      nameWrong: base.nameWrong - gone("name_wrong"),
      tagWrong: base.tagWrong - gone("tag_wrong"),
      noTitleTag: base.noTitleTag - gone("no_title_tag"),
      missingFile: base.missingFile - gone("missing_file"),
      unreadable: base.unreadable - gone("unreadable"),
    };
  });

  const fixedSinceScan = computed(() => fixed.value.length + filed.value.length + deleted.value.length);
  const issueCount = computed(
    () => rows.value.length + brokenRows.value.length + missingOnDisk.value.length + untracked.value.length,
  );
  const bulkStaleClears = computed(
    () => (summary.value?.missingFile ?? 0) + (summary.value?.unreadable ?? 0),
  );
  const resolvedOrphans = ref<string[]>([]);
  const orphanFolders = computed(() =>
    (view.value?.orphanFolders ?? []).filter((folder) => !resolvedOrphans.value.includes(folder.folder)),
  );

  const laneCounts = computed((): Record<MaintenanceLane, number> => ({
    names: rows.value.length,
    broken: brokenRows.value.length,
    missing: missingOnDisk.value.length,
    untracked: untracked.value.length,
    orphans: orphanFolders.value.length,
    extra: view.value?.extraCopies.length ?? 0,
    dupes: duplicateGroups.value.length,
    plan: (scanResult.value?.tagChanges ?? 0) + (scanResult.value?.deletions ?? 0) + bulkStaleClears.value,
  }));

  const tabItems = computed((): MaintenanceTabItem[] => maintenanceTabItems(laneCounts.value, scope.value));

  const defaultLane = (): MaintenanceLane => defaultMaintenanceLane(tabItems.value);

  const resolvedLane = computed((): MaintenanceLane | null => {
    if (view.value === undefined) {
      return null;
    }
    const named = maintenanceLaneQuery(route.query);
    if (named !== undefined) {
      return named;
    }
    return defaultLane();
  });

  watch(
    resolvedLane,
    (lane) => {
      if (lane === null || lane === maintenanceLaneQuery(route.query)) {
        return;
      }
      void router.replace({
        name: "library-maintenance",
        query: queryForMaintenanceLane(lane, scope.value),
      });
    },
    { immediate: true },
  );

  const reportOpenError = ref<string>();

  const openMaintenanceReport = async (format: "md" | "json") => {
    reportOpenError.value = undefined;
    const session = scanResult.value;
    if (session === undefined) {
      return;
    }
    const path = format === "md" ? session.reportPath : session.jsonPath;
    const id = reportStemFromPath(path);
    if (inShell()) {
      await revealInFileManager(path);
      return;
    }
    try {
      const text = await commands.readLibraryReport(id, format);
      const type = format === "md" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8";
      const extension = format === "md" ? "md" : "json";
      const url = URL.createObjectURL(new Blob([text], { type }));
      const popup = window.open(url, "_blank", "noopener");
      if (popup === null) {
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = `${id}.${extension}`;
        anchor.rel = "noopener";
        anchor.click();
      }
      window.setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 60_000);
    } catch (error) {
      reportOpenError.value = errorMessage(error);
    }
  };

  const summaryCells = computed((): SummaryCell[] => {
    const value = summary.value;
    if (value === undefined) {
      return [];
    }
    const cells: SummaryCell[] = [
      {
        label: "To fix",
        value: issueCount.value,
        icon: "alert",
        tone: issueCount.value > 0 ? "bad" : "ok",
      },
      { label: "Agree", value: value.agree, icon: "check" },
    ];
    const bulk = scanResult.value;
    if (bulk !== undefined && bulk.tagChanges + bulk.deletions > 0) {
      cells.push({
        label: "Bulk",
        value: bulk.tagChanges + bulk.deletions,
        icon: "music",
        to: { name: "library-maintenance", query: queryForMaintenanceLane("plan", scope.value) },
      });
    }
    const session = scanResult.value;
    if (session?.reportPath && session.jsonPath) {
      cells.push({
        label: "Report",
        value: 1,
        icon: "save",
        linkLabel: "Open summary",
        onLinkClick: () => {
          void openMaintenanceReport("md");
        },
      });
    }
    return cells;
  });

  const rename = useMutation({
    mutationFn: (row: HealthRowDto) => commands.renameTrack(row.release, row.position),
    onSuccess: (_path, row) => {
      completeAuditRow(row);
    },
  });
  const tag = useMutation({
    mutationFn: (row: HealthRowDto) => commands.writeTrackTags(row.release, row.position),
    onSuccess: (_result, row) => {
      completeAuditRow(row);
    },
  });
  const clearStale = useMutation({
    mutationFn: (row: HealthRowDto) => commands.clearStaleFiled(row.release, row.position),
    onSuccess: (_result, row) => {
      completeAuditRow(row);
    },
    onError: (error, row) => {
      const text = errorMessage(error);
      if (
        text.includes("not filed") ||
        text.includes("no track at position") ||
        text.includes("Unknown track")
      ) {
        completeAuditRow(row);
        queueMicrotask(() => {
          clearStale.reset();
        });
        return;
      }
    },
  });
  const dropDuplicate = useMutation({
    mutationFn: (args: { release: number; keeperPath: string; dropPath: string }) =>
      commands.dropDuplicateCopy(args.release, args.keeperPath, args.dropPath),
    onSuccess: (_result, args) => {
      droppedDupes.value = [...droppedDupes.value, args.dropPath];
    },
  });
  const confirmDropDupe = (group: DuplicateDto, drop: DuplicateCopyDto) => {
    const keeper = dupeKeeper(group);
    if (keeper === undefined) {
      return;
    }
    if (!window.confirm(`Drop this copy?\n\nKeep: ${displayPath(keeper)}\nDrop: ${displayPath(drop.path)}`)) {
      return;
    }
    dropDuplicate.mutate({
      release: group.release,
      keeperPath: keeper,
      dropPath: drop.path,
    });
  };
  const droppingDupes = ref(false);
  const dropOtherDuplicateCopies = async (group: DuplicateDto) => {
    const keeper = dupeKeeper(group);
    if (keeper === undefined) {
      return;
    }
    const drops = (group.copyPaths ?? []).filter((copy) => copy.path !== keeper);
    if (drops.length === 0) {
      return;
    }
    const preview = drops.map((copy) => displayPath(copy.path)).join("\n");
    if (
      !window.confirm(
        `Drop ${files(drops.length)} and keep one?\n\nKeep: ${displayPath(keeper)}\n\n${preview}`,
      )
    ) {
      return;
    }
    droppingDupes.value = true;
    try {
      for (const copy of drops) {
        await commands.dropDuplicateCopy(group.release, keeper, copy.path);
        droppedDupes.value = [...droppedDupes.value, copy.path];
      }
      closeDupeInspector();
      completeDupeGroup(group);
    } catch (failure) {
      batchError.value = errorMessage(failure);
    } finally {
      droppingDupes.value = false;
    }
  };
  const fileIt = useMutation({
    mutationFn: (row: { release: number; position: string; path: string; title: string }) =>
      commands.fileLocalFile(row.release, row.position, row.path),
    onSuccess: (_result, row) => {
      completeMissingRow(row);
    },
    onError: (error, row) => {
      const text = errorMessage(error);
      if (text.includes("already filed")) {
        completeMissingRow(row);
        queueMicrotask(() => {
          fileIt.reset();
        });
      }
    },
  });
  const remove = useMutation({
    mutationFn: (path: string) => commands.deleteUntracked(path),
    onSuccess: (_result, path) => {
      completeUntrackedRow(path);
    },
  });

  const BATCH_CHUNK = 25;
  const nameCount = computed(() => rows.value.filter((row) => isName(row)).length);
  const rescuedCount = computed(() => missingOnDisk.value.length);
  const filingPath = computed(() => (fileIt.isPending.value ? fileIt.variables.value?.path : undefined));

  const running = ref(false);
  const stopRequested = ref(false);
  const progress = ref<string>();
  const batchError = ref<string>();
  const logError = ref<string>();

  const files = (count: number): string => `${String(count)} ${count === 1 ? "file" : "files"}`;
  const shouldStop = (): boolean => stopRequested.value;

  const toBatchRow = (row: { release: number; position: string; path: string }): BatchRowDto => ({
    release: row.release,
    position: row.position,
    path: row.path,
  });

  const runBatch = async <T extends { release: number; position: string; path: string }>(
    kind: "rename" | "file",
    targets: T[],
    call: (rows: BatchRowDto[]) => Promise<BatchResultDto>,
    settle: (row: T) => void,
  ) => {
    running.value = true;
    stopRequested.value = false;
    batchError.value = undefined;
    logError.value = undefined;
    let changed = 0;
    let failed = 0;
    const verb = kind === "rename" ? "Renaming" : "Filing";
    progress.value = `${verb} ${files(targets.length)}…`;

    for (let index = 0; index < targets.length; index += BATCH_CHUNK) {
      if (shouldStop()) {
        break;
      }
      const chunk = targets.slice(index, index + BATCH_CHUNK);
      try {
        const result = await call(chunk.map(toBatchRow));
        for (const done of result.done) {
          const row = chunk.find((each) => each.release === done.release && each.position === done.position);
          if (row !== undefined) {
            settle(row);
          }
        }
        changed += result.done.length;
        failed += result.failed.length;
        if (result.logError !== null) {
          logError.value = result.logError;
        }
        progress.value = `${verb} ${String(changed + failed)} of ${String(targets.length)}…`;
      } catch (failure) {
        batchError.value = errorMessage(failure);
        break;
      }
    }

    running.value = false;
    progress.value =
      kind === "rename"
        ? `Renamed ${files(changed)}${failed > 0 ? `, ${files(failed)} failed` : ""}.`
        : `Filed ${files(changed)}${failed > 0 ? `, ${files(failed)} failed` : ""}.`;
    if (shouldStop()) {
      progress.value += " Stopped before the end.";
    }
  };

  const startRename = () => {
    const targets = rows.value.filter((row) => isName(row));
    if (targets.length === 0) {
      return;
    }
    const ok = window.confirm(
      `Rename ${files(targets.length)} to their Discogs titles?\n\nEvery app holding the old paths — Rekordbox, playlists, cue sheets — stops resolving them. Each move is logged so they can be reconciled.`,
    );
    if (!ok) {
      return;
    }
    void runBatch(
      "rename",
      targets,
      (batch) => commands.renameTracks(batch),
      (row) => {
        completeAuditRow(row);
      },
    );
  };

  const startFileAll = () => {
    const targets = missingOnDisk.value;
    if (targets.length === 0) {
      return;
    }
    void runBatch(
      "file",
      targets,
      (batch) => commands.fileTracks(batch),
      (row) => {
        completeMissingRow(row);
      },
    );
  };

  const stop = () => {
    stopRequested.value = true;
  };

  const check = useMutation({
    mutationFn: (release: number) => commands.checkTracklist(release),
  });
  const refreshTracklist = useMutation({
    mutationFn: (release: number) => commands.refreshTracklist(release),
    onSuccess: refresh,
  });

  const scanStopping = ref(false);
  watch(
    () => maintenance.isFetching.value,
    (pending) => {
      if (!pending) {
        scanStopping.value = false;
        if (maintenance.data.value !== undefined) {
          void reports.refetch();
        }
      }
    },
  );

  const stopScan = () => {
    scanStopping.value = true;
    void commands.cancelCleanup();
  };

  const applyRetag = ref(true);
  const applyDelete = ref(true);
  const applyClearStale = ref(false);
  const setApplyRetag = (value: boolean) => {
    applyRetag.value = value;
  };
  const setApplyDelete = (value: boolean) => {
    applyDelete.value = value;
  };
  const setApplyClearStale = (value: boolean) => {
    applyClearStale.value = value;
  };
  const applyStopping = ref(false);
  const applySettled = ref(false);
  const applyNote = ref<string>();

  const patchPlanRemaining = (tagged: number, deleted: number, cleared: number) => {
    const key = ["library-maintenance", scope.value] as const;
    const current = queryClient.getQueryData<MaintenanceDto>(key);
    if (current === undefined) {
      return;
    }
    queryClient.setQueryData(key, {
      ...current,
      tagChanges: Math.max(0, current.tagChanges - tagged),
      deletions: Math.max(0, current.deletions - deleted),
    });
    if (cleared > 0) {
      const broken = brokenRows.value;
      const limit = Math.min(cleared, broken.length);
      for (let index = 0; index < limit; index += 1) {
        const row = broken[index];
        if (row !== undefined) {
          completeAuditRow(row);
        }
      }
    }
    if (tagged > 0) {
      let left = tagged;
      for (const row of rows.value.filter((r) => isTag(r))) {
        if (left === 0) {
          break;
        }
        completeAuditRow(row);
        left -= 1;
      }
    }
  };

  const apply = useMutation({
    mutationFn: (jsonPath: string) =>
      commands.applyLibraryMaintenance(jsonPath, {
        retag: applyRetag.value,
        deleteCopies: applyDelete.value,
        clearStaleRefs: applyClearStale.value,
      } satisfies MaintenanceApplyOptions),
    onSuccess: (data) => {
      const tagged = applyRetag.value ? data.tagged : 0;
      const deleted = applyDelete.value ? data.deleted : 0;
      const cleared = applyClearStale.value ? data.cleared : 0;
      patchPlanRemaining(tagged, deleted, cleared);
      applySettled.value = true;
      const bits = [
        tagged > 0 ? `retagged ${String(tagged)}` : null,
        deleted > 0 ? `deleted ${String(deleted)}` : null,
        cleared > 0 ? `cleared ${String(cleared)} broken references` : null,
      ].filter((part) => part !== null);
      if (data.canceled && bits.length === 0) {
        applyNote.value = "Apply stopped before anything changed.";
      } else if (bits.length === 0) {
        applyNote.value =
          "Nothing on disk needed changing for the options you picked. Scan again to refresh this report.";
      } else if (data.canceled) {
        applyNote.value = `${bits.join(", ")}. Run Scan again when you are ready to save a new report.`;
      } else {
        applyNote.value = `${bits.join(", ")}. Tab counts reflect this session; Scan again writes a fresh report.`;
      }
      window.setTimeout(() => {
        applySettled.value = false;
      }, ROW_SETTLE_MS);
    },
    onSettled: () => {
      applyStopping.value = false;
    },
  });

  const stopApply = () => {
    applyStopping.value = true;
    void commands.cancelCleanup();
  };

  const applyBulk = () => {
    const jsonPath = scanResult.value?.jsonPath;
    const tagChanges = scanResult.value?.tagChanges ?? 0;
    const deletions = scanResult.value?.deletions ?? 0;
    const staleClears = bulkStaleClears.value;
    if (jsonPath === undefined) {
      return;
    }
    const willTag = applyRetag.value && tagChanges > 0;
    const willDelete = applyDelete.value && deletions > 0;
    const willClear = applyClearStale.value && staleClears > 0;
    if (!willTag && !willDelete && !willClear) {
      return;
    }
    const parts = [
      willTag ? `retag up to ${String(tagChanges)} files` : null,
      willDelete ? `delete ${String(deletions)} listed copies` : null,
      willClear ? `clear ${String(staleClears)} broken references` : null,
    ].filter((part) => part !== null);
    const confirmed = window.confirm(
      `Apply: ${parts.join(" and ")}?\n\nOnly paths from the saved report are touched.`,
    );
    if (confirmed) {
      apply.mutate(jsonPath);
    }
  };

  const canApplySelected = computed(() => {
    const tagChanges = scanResult.value?.tagChanges ?? 0;
    const deletions = scanResult.value?.deletions ?? 0;
    const staleClears = bulkStaleClears.value;
    return (
      (applyRetag.value && tagChanges > 0) ||
      (applyDelete.value && deletions > 0) ||
      (applyClearStale.value && staleClears > 0)
    );
  });

  const applyLabel = computed(() => {
    const tagChanges = scanResult.value?.tagChanges ?? 0;
    const deletions = scanResult.value?.deletions ?? 0;
    const staleClears = bulkStaleClears.value;
    const parts = [
      applyRetag.value && tagChanges > 0 ? `Retag ${files(tagChanges)}` : null,
      applyDelete.value && deletions > 0 ? `Delete ${files(deletions)}` : null,
      applyClearStale.value && staleClears > 0 ? `Clear ${files(staleClears)} broken refs` : null,
    ].filter((part) => part !== null);
    if (parts.length === 0) {
      return tagChanges + deletions + staleClears === 0
        ? "Nothing left in this report"
        : "Turn on an action above";
    }
    return parts.join(" · ");
  });

  const orphanInspector = ref<{
    folder: string;
    paths: string[];
    artist: string;
    title: string;
    selected: MatchDto | null;
    scope: ScopeDto;
  } | null>(null);

  const guessFromFolder = (folder: string): { artist: string; title: string } => {
    const leaf = folder.split("/").filter(Boolean).at(-1) ?? folder;
    const split = leaf.indexOf(" - ");
    if (split === -1) {
      return { artist: "", title: leaf };
    }
    return { artist: leaf.slice(0, split).trim(), title: leaf.slice(split + 3).trim() };
  };

  const openOrphanInspector = (folder: string, paths: string[]) => {
    const guess = guessFromFolder(folder);
    orphanInspector.value = {
      folder,
      paths,
      artist: guess.artist,
      title: guess.title,
      selected: null,
      scope: "other",
    };
  };
  const closeOrphanInspector = () => {
    orphanInspector.value = null;
  };
  const setOrphanScope = (scope: ScopeDto) => {
    if (orphanInspector.value === null) {
      return;
    }
    orphanInspector.value = { ...orphanInspector.value, scope };
  };
  const setOrphanTitle = (title: string) => {
    if (orphanInspector.value === null) {
      return;
    }
    orphanInspector.value = { ...orphanInspector.value, title };
  };
  const selectOrphanDiscogs = (match: MatchDto) => {
    if (orphanInspector.value === null) {
      return;
    }
    orphanInspector.value = {
      ...orphanInspector.value,
      selected: match,
      artist: match.artist,
      title: match.title,
    };
  };

  const adoptOrphan = useMutation({
    mutationFn: (args: { folder: string; discogsRelease: number; scope: ScopeDto }) =>
      commands.adoptOrphanFolder(args.folder, args.discogsRelease, args.scope),
    onSuccess: (result, args) => {
      settleRow(orphanRowKey(args.folder), () => {
        resolvedOrphans.value = [...resolvedOrphans.value, args.folder];
      });
      closeOrphanInspector();
      void router.push({ name: "release", params: { id: String(result.release) } });
    },
  });

  const dupeInspector = ref<DuplicateDto | null>(null);
  const extraInspector = ref<{ release: number; folder: string; paths: string[] } | null>(null);
  const extraSelection = ref<ReadonlySet<string>>(new Set());

  const openDupeInspector = (group: DuplicateDto) => {
    dupeInspector.value = group;
    const copies = group.copyPaths ?? [];
    if (dupeKeeper(group) === undefined && copies.length > 0) {
      const first = copies[0];
      if (first !== undefined) {
        pickDupeKeeper(group, first);
      }
    }
  };
  const closeDupeInspector = () => {
    dupeInspector.value = null;
  };

  const openExtraInspector = (release: number, folder: string, paths: string[]) => {
    extraInspector.value = { release, folder, paths };
    extraSelection.value = new Set();
  };
  const closeExtraInspector = () => {
    extraInspector.value = null;
    extraSelection.value = new Set();
  };

  const setExtraSelected = (path: string, selected: boolean) => {
    const next = new Set(extraSelection.value);
    if (selected) {
      next.add(path);
    } else {
      next.delete(path);
    }
    extraSelection.value = next;
  };

  const deleteExtraSelection = () => {
    const paths = [...extraSelection.value];
    if (paths.length === 0) {
      return;
    }
    const preview = paths.map((path) => pathInLibrary(path, libraryRoot.value)).join("\n");
    if (
      window.confirm(
        `Delete ${files(paths.length)} from the library?\n\n${preview}\n\nThis cannot be undone.`,
      )
    ) {
      for (const path of paths) {
        remove.mutate(path);
      }
      closeExtraInspector();
    }
  };

  const displayPath = (path: string) => pathInLibrary(path, libraryRoot.value);

  const failure = computed(
    () =>
      maintenance.error.value ??
      rename.error.value ??
      tag.error.value ??
      clearStale.error.value ??
      fileIt.error.value ??
      remove.error.value ??
      apply.error.value,
  );

  const confirmDelete = (path: string) => {
    if (window.confirm(`Delete this file from the library?\n\n${displayPath(path)}`)) {
      remove.mutate(path);
    }
  };

  let sessionIdentity: string | undefined;
  const resetLaneEphemeral = () => {
    settled.value = {};
    fixed.value = [];
    filed.value = [];
    deleted.value = [];
    confirming.value = new Set();
    droppedDupes.value = [];
    dupeKeepers.value = {};
    resolvedOrphans.value = [];
    running.value = false;
    stopRequested.value = false;
    progress.value = undefined;
    batchError.value = undefined;
    logError.value = undefined;
    scanStopping.value = false;
    applyStopping.value = false;
    applySettled.value = false;
    applyNote.value = undefined;
    applyRetag.value = true;
    applyDelete.value = true;
    applyClearStale.value = false;
    droppingDupes.value = false;
    orphanInspector.value = null;
    dupeInspector.value = null;
    extraInspector.value = null;
    extraSelection.value = new Set();
    rename.reset();
    tag.reset();
    clearStale.reset();
    dropDuplicate.reset();
    fileIt.reset();
    remove.reset();
    apply.reset();
    adoptOrphan.reset();
  };

  watch(
    () => {
      const path = scanResult.value?.jsonPath;
      if (path === undefined) {
        return undefined;
      }
      const scopeKey = scope.value === null ? "hub" : String(scope.value);
      return `${scopeKey}:${path}`;
    },
    (identity) => {
      if (identity === undefined || identity === sessionIdentity) {
        return;
      }
      sessionIdentity = identity;
      resetLaneEphemeral();
    },
  );

  return {
    maintenance,
    reports,
    scope,
    view,
    scanResult,
    maintenanceReports,
    refresh,
    scanAll,
    summaryCells,
    fixedSinceScan,
    resolvedLane,
    tabItems,
    laneCounts,
    rows,
    brokenRows,
    missingOnDisk,
    untracked,
    progress,
    running,
    batchError,
    logError,
    failure,
    scanStopping,
    stopScan,
    rename,
    tag,
    clearStale,
    duplicateGroups,
    dupeKeeper,
    pickDupeKeeper,
    confirmDropDupe,
    dropOtherDuplicateCopies,
    dupeKey,
    dropDuplicate,
    missingForPath,
    fileIt,
    remove,
    filingPath,
    nameCount,
    rescuedCount,
    startRename,
    startFileAll,
    stop,
    check,
    refreshTracklist,
    apply,
    applyBulk,
    applyRetag,
    applyDelete,
    applyClearStale,
    bulkStaleClears,
    setApplyRetag,
    setApplyDelete,
    setApplyClearStale,
    applyStopping,
    stopApply,
    applyLabel,
    applySettled,
    canApplySelected,
    isRowSettling,
    auditRowKey,
    missingRowKey,
    untrackedRowKey,
    orphanRowKey,
    dupeGroupRowKey,
    droppingDupes,
    openMaintenanceReport,
    reportOpenError,
    applyNote,
    displayPath,
    libraryRoot,
    dupeInspector,
    extraInspector,
    extraSelection,
    openDupeInspector,
    closeDupeInspector,
    openExtraInspector,
    closeExtraInspector,
    setExtraSelected,
    deleteExtraSelection,
    orphanFolders,
    orphanInspector,
    openOrphanInspector,
    closeOrphanInspector,
    setOrphanScope,
    setOrphanTitle,
    selectOrphanDiscogs,
    adoptOrphan,
    confirmDelete,
    errorMessage,
    files,
    classLabel,
    classTone,
    isName,
    isTag,
  };
};

export type MaintenancePageContext = ReturnType<typeof useMaintenancePage>;

const isName = (row: HealthRowDto) => row.class === "name_wrong";
const isTag = (row: HealthRowDto) => row.class === "tag_wrong" || row.class === "no_title_tag";

const classLabel = (cls: string): string =>
  cls.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase());

const classTone = (cls: string): PillTone => {
  switch (cls) {
    case "name_wrong":
    case "tag_wrong":
    case "no_title_tag":
    case "title_wrong":
      return "bad";
    default:
      return "warn";
  }
};
