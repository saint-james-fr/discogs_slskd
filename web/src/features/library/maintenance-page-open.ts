import { commands, errorMessage } from "@/shared/ipc";
import { revealInFileManager } from "@/shared/ipc/native";
import { inShell } from "@/shared/ipc/transport";

import { reportStemFromPath } from "./maintenance-display";

/** Open text in a new tab, or force a download when the popup is blocked. */
const openTextBlob = (text: string, type: string, downloadName: string): void => {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const popup = window.open(url, "_blank", "noopener");
  if (popup === null) {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = downloadName;
    anchor.rel = "noopener";
    anchor.click();
  }
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
};

export const openMaintenanceReportFile = async (
  format: "md" | "json",
  session: { reportPath: string; jsonPath: string },
): Promise<string | undefined> => {
  const path = format === "md" ? session.reportPath : session.jsonPath;
  const id = reportStemFromPath(path);
  if (inShell()) {
    await revealInFileManager(path);
    return undefined;
  }
  try {
    const text = await commands.readLibraryReport(id, format);
    const type = format === "md" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8";
    const extension = format === "md" ? "md" : "json";
    openTextBlob(text, type, `${id}.${extension}`);
    return undefined;
  } catch (error) {
    return errorMessage(error);
  }
};

export const openLibraryPathLog = async (
  kind: "deletes" | "renames",
  shellPath: string | undefined,
): Promise<string | undefined> => {
  if (shellPath !== undefined && shellPath !== "" && inShell()) {
    await revealInFileManager(shellPath);
    return undefined;
  }
  try {
    const text = await commands.readLibraryPathLog(kind);
    const name = kind === "deletes" ? "library-deletes.tsv" : "library-renames.tsv";
    if (text === "") {
      return `${name} is empty — nothing logged yet.`;
    }
    openTextBlob(text, "text/tab-separated-values;charset=utf-8", name);
    return undefined;
  } catch (error) {
    return errorMessage(error);
  }
};
