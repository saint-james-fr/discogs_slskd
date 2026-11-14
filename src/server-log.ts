import { appendFileSync } from "node:fs";

import { readRotatedLogTail, UI_LOG_MAX_LINES, type ReadRotatedLogOptions } from "./log-excerpt.ts";
import { trimLogFileIfNeeded } from "./log-trim.ts";
import { serverLogPath } from "./paths.ts";

type ConsoleFn = typeof console.log;

const formatArgs = (args: unknown[]): string =>
  args
    .map((value) => {
      if (typeof value === "string") return value;
      if (value instanceof Error) return value.stack ?? value.message;
      try {
        return JSON.stringify(value);
      } catch {
        return String(value);
      }
    })
    .join(" ");

let activePath: string | null = null;
let installed = false;
let linesSinceTrimCheck = 0;
const TRIM_CHECK_EVERY_LINES = 200;

const writeLine = (level: string, text: string): void => {
  if (activePath === null) return;
  const line = `${new Date().toISOString()} [${level}] ${text}\n`;
  try {
    appendFileSync(activePath, line, "utf8");
    linesSinceTrimCheck += 1;
    if (linesSinceTrimCheck >= TRIM_CHECK_EVERY_LINES) {
      linesSinceTrimCheck = 0;
      trimLogFileIfNeeded(activePath);
    }
  } catch {
    // Disk full or permissions: stdout still works.
  }
};

// Every API process writes one rotated server.log next to app.db. Dev and packaged share the same path logic.
export const installServerLogging = (env: NodeJS.ProcessEnv = process.env): string => {
  if (installed && activePath !== null) return activePath;
  installed = true;
  activePath = serverLogPath(env);
  trimLogFileIfNeeded(activePath);
  const original: Record<"log" | "warn" | "error", ConsoleFn> = {
    log: console.log.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  };
  const wrap =
    (level: "info" | "warn" | "error", passthrough: ConsoleFn): ConsoleFn =>
    (...args: unknown[]) => {
      writeLine(level, formatArgs(args));
      passthrough(...args);
    };
  console.log = wrap("info", original.log);
  console.warn = wrap("warn", original.warn);
  console.error = wrap("error", original.error);
  return activePath;
};

export const readServerLogExcerpt = (
  env: NodeJS.ProcessEnv = process.env,
  options: ReadRotatedLogOptions = {},
): string | null => readRotatedLogTail(serverLogPath(env), { lines: UI_LOG_MAX_LINES, ...options });