<script setup lang="ts">
import type { SetupCheck } from "../api.ts";
import { pathOf } from "../route.ts";
import PortForwardGuide from "./PortForwardGuide.vue";

defineProps<{
  check: SetupCheck;
  /** Show port guide when closed (wizard: always when closed; settings: in details below). */
  portGuideOpen?: boolean;
  showDiagnosticsLink?: boolean;
  /** Soulseek + inbound port only (engine troubleshooting page). */
  soulseekOnly?: boolean;
}>();

const diagnosticsHref = pathOf("diagnostics");
</script>

<template>
  <table class="setup-checks">
    <tbody>
      <tr v-if="!soulseekOnly">
        <th scope="row">Setup</th>
        <td>
          <span class="pill" :class="check.onboardingDone ? 'tone-done' : 'tone-attention'">
            {{ check.onboardingDone ? "Done" : "Incomplete" }}
          </span>
        </td>
        <td>{{ check.onboardingDone ? "First-run wizard finished" : "Finish setup to hunt" }}</td>
      </tr>

      <tr v-if="!soulseekOnly">
        <th scope="row">Downloads folder</th>
        <td>
          <span class="pill" :class="check.folders.downloadsOk ? 'tone-done' : 'tone-failed'">
            {{ check.folders.downloadsOk ? "OK" : "Problem" }}
          </span>
        </td>
        <td><code class="path" :title="check.folders.downloads">{{ check.folders.downloads }}</code></td>
      </tr>

      <tr v-if="!soulseekOnly">
        <th scope="row">Incomplete folder</th>
        <td>
          <span class="pill" :class="check.folders.incompleteOk ? 'tone-done' : 'tone-failed'">
            {{ check.folders.incompleteOk ? "OK" : "Problem" }}
          </span>
        </td>
        <td><code class="path" :title="check.folders.incomplete">{{ check.folders.incomplete }}</code></td>
      </tr>

      <tr v-if="!soulseekOnly">
        <th scope="row">Library folder</th>
        <td>
          <span class="pill" :class="check.folders.libraryOk ? 'tone-done' : 'tone-failed'">
            {{ check.folders.libraryOk ? "OK" : "Problem" }}
          </span>
        </td>
        <td><code class="path" :title="check.folders.library">{{ check.folders.library }}</code></td>
      </tr>

      <tr>
        <th scope="row">Soulseek</th>
        <td>
          <span
            class="pill"
            :class="check.slskd.severity === 'ok' ? 'tone-done' : check.slskd.severity === 'pending' ? 'tone-waiting' : 'tone-failed'"
          >
            {{ check.slskd.loggedIn ? "Signed in" : check.slskd.connecting ? "Signing in" : "Not ready" }}
          </span>
        </td>
        <td>{{ check.slskd.detail }}</td>
      </tr>

      <tr>
        <th scope="row">Inbound port</th>
        <td>
          <span class="pill" :class="check.port.reachable ? 'tone-done' : 'tone-attention'">
            {{ check.port.reachable ? "Open" : "Closed" }}
          </span>
        </td>
        <td>{{ check.port.detail }}</td>
      </tr>

      <tr v-if="!soulseekOnly">
        <th scope="row">Discogs</th>
        <td>
          <span class="pill" :class="check.discogs.configured ? 'tone-done' : 'tone-attention'">
            {{ check.discogs.configured ? "Connected" : "Optional" }}
          </span>
        </td>
        <td>
          {{
            check.discogs.configured
              ? `Signed in as ${check.discogs.username}`
              : "Not connected — CSV import still works"
          }}
        </td>
      </tr>
    </tbody>
  </table>

  <PortForwardGuide
    v-if="!check.port.reachable"
    :platform="check.platform"
    :open="portGuideOpen === true"
  />

  <p v-if="showDiagnosticsLink" class="muted">
    If something still looks wrong, open
    <a :href="diagnosticsHref">Diagnostics</a>
  </p>
</template>

<style scoped>
/* A real table, so the three columns line up down the page: the label, the status pill, and the detail. The old
   description list wrapped them inside one cell, which is why a long path dropped below its own pill and the left
   edge went jagged. */
.setup-checks {
  width: 100%;
  border-collapse: collapse;
  margin: 12px 0;
  font-size: 14px;
}
.setup-checks th {
  text-align: left;
  font-weight: 400;
  color: var(--muted);
  padding: 10px 16px 10px 0;
  /* Baseline, so the label sits level with the pill's text rather than with the top of its rounded box. */
  vertical-align: baseline;
  white-space: nowrap;
}
.setup-checks td {
  padding: 10px 0;
  vertical-align: baseline;
}
/* The status column is as wide as its widest pill and no wider, so the detail column starts at one x-position for
   every row — the whole point of the table. */
.setup-checks td:nth-child(2) {
  width: 1%;
  padding-right: 16px;
  white-space: nowrap;
}
.setup-checks tr + tr th,
.setup-checks tr + tr td {
  border-top: 0.5px solid var(--hairline);
}
.path {
  font-size: 12px;
  word-break: break-all;
  /* Wraps inside its own column instead of pushing the table wider than the panel. */
  overflow-wrap: anywhere;
}
</style>