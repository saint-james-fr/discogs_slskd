<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import {
  checkSetup,
  fetchSlskdLog,
  fetchSoulseekSignIn,
  saveSoulseekSignIn,
  slskdReconnectFromSettings,
  slskdRestartEngineFromSettings,
  type SetupCheck,
} from "../api.ts";
import { useServerRestart } from "../composables/use-server-restart.ts";
import { errorMessageFor } from "../format.ts";
import AppIcon from "./AppIcon.vue";
import PortForwardGuide from "./PortForwardGuide.vue";

const { canRelaunchApp, isRestarting, restartFailed, relaunchAppNow } = useServerRestart();

const connectionCheck = ref<SetupCheck | null>(null);
const statusBusy = ref(false);
const statusError = ref<string | null>(null);

const savedUsername = ref("");
const username = ref("");
const password = ref("");
const showPassword = ref(false);
const signInLoadError = ref<string | null>(null);
const signInBusy = ref(false);
const signInError = ref<string | null>(null);
const needsReplaceConfirm = ref(false);
const savedPendingRelaunch = ref(false);

const engineBusy = ref(false);
const engineNotice = ref<string | null>(null);
const engineError = ref<string | null>(null);

const logBusy = ref(false);
const logText = ref<string | null>(null);
const logPath = ref<string | null>(null);
const logError = ref<string | null>(null);

const signInDirty = computed(
  () => username.value.trim() !== savedUsername.value.trim() || password.value !== "",
);

const signInSavable = computed(
  () => signInDirty.value && username.value.trim() !== "" && password.value !== "",
);

const slskdPillClass = computed((): string => {
  const check = connectionCheck.value;
  if (check === null) return "tone-neutral";
  if (check.slskd.severity === "ok") return "tone-done";
  if (check.slskd.severity === "pending") return "tone-waiting";
  return "tone-failed";
});

const slskdPillLabel = computed((): string => {
  const check = connectionCheck.value;
  if (check === null) return "…";
  if (check.slskd.loggedIn) return "Signed in";
  if (check.slskd.connecting) return "Signing in";
  return "Not ready";
});

const refreshStatus = async (): Promise<void> => {
  if (statusBusy.value) return;
  statusBusy.value = true;
  statusError.value = null;
  try {
    connectionCheck.value = await checkSetup();
  } catch (error) {
    statusError.value = errorMessageFor(error, "Could not refresh status.");
  } finally {
    statusBusy.value = false;
  }
};

const loadSignIn = async (): Promise<void> => {
  signInLoadError.value = null;
  try {
    const view = await fetchSoulseekSignIn();
    savedUsername.value = view.username;
    username.value = view.username;
    password.value = "";
    showPassword.value = false;
  } catch (error) {
    signInLoadError.value = errorMessageFor(error, "Could not load Soulseek sign-in.");
  }
};

const loadLog = async (): Promise<void> => {
  logBusy.value = true;
  logError.value = null;
  try {
    const body = await fetchSlskdLog(80);
    logPath.value = body.path;
    logText.value = body.found ? body.excerpt.trim() : null;
  } catch (error) {
    logError.value = errorMessageFor(error, "Could not read the engine log.");
    logText.value = null;
  } finally {
    logBusy.value = false;
  }
};

const copyLog = async (): Promise<void> => {
  if (logText.value === null) return;
  try {
    await navigator.clipboard.writeText(logText.value);
  } catch {
    logError.value = "Could not copy to the clipboard.";
  }
};

const saveSignIn = async (confirmReplace = false): Promise<void> => {
  if (signInBusy.value || !signInSavable.value) return;
  signInBusy.value = true;
  signInError.value = null;
  try {
    await saveSoulseekSignIn({
      username: username.value.trim(),
      password: password.value,
      confirmReplace: confirmReplace || undefined,
    });
    needsReplaceConfirm.value = false;
    savedUsername.value = username.value.trim();
    password.value = "";
    showPassword.value = false;
    savedPendingRelaunch.value = true;
  } catch (error) {
    const raw = error instanceof Error ? error.message : "";
    needsReplaceConfirm.value = raw.includes("already set up");
    signInError.value = errorMessageFor(error, "Could not save sign-in.");
  } finally {
    signInBusy.value = false;
  }
};

const runReconnect = async (): Promise<void> => {
  if (engineBusy.value) return;
  engineBusy.value = true;
  engineError.value = null;
  engineNotice.value = null;
  try {
    const result = await slskdReconnectFromSettings();
    engineNotice.value = result.link.loggedIn
      ? `Signed in (${result.link.state}).`
      : `Still not signed in (${result.link.state}). Try restart engine next.`;
    await refreshStatus();
    await loadLog();
  } catch (error) {
    engineError.value = errorMessageFor(error, "Reconnect failed.");
  } finally {
    engineBusy.value = false;
  }
};

const runRestartEngine = async (): Promise<void> => {
  if (engineBusy.value) return;
  engineBusy.value = true;
  engineError.value = null;
  engineNotice.value = null;
  try {
    const result = await slskdRestartEngineFromSettings();
    engineNotice.value = result.link.loggedIn
      ? `${result.message ?? "Restarted."} Signed in (${result.link.state}).`
      : `${result.message ?? "Restarted."} Still not signed in (${result.link.state}) — check username and password, then relaunch the app.`;
    await refreshStatus();
    await loadLog();
    if (result.link.loggedIn) savedPendingRelaunch.value = false;
  } catch (error) {
    engineError.value = errorMessageFor(error, "Engine restart failed.");
  } finally {
    engineBusy.value = false;
  }
};

const runRelaunchApp = (): void => {
  void relaunchAppNow().then((ok) => {
    if (ok) savedPendingRelaunch.value = false;
  });
};

onMounted(() => {
  void refreshStatus();
  void loadSignIn();
  void loadLog();
});
</script>

<template>
  <section class="settings-page soulseek-engine">
    <h2 id="settings-soulseek-engine"><AppIcon name="refresh" /> Soulseek engine</h2>
    <p class="when">
      Connection status, sign-in, fixes when Soulseek stays on “Signing in”, and the live engine log.
    </p>

    <div class="engine-card connection-card">
      <div class="engine-card-head">
        <h3>Connection</h3>
        <button type="button" class="compact" :disabled="statusBusy" @click="refreshStatus">
          <AppIcon name="refresh" />
          {{ statusBusy ? "Checking…" : "Refresh" }}
        </button>
      </div>
      <div v-if="connectionCheck" class="connection-badges" role="list">
        <article class="connection-badge" role="listitem">
          <span class="badge-label">Soulseek</span>
          <span class="pill pill-compact" :class="slskdPillClass">{{ slskdPillLabel }}</span>
          <span class="badge-detail" :title="connectionCheck.slskd.detail">{{ connectionCheck.slskd.detail }}</span>
        </article>
        <article class="connection-badge" role="listitem">
          <span class="badge-label">Inbound port</span>
          <span class="pill pill-compact" :class="connectionCheck.port.reachable ? 'tone-done' : 'tone-attention'">
            {{ connectionCheck.port.reachable ? "Open" : "Closed" }}
          </span>
          <span class="badge-detail" :title="connectionCheck.port.detail">{{ connectionCheck.port.detail }}</span>
        </article>
      </div>
      <PortForwardGuide
        v-if="connectionCheck && !connectionCheck.port.reachable"
        :platform="connectionCheck.platform"
        :open="true"
      />
      <p v-if="statusError" class="error" role="alert">{{ statusError }}</p>
    </div>

    <div class="engine-card">
      <h3>Soulseek sign-in</h3>
      <p class="muted">
        Your Soulseek network username and password. Stored only in <code>.env</code> on this computer — not Discogs,
        not your Mac password.
      </p>
      <p v-if="signInLoadError" class="error" role="alert">{{ signInLoadError }}</p>
      <div class="sign-in-fields">
        <label class="field stack">
          <span>Username</span>
          <input
            v-model="username"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="Soulseek username"
          />
        </label>
        <label class="field stack">
          <span>Password</span>
          <div class="password-row">
            <input
              v-model="password"
              :type="showPassword ? 'text' : 'password'"
              autocomplete="new-password"
              placeholder="Enter password to save (retype even if unchanged)"
            />
            <button type="button" class="ghost compact" @click="showPassword = !showPassword">
              {{ showPassword ? "Hide" : "Show" }}
            </button>
          </div>
        </label>
      </div>
      <p v-if="signInDirty && !signInSavable" class="muted">Enter your password to save changes.</p>
      <div v-if="signInSavable || needsReplaceConfirm" class="sign-in-actions">
        <button type="button" class="primary" :disabled="signInBusy" @click="saveSignIn(needsReplaceConfirm)">
          {{ signInBusy ? "Saving…" : needsReplaceConfirm ? "Replace sign-in and save" : "Save sign-in" }}
        </button>
        <p v-if="needsReplaceConfirm" class="muted">
          This install uses a different Soulseek account today. Saving switches to the username above.
        </p>
      </div>
      <p v-else-if="signInDirty" class="notice" role="status">Unsaved changes — sign-in will not update until you save.</p>
      <p v-if="signInError" class="error" role="alert">{{ signInError }}</p>
      <div v-if="savedPendingRelaunch || (signInDirty && signInSavable)" class="relaunch-prompt" role="status">
        <p class="muted">
          <template v-if="savedPendingRelaunch">
            Sign-in saved. Relaunch the app so the server and engine reload it — otherwise the old sign-in stays active.
          </template>
          <template v-else>After saving, relaunch the app or changes will not take effect.</template>
        </p>
        <button type="button" :disabled="!canRelaunchApp || isRestarting || signInDirty" @click="runRelaunchApp">
          <AppIcon name="refresh" />
          {{ isRestarting ? "Relaunching…" : "Relaunch app" }}
        </button>
        <p v-if="!canRelaunchApp" class="muted">
          Quit darksoulseek from the menu bar and open it again. Closing the window is not enough.
        </p>
      </div>
      <p v-if="restartFailed" class="error" role="alert">
        Could not relaunch. Quit darksoulseek from the menu bar and open it again.
      </p>
    </div>

    <div class="engine-card">
      <h3>Fix connection</h3>
      <p class="muted">
        When slskd answers but Soulseek stays “Disconnected” or “Signing in” forever, try these before reinstalling.
      </p>
      <div class="engine-actions">
        <div class="action-row">
          <button type="button" :disabled="engineBusy" @click="runReconnect">
            <AppIcon name="refresh" />
            {{ engineBusy ? "Working…" : "Reconnect Soulseek network" }}
          </button>
          <p>Disconnect and sign in again without quitting the engine.</p>
        </div>
        <div class="action-row">
          <button type="button" :disabled="engineBusy" @click="runRestartEngine">
            <AppIcon name="save" />
            Restart Soulseek engine
          </button>
          <p>Reloads saved sign-in from disk (same as quitting and reopening the packaged app).</p>
        </div>
      </div>
      <p v-if="engineNotice" class="notice success" role="status">{{ engineNotice }}</p>
      <p v-if="engineError" class="error" role="alert">{{ engineError }}</p>
    </div>

    <div class="engine-card">
      <div class="engine-card-head">
        <h3>Engine log</h3>
        <div class="engine-log-actions">
          <button type="button" :disabled="logBusy" @click="loadLog">
            <AppIcon name="refresh" />
            {{ logBusy ? "Loading…" : "Refresh log" }}
          </button>
          <button v-if="logText !== null" type="button" :disabled="logBusy" @click="copyLog">Copy</button>
        </div>
      </div>
      <p class="muted">Last 80 lines. Passwords are redacted. Look for <code>INVALIDPASS</code> or login errors.</p>
      <pre v-if="logText !== null" class="engine-log">{{ logText }}</pre>
      <template v-else-if="!logBusy">
        <p class="muted">No log lines yet.</p>
        <p v-if="logPath" class="muted log-hint">
          Expected at <code class="path">{{ logPath }}</code> once the engine has started.
        </p>
      </template>
      <p v-if="logError" class="error" role="alert">{{ logError }}</p>
    </div>
  </section>
</template>

<style scoped>
.engine-card {
  margin-top: 1rem;
  padding: 1rem 1.1rem;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-sm);
  background: color-mix(in srgb, var(--bg) 55%, var(--panel-2));
}

.engine-card + .engine-card {
  margin-top: 1.25rem;
}

.engine-card h3 {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
}

.engine-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 0.35rem;
}

.connection-badges {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 0.5rem;
}

.connection-badge {
  display: grid;
  grid-template-columns: 6.5rem minmax(0, max-content) minmax(0, 1fr);
  gap: 8px 10px;
  align-items: center;
}

@media (max-width: 640px) {
  .connection-badge {
    grid-template-columns: 1fr;
    gap: 4px;
  }
}

.badge-label {
  font-size: 12px;
  color: var(--muted);
}

.pill-compact {
  font-size: 11px;
  line-height: 16px;
  padding: 0 6px;
  font-weight: 600;
}

.badge-detail {
  font-size: 12px;
  line-height: 1.35;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sign-in-fields {
  margin-top: 0.65rem;
  max-width: 28rem;
}

.field.stack {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0 0 12px;
  font-size: 14px;
}

.field.stack span {
  color: var(--muted);
  font-size: 13px;
}

.field input {
  min-height: 32px;
  padding: 0 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: 6px;
  font: inherit;
  font-size: 13px;
  background: var(--surface);
  color: var(--text);
}

.password-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.password-row input {
  flex: 1;
  min-width: 0;
}

.password-row button.compact {
  flex: none;
  white-space: nowrap;
}

.sign-in-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 0.25rem;
}

.relaunch-prompt {
  margin-top: 0.85rem;
  padding-top: 0.85rem;
  border-top: 0.5px solid var(--hairline);
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.engine-actions {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 0.75rem;
}

.engine-actions .action-row {
  display: grid;
  grid-template-columns: minmax(0, max-content) minmax(0, 1fr);
  gap: 12px 16px;
  align-items: start;
}

@media (max-width: 560px) {
  .engine-actions .action-row {
    grid-template-columns: 1fr;
  }
}

.engine-actions .action-row p {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--muted);
  padding-top: 0.35rem;
}

.engine-log-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.engine-log {
  margin-top: 0.75rem;
  max-height: 16rem;
  overflow: auto;
  font-size: 0.75rem;
  line-height: 1.35;
  white-space: pre-wrap;
  word-break: break-word;
  padding: 0.65rem 0.75rem;
  border-radius: var(--r-sm);
  background: var(--bg);
  border: 0.5px solid var(--hairline);
}

.log-hint {
  margin-top: 0.35rem;
  font-size: 12px;
}

.path {
  font-size: 12px;
  word-break: break-all;
}
</style>