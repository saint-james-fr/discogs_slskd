import { execFile } from "node:child_process";

// A native folder picker, opened on the machine running this app.
//
// This works because the app is local: it binds 127.0.0.1 and is only ever opened from the same desktop
// as the server. A hosted version could not do this, and would fall back to typing a path.
//
// The dialog blocks until the user picks or cancels, so the request is long-lived. Cancelling is a normal
// outcome, not an error: every platform reports it as such in its own way, and all of them are mapped to
// `cancelled` here.

export type PickFolderResult =
  | { kind: "picked"; path: string }
  | { kind: "cancelled" }
  // No dialog can be shown: no GUI, or the helper program is missing. The text field is still usable.
  | { kind: "unavailable"; reason: string };

type Command = { file: string; args: string[] };

const quoteAppleScript = (text: string): string => text.replace(/\\/g, "\\\\").replace(/"/g, '\\"');

const darwinPicker = (start: string): Command => ({
  file: "osascript",
  args: [
    "-e",
    // `choose folder` is a standard macOS dialog. POSIX path of turns its alias into /Users/... form.
    `POSIX path of (choose folder with prompt "Choose a folder" default location POSIX file "${quoteAppleScript(start)}")`,
  ],
});

// zenity (GNOME) and kdialog (KDE) are the two that ship by default on desktop Linux.
const linuxPicker = (start: string): Command => ({
  file: "zenity",
  args: ["--file-selection", "--directory", `--filename=${start.endsWith("/") ? start : `${start}/`}`],
});

// WinForms needs a single-threaded apartment, which Windows PowerShell has but a future pwsh may not, so the flag
// is explicit. Warnings are sent to stderr on purpose: pickFolder merges stdout and stderr and reads the last
// line as the path, so anything informational printed to stdout would be mistaken for the answer.
const windowsPicker = (start: string): Command => ({
  file: "powershell.exe",
  args: [
    "-NoProfile",
    "-STA",
    "-Command",
    [
      "$ErrorActionPreference = 'Stop';",
      "Add-Type -AssemblyName System.Windows.Forms;",
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog;",
      "$d.Description = 'Choose a folder';",
      "$d.ShowNewFolderButton = $true;",
      `if (Test-Path -LiteralPath '${start.replace(/'/g, "''")}') { $d.SelectedPath = '${start.replace(/'/g, "''")}' };`,
      // Written explicitly rather than via the pipeline so no other object can share the stream.
      "if ($d.ShowDialog() -eq 'OK') { [Console]::Out.WriteLine($d.SelectedPath) } else { exit 1 }",
    ].join(" "),
  ],
});

const pickerFor = (platform: NodeJS.Platform, start: string): Command | null => {
  if (platform === "darwin") return darwinPicker(start);
  if (platform === "win32") return windowsPicker(start);
  if (platform === "linux") return linuxPicker(start);
  return null;
};

// Cancelling exits non-zero on every platform, and macOS prints "User canceled." on stderr.
const looksCancelled = (output: string): boolean => /user cancel|user cancel/i.test(output) || output.trim() === "";

export const pickFolder = async (
  startDir: string,
  platform: NodeJS.Platform = process.platform,
): Promise<PickFolderResult> => {
  const command = pickerFor(platform, startDir);
  if (command === null) {
    return { kind: "unavailable", reason: `No folder dialog is available on ${platform}.` };
  }
  return new Promise((resolve) => {
    execFile(
      command.file,
      command.args,
      // Long, because the user may take a while. The picker waits for them, not the other way round.
      { timeout: 5 * 60_000 },
      (error, stdout, stderr) => {
        // On success stdout is the answer and nothing else: PowerShell can emit a warning on stderr (a missing
        // profile, a deprecation notice), and appending it would turn the picked path into "<path>\n<warning>".
        if (error === null) {
          const path = stdout.trim().split(/\r?\n/).pop()?.trim() ?? "";
          if (path !== "") {
            resolve({ kind: "picked", path });
            return;
          }
          resolve({ kind: "cancelled" });
          return;
        }
        const output = `${stdout}${stderr}`.trim();
        // ENOENT: the helper program is not installed (zenity on a bare Linux, for example).
        if ("code" in error && error.code === "ENOENT") {
          resolve({ kind: "unavailable", reason: `${command.file} is not installed.` });
          return;
        }
        if ("killed" in error && error.killed === true) {
          resolve({ kind: "cancelled" });
          return;
        }
        resolve(looksCancelled(output) ? { kind: "cancelled" } : { kind: "unavailable", reason: output });
      },
    );
  });
};
