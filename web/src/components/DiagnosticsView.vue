<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import {
  fetchDoctor,
  fetchDoctorBundle,
  fetchDoctorIntegrity,
  fetchServerLog,
  fetchSlskdLog,
  type CheckStatus,
  type DoctorCheck,
  type DoctorReport,
} from "../api.ts";
import { errorMessageFor } from "../format.ts";
import AppIcon from "./AppIcon.vue";

// Diagnostics answers one question: is the machinery sound? Monitor answers "what is happening", which is different.
//
// Two rules shape this page, both learned from a session that produced three false alarms:
//  - every check shows its evidence, never just a colour, because a verdict without its numbers cannot be argued with;
//  - anything that can legitimately be quiet says "idle", not "fail".

const props = defineProps<{ emailTo: string }>();

const report = ref<DoctorReport | null>(null);
const loading = ref(true);
const error = ref<string | null>(null);
const integrity = ref<DoctorCheck | null>(null);
const integrityRunning = ref(false);

// The export form. The note is free text and goes into the zip; the email body is built from it.
const note = ref("");
const exporting = ref(false);
const exportError = ref<string | null>(null);
const savedFilename = ref<string | null>(null);
const slskdLog = ref<string | null>(null);
const slskdLogError = ref<string | null>(null);
const serverLog = ref<string | null>(null);
const serverLogError = ref<string | null>(null);

const STATUS_LABEL: Record<CheckStatus, string> = {
  ok: "OK",
  warn: "Warning",
  fail: "Failed",
  skipped: "Skipped",
  idle: "Idle",
};

const STATUS_TONE: Record<CheckStatus, string> = {
  ok: "tone-done",
  warn: "tone-attention",
  fail: "tone-failed",
  skipped: "tone-waiting",
  idle: "tone-waiting",
};

const loadSlskdLog = async (): Promise<void> => {
  slskdLogError.value = null;
  try {
    const body = await fetchSlskdLog(80);
    slskdLog.value = body.excerpt.trim() === "" ? null : body.excerpt;
  } catch (cause) {
    slskdLogError.value = errorMessageFor(cause, "Could not read the Soulseek engine log.");
    slskdLog.value = null;
  }
};

const copySlskdLog = async (): Promise<void> => {
  if (slskdLog.value === null) return;
  try {
    await navigator.clipboard.writeText(slskdLog.value);
  } catch {
  slskdLogError.value = "Could not copy to the clipboard.";
  }
};

const loadServerLog = async (): Promise<void> => {
  serverLogError.value = null;
  try {
    const body = await fetchServerLog(80);
    serverLog.value = body.found ? body.excerpt.trim() : null;
  } catch (cause) {
    serverLogError.value = errorMessageFor(cause, "Could not read the API log.");
    serverLog.value = null;
  }
};

const load = async (): Promise<void> => {
  loading.value = true;
  try {
    const [doctor] = await Promise.all([
      fetchDoctor(),
      runIntegrity().catch(() => undefined),
      loadServerLog(),
    ]);
    report.value = doctor;
    error.value = null;
    const soulseek = report.value.checks.find((check) => check.id === "slskd.api");
    if (soulseek !== undefined && soulseek.status !== "ok") await loadSlskdLog();
    else slskdLog.value = null;
  } catch (cause) {
    error.value = errorMessageFor(cause, "Could not run the checks.");
  } finally {
    loading.value = false;
  }
};

const runIntegrity = async (): Promise<void> => {
  integrityRunning.value = true;
  try {
    integrity.value = await fetchDoctorIntegrity();
    error.value = null;
  } catch (cause) {
    error.value = errorMessageFor(cause, "The integrity check could not run.");
  } finally {
    integrityRunning.value = false;
  }
};

const checks = computed<DoctorCheck[]>(() => {
  const all = [...(report.value?.checks ?? [])];
  if (integrity.value !== null) all.unshift(integrity.value);
  return all;
});

const counts = computed(() => {
  const tally: Record<CheckStatus, number> = { ok: 0, warn: 0, fail: 0, skipped: 0, idle: 0 };
  for (const check of checks.value) tally[check.status] += 1;
  return tally;
});

const headline = computed(() => {
  const overall = report.value?.overall ?? "idle";
  if (overall === "fail") return "Something needs attention.";
  if (overall === "warn") return "Working, with a few things worth knowing.";
  return "Everything checks out.";
});

const emailSubject = computed(() => {
  const overall = report.value?.overall ?? "unknown";
  return `darksoulseek diagnostics — ${overall} — v${report.value?.appVersion ?? "?"}`;
});

// The body is built from the checks so the person receiving the email can triage without opening the zip.
const emailBody = computed(() => {
  const lines: string[] = [];
  lines.push("Hello,");
  lines.push("");
  lines.push(note.value.trim() === "" ? "(no description given)" : note.value.trim());
  lines.push("");
  lines.push("--- diagnostics ---");
  lines.push(`Generated: ${report.value?.generatedAt ?? "?"}`);
  lines.push(`App version: ${report.value?.appVersion ?? "?"}`);
  lines.push(`Overall: ${report.value?.overall ?? "?"}`);
  lines.push("");
  for (const check of checks.value) {
    lines.push(`[${check.status.toUpperCase()}] ${check.label}: ${check.detail}`);
  }
  lines.push("");
  lines.push("The full report is attached as a zip.");
  return lines.join("\n");
});

// Saving the file and opening the mail client are two separate actions on purpose: a browser cannot attach a file to
// a mailto, so the user attaches the zip they just saved. Better to say that plainly than to promise an attachment.
const exportReport = async (): Promise<void> => {
  exporting.value = true;
  exportError.value = null;
  savedFilename.value = null;
  try {
    const { filename, blob } = await fetchDoctorBundle(note.value);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    URL.revokeObjectURL(url);
    savedFilename.value = filename;
  } catch (cause) {
    exportError.value = errorMessageFor(cause, "The report could not be exported.");
  } finally {
    exporting.value = false;
  }
};

const mailtoHref = computed(
  () => `mailto:${props.emailTo}?subject=${encodeURIComponent(emailSubject.value)}&body=${encodeURIComponent(emailBody.value)}`,
);

onMounted(() => void load());
</script>

<template>
  <section class="diagnostics page-surface">
    <header class="diag-head">
      <div>
        <h2>Diagnostics</h2>
        <p class="muted">
          Checks every layer of the app and shows the numbers behind each answer. Nothing here changes your library.
        </p>
      </div>
      <button type="button" :disabled="loading" @click="load">
        <AppIcon name="refresh" />
        {{ loading ? "Checking…" : "Run checks again" }}
      </button>
    </header>

    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <template v-if="report !== null">
      <p class="diag-headline" :class="STATUS_TONE[report.overall]">{{ headline }}</p>
      <p class="muted diag-meta">
        v{{ report.appVersion }} · {{ report.platform }} · Node {{ report.nodeVersion }} ·
        {{ report.generatedAt.replace("T", " ").replace("Z", " UTC") }}
      </p>

      <table class="diag-table">
        <thead>
          <tr>
            <th scope="col">Check</th>
            <th scope="col">Result</th>
            <th scope="col">Detail</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="check in checks" :key="check.id">
            <th scope="row">{{ check.label }}</th>
            <td>
              <span class="pill" :class="STATUS_TONE[check.status]">{{ STATUS_LABEL[check.status] }}</span>
            </td>
            <td>
              <span>{{ check.detail }}</span>
              <!-- Evidence is always available: a verdict you cannot inspect is a verdict you cannot trust. -->
              <details class="diag-evidence">
                <summary>What it looked at ({{ check.durationMs }} ms)</summary>
                <pre>{{ JSON.stringify(check.evidence, null, 2) }}</pre>
              </details>
            </td>
          </tr>
        </tbody>
      </table>

      <p class="muted diag-tally">
        {{ counts.ok }} ok · {{ counts.warn }} warning · {{ counts.fail }} failed · {{ counts.idle }} idle ·
        {{ counts.skipped }} skipped
      </p>

      <section v-if="serverLog !== null || serverLogError" class="diag-panel">
        <h3>API log</h3>
        <p class="muted">Tail of server.log (stdout from the API process). The export zip includes a longer slice.</p>
        <details class="diag-evidence" open>
          <summary>Log excerpt</summary>
          <pre v-if="serverLog !== null">{{ serverLog }}</pre>
        </details>
        <p v-if="serverLogError" class="error" role="alert">{{ serverLogError }}</p>
      </section>

      <section v-if="slskdLog !== null || slskdLogError" class="diag-panel">
        <h3>Soulseek engine log</h3>
        <p class="muted">Last lines from slskd.log on this machine (passwords redacted).</p>
        <details class="diag-evidence" open>
          <summary>Log excerpt</summary>
          <pre v-if="slskdLog !== null">{{ slskdLog }}</pre>
        </details>
        <button v-if="slskdLog !== null" type="button" @click="copySlskdLog">Copy log</button>
        <p v-if="slskdLogError" class="error" role="alert">{{ slskdLogError }}</p>
      </section>

      <section class="diag-panel">
        <h3>Database integrity</h3>
        <p class="muted">
          Runs with the sweep above and is included in the export zip. You can run it again if the database changed since
          this page opened.
        </p>
        <button type="button" :disabled="integrityRunning" @click="runIntegrity">
          <AppIcon name="search" />
          {{ integrityRunning ? "Scanning…" : "Run again" }}
        </button>
      </section>

      <section class="diag-panel">
        <h3>Send a report</h3>
        <p class="muted">
          Builds a zip with this report, integrity, activity, API and Soulseek log tails (including rotated .1 files), and
          whatever you write below. No passwords or API keys. Save it, then attach it to the email that opens.
        </p>
        <label class="diag-note">
          <span>What went wrong?</span>
          <textarea v-model="note" rows="3" placeholder="What you were doing when it happened."></textarea>
        </label>
        <div class="diag-actions">
          <button type="button" :disabled="exporting" @click="exportReport">
            <AppIcon name="download" />
            {{ exporting ? "Building the zip…" : "Build the zip" }}
          </button>
          <a class="diag-mail" :href="mailtoHref">
            <AppIcon name="link" />
            Write the email
          </a>
        </div>
        <p v-if="savedFilename !== null" class="muted" role="status">
          Saved {{ savedFilename }} to your downloads. Attach it to the email before sending.
        </p>
        <p v-if="exportError" class="error" role="alert">{{ exportError }}</p>
      </section>
    </template>
  </section>
</template>

<style scoped>
.diagnostics {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.diag-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
}

.diag-head h2 {
  margin: 0 0 4px;
  font-size: var(--type-title-sm);
}

.diag-headline {
  margin: 0;
  font-size: var(--type-body);
  font-weight: 620;
}

.diag-meta {
  margin: -8px 0 0;
  font-size: var(--control-font);
}

.diag-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--control-font);
}

.diag-table th,
.diag-table td {
  text-align: left;
  vertical-align: top;
  padding: 8px 10px;
  border-bottom: 0.5px solid var(--hairline);
}

.diag-table thead th {
  font-weight: 600;
  color: var(--muted);
  font-size: var(--type-caption);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.diag-table tbody th {
  font-weight: 560;
  white-space: nowrap;
}

.diag-evidence {
  margin-top: 4px;
}

.diag-evidence summary {
  cursor: pointer;
  color: var(--muted);
  font-size: var(--type-caption);
}

.diag-evidence pre {
  margin: 6px 0 0;
  padding: 8px;
  max-height: 260px;
  overflow: auto;
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--bg) 60%, var(--panel-2));
  font-size: var(--type-caption);
}

.diag-tally {
  margin: 0;
  font-size: var(--type-caption);
}

.diag-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 14px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--panel-2) 88%, var(--bg));
}

.diag-panel h3 {
  margin: 0;
  font-size: var(--type-body);
}

.diag-note {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: var(--control-font);
}

.diag-note textarea {
  resize: vertical;
  padding: 8px;
  font: inherit;
}

.diag-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.diag-mail {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  min-height: 32px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-sm);
  text-decoration: none;
  color: var(--fg);
}

.diag-mail:hover {
  background: color-mix(in srgb, var(--panel-2) 70%, var(--bg));
}
</style>
