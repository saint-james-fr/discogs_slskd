<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useIntervalFn } from "@vueuse/core";

import { checkSetup, fetchOnboarding, pickFolder, runSetup, type SetupCheck, type SetupState } from "../api.ts";
import SetupStatusPanel from "./SetupStatusPanel.vue";
import { errorMessageFor } from "../format.ts";
import type { QualityTier } from "../../../src/search/audio.ts";
import { MAX_FREE_DISK_GB, MIN_FREE_DISK_GB } from "../../../src/settings/disk-space-settings.ts";
import AppBrand from "./AppBrand.vue";
import AppIcon from "./AppIcon.vue";

// First launch. Four steps with only the important values: everything
// else has a working default. The one thing it cannot do is forward port 50300, so that step offers a
// button that checks it instead.
const emit = defineEmits<{ done: [] }>();

const STEP_TITLES = ["Folders", "Soulseek", "Discogs", "Preferences"] as const;
type Step = 0 | 1 | 2 | 3;

const state = ref<SetupState | null>(null);
const step = ref<Step>(0);
const loadError = ref<string | null>(null);


const downloadsDir = ref("");
const incompleteDir = ref("");
const libraryDir = ref("");
const soulseekUsername = ref("");
const soulseekPassword = ref("");
const discogsUsername = ref("");
const discogsToken = ref("");
// Step 3. Both are optional: the floor defaults to "anything", and the sync is a one-shot the user opts into.
const floorTier = ref<QualityTier | null>(null);
const syncDiscogsNow = ref(false);
// Prefilled at the default the app ships with, so the choice is a review rather than a blank box.
const minFreeDiskGb = ref(50);
// Whether the previous step collected Discogs details, so the startup-sync choice is not offered when it cannot work.
const discogsConfigured = computed(() => discogsUsername.value.trim() !== "" && discogsToken.value.trim() !== "");
// Which field has a dialog open, so its button can say so. One at a time: the dialog is modal.
const picking = ref<"downloads" | "incomplete" | "library" | null>(null);
// Set when no dialog can be shown at all, e.g. a server with no desktop session.
const pickerUnavailable = ref<string | null>(null);

const isSubmitting = ref(false);
const submitError = ref<string | null>(null);
const needsReplaceConfirm = ref(false);
const result = ref<{ ok: boolean; slskdReachable: boolean; message: string } | null>(null);
const check = ref<SetupCheck | null>(null);
const isChecking = ref(false);
// True while the shell replaces the server process, so the button can say what is happening.
const isRestarting = ref(false);
const restartFailed = ref(false);

// The quality floor, in the order the app ranks tiers. Null is "anything is fine", which is the default.
const FLOOR_CHOICES: { value: QualityTier | null; label: string }[] = [
  { value: null, label: "Anything" },
  { value: "mp3_low", label: "MP3 or better" },
  { value: "mp3_320", label: "MP3 320 or better" },
  { value: "alac", label: "Lossless only" },
];


onMounted(async () => {
  try {
    const loaded = await fetchOnboarding();
    state.value = loaded;
    downloadsDir.value = loaded.defaults.downloadsDir;
    incompleteDir.value = loaded.defaults.incompleteDir;
    libraryDir.value = loaded.defaults.libraryDir;
  } catch (error) {
    loadError.value = errorMessageFor(error, "Could not read the setup state.");
  }
});

// A path that is not absolute would be created relative to the app's working directory, which is not
// where the user means. Checked here so the message appears next to the field.
const isAbsolutePath = (value: string): boolean => value.trim().startsWith("/") || /^[A-Za-z]:[\\/]/.test(value.trim());

const foldersValid = computed(
  () =>
    isAbsolutePath(downloadsDir.value) && isAbsolutePath(incompleteDir.value) && isAbsolutePath(libraryDir.value),
);

const soulseekValid = computed(
  () => soulseekUsername.value.trim() !== "" && soulseekPassword.value.trim() !== "",
);

// Every step needs its own fields. Discogs and Preferences are optional.
const canContinue = computed(() => {
  if (step.value === 0) return foldersValid.value;
  if (step.value === 1) return soulseekValid.value;
  return true;
});

const next = (): void => {
  if (step.value < 3) step.value = (step.value + 1) as Step;
};

const back = (): void => {
  if (step.value > 0) step.value = (step.value - 1) as Step;
};

// Opens the native dialog on the machine running the server and writes the result into the field.
// Cancelling leaves the current value alone: it is a choice, not an error.
const browse = async (field: "downloads" | "incomplete" | "library", start: string): Promise<void> => {
  if (picking.value !== null) return;
  picking.value = field;
  pickerUnavailable.value = null;
  try {
    const picked = await pickFolder(start.trim());
    if (picked.kind === "picked") {
      if (field === "downloads") downloadsDir.value = picked.path;
      else if (field === "incomplete") incompleteDir.value = picked.path;
      else libraryDir.value = picked.path;
      return;
    }
    if (picked.kind === "unavailable") pickerUnavailable.value = picked.reason;
  } catch (error) {
    pickerUnavailable.value = errorMessageFor(error, "The folder dialog could not be opened.");
  } finally {
    picking.value = null;
  }
};

const submit = async (confirmReplace = false): Promise<void> => {
  if (isSubmitting.value || !canContinue.value) return;
  isSubmitting.value = true;
  submitError.value = null;
  try {
    const discogs =
      discogsUsername.value.trim() !== "" && discogsToken.value.trim() !== ""
        ? { username: discogsUsername.value.trim(), token: discogsToken.value.trim() }
        : null;
    result.value = await runSetup({
      downloadsDir: downloadsDir.value.trim(),
      incompleteDir: incompleteDir.value.trim(),
      libraryDir: libraryDir.value.trim(),
      soulseekUsername: soulseekUsername.value.trim(),
      soulseekPassword: soulseekPassword.value,
      discogs,
      preferences: { floorTier: floorTier.value, syncDiscogsNow: syncDiscogsNow.value, minFreeDiskGb: minFreeDiskGb.value },
      confirmReplace,
    });
    needsReplaceConfirm.value = false;
    // Run the connection and port check straight away, so the walkthrough is on screen without hunting for a button.
    await recheck();
  } catch (error) {
    const raw = error instanceof Error ? error.message : "";
    // The server refuses to overwrite a live install with another account. Offer the explicit choice.
    needsReplaceConfirm.value = raw.includes("already set up");
    submitError.value = errorMessageFor(error, "Setup failed.");
  } finally {
    isSubmitting.value = false;
  }
};

// Re-checks the connection and the forwarded port, so the user can fix one thing and see the tick without reloading.
const recheck = async (): Promise<void> => {
  if (isChecking.value) return;
  isChecking.value = true;
  try {
    check.value = await checkSetup();
  } catch (error) {
    submitError.value = errorMessageFor(error, "The check failed.");
  } finally {
    isChecking.value = false;
  }
};

// The shell owns the server process, so only it can read the fresh .env. Without the bridge, the user quits and reopens the app.
type ShellBridge = { restartServer?: () => Promise<boolean> };

const restartNow = async (): Promise<void> => {
  const bridge = (window as unknown as { darksoulseek?: ShellBridge }).darksoulseek;
  if (bridge?.restartServer === undefined) return;
  isRestarting.value = true;
  restartFailed.value = false;
  try {
    const healthy = await bridge.restartServer();
    if (healthy) {
      // The server is a fresh process; the page it is serving is one reload behind.
      window.location.reload();
      return;
    }
    restartFailed.value = true;
  } catch {
    restartFailed.value = true;
  } finally {
    isRestarting.value = false;
  }
};

const canRestart = computed(() => (window as unknown as { darksoulseek?: ShellBridge }).darksoulseek?.restartServer !== undefined);
</script>

<template>
  <main class="page setup">
    <AppBrand />
    <header class="page-header">
      <h1>Ready to hunt?</h1>
      <p class="muted intro">
        About five minutes. Everything runs inside the app; you pick folders,
        sign in to Soulseek, and set a few preferences. Nothing goes in a terminal.
        Search results need your router to forward <strong>TCP 50300</strong> inbound — the app checks that after setup.
      </p>
    </header>

    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>

    <!-- Finished: Soulseek either answered or it did not. Both are shown, with what to do next. -->
    <section v-if="result" class="block">
      <p :class="result.slskdReachable ? 'notice success' : 'notice'" role="status">{{ result.message }}</p>
      <p v-if="!result.slskdReachable" class="muted">
        Everything you typed is saved. Restart darksoulseek to finish, and you will not have to fill this in twice.
      </p>
      <!-- The server read .env before the wizard wrote it. Restarting is what connects it; the button
           does the whole thing, so there is nothing for the user to remember. -->
      <p v-if="result.slskdReachable && !restartFailed" class="muted">
        {{
          canRestart
            ? "One more click and you are ready to go."
            : "Quit darksoulseek from the menu bar and open it again to finish. Closing the window is not enough."
        }}
      </p>
      <div class="actions">
        <button v-if="canRestart && result.slskdReachable" type="button" class="primary" :disabled="isRestarting" @click="restartNow">
          <AppIcon name="refresh" />
          {{ isRestarting ? "Starting…" : "Start hunting" }}
        </button>
        <button type="button" :disabled="isChecking || isRestarting" @click="recheck">
          <AppIcon name="refresh" />
          {{ isChecking ? "Checking…" : "Check again" }}
        </button>
        <button v-if="!canRestart || !result.slskdReachable" type="button" class="primary" @click="emit('done')">
          <AppIcon name="download" />
          Open the app
        </button>
      </div>
      <p v-if="restartFailed" class="error" role="alert">
darksoulseek did not come back. Quit it from the menu bar and open it again. Your setup is saved.
      </p>
      <p v-if="check && !result.slskdReachable" class="muted">
        When Soulseek is not up yet, fix the router after you fully quit and reopen the app.
      </p>
      <SetupStatusPanel v-if="check" :check="check" :port-guide-open="check !== null && !check.port.reachable" />
    </section>

    <template v-else>
      <nav class="steps" aria-label="Setup steps">
        <span v-for="(title, index) in STEP_TITLES" :key="title" :class="{ active: index === step, done: index < step }">
          {{ index + 1 }}. {{ title }}
        </span>
      </nav>

      <!-- Step 0: the folders. They must exist before a download can be staged into them. -->
      <section v-if="step === 0" class="block">
        <p class="muted">
          Where downloads arrive and where finished albums are filed. The defaults are fine on most machines. Change
          them if you keep your music somewhere else.
        </p>
        <div class="field stack">
          <span>Downloads</span>
          <div class="path-row">
            <input v-model="downloadsDir" type="text" spellcheck="false" />
            <button type="button" :disabled="picking === 'downloads'" @click="browse('downloads', downloadsDir)">
              <AppIcon name="folder" />
              {{ picking === "downloads" ? "Choosing…" : "Browse…" }}
            </button>
          </div>
        </div>
        <div class="field stack">
          <span>Incomplete</span>
          <div class="path-row">
            <input v-model="incompleteDir" type="text" spellcheck="false" />
            <button type="button" :disabled="picking === 'incomplete'" @click="browse('incomplete', incompleteDir)">
              <AppIcon name="folder" />
              {{ picking === "incomplete" ? "Choosing…" : "Browse…" }}
            </button>
          </div>
        </div>
        <div class="field stack">
          <span>Library</span>
          <div class="path-row">
            <input v-model="libraryDir" type="text" spellcheck="false" />
            <button type="button" :disabled="picking === 'library'" @click="browse('library', libraryDir)">
              <AppIcon name="folder" />
              {{ picking === "library" ? "Choosing…" : "Browse…" }}
            </button>
          </div>
        </div>
        <!-- The picker needs a desktop session. Typing the path always works, so say so rather than only failing. -->
        <p v-if="pickerUnavailable" class="muted">
          The folder dialog is not available here ({{ pickerUnavailable }}). Type the path instead.
        </p>
        <p v-if="!foldersValid" class="error" role="alert">
          Each folder needs a full path, starting with a slash (or a drive letter on Windows).
        </p>
      </section>

      <!-- Step 1: the Soulseek account the app signs in with. A new username creates a new account. -->
      <section v-else-if="step === 1" class="block">
        <div class="soulseek-account" role="note">
          <p><strong>This signs in to the Soulseek network.</strong> Not Discogs. Not your Windows or Mac password.</p>
          <ul>
            <li>
              <strong>Recommended:</strong> pick a <em>new</em> username you do <em>not</em> use in SoulseekQt. Soulseek
              creates that account the first time you connect. Username and password are whatever you type below.
            </li>
            <li>
              <strong>Reusing SoulseekQt?</strong> Use the <em>same</em> Soulseek username and the
              <em>exact same</em> password as in SoulseekQt. One typo means “not connected” and hunts find nothing
              (<code>INVALIDPASS</code> in the engine log).
            </li>
            <li>SoulseekQt and darksoulseek can run at the same time with <em>different</em> Soulseek accounts.</li>
          </ul>
        </div>
        <label class="field stack">
          <span>Soulseek username</span>
          <input
            v-model="soulseekUsername"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="e.g. a new name, not necessarily your SoulseekQt nick"
          />
        </label>
        <label class="field stack">
          <span>Soulseek password</span>
          <input
            v-model="soulseekPassword"
            type="password"
            autocomplete="new-password"
            placeholder="New account: choose a password; SoulseekQt reuse: same password as there"
          />
        </label>
        <p class="muted">
          Stored only in a file on this computer (<code>.env</code>). After changing it, <strong>fully quit</strong>
          darksoulseek (menu bar → Quit — closing the window is not enough) so the engine reloads it.
        </p>
        <p v-if="!soulseekValid" class="error" role="alert">Enter a username and a password.</p>
      </section>

      <!-- Step 2: Discogs, optional. Skipping is a normal choice, not a failure. -->
      <section v-else-if="step === 2" class="block">
        <p class="muted">
          Optional. Connecting Discogs fills in genres, styles and cover art, and keeps your collection up to date.
          Create a personal access token on
          <a href="https://www.discogs.com/settings/developers" target="_blank" rel="noreferrer noopener">
            Discogs → Settings → Developers
          </a>
          (show the token and copy it). Leave both fields blank to skip.
        </p>
        <figure class="discogs-token-figure">
          <img
            src="/discogs-developers-token.png"
            width="743"
            height="204"
            alt="Discogs developers settings: Personal access token with Show token and Copy token"
            loading="lazy"
          />
        </figure>
        <label class="field stack">
          <span>Discogs username</span>
          <input v-model="discogsUsername" type="text" autocomplete="off" spellcheck="false" />
        </label>
        <label class="field stack">
          <span>Personal access token</span>
          <input v-model="discogsToken" type="password" autocomplete="off" />
        </label>
      </section>

      <!-- Step 3: the two settings worth choosing now rather than discovering later. -->
      <section v-else class="block">
        <h2 class="howto-title">Preferences</h2>
        <p class="muted">
          Two things worth deciding now. Everything else has a sensible default and can be changed in Settings.
        </p>
        <div class="field stack">
          <span>Lowest quality worth downloading</span>
          <div class="floor-row">
            <button
              v-for="choice in FLOOR_CHOICES"
              :key="choice.label"
              type="button"
              :class="{ chosen: floorTier === choice.value }"
              @click="floorTier = choice.value"
            >
              {{ choice.label }}
            </button>
          </div>
          <p class="muted">
            People share everything from MP3 rips to WAV. Anything below your choice still shows up and can still be
            downloaded, but it waits for you to say yes. Pick "Anything" to take whatever is available.
          </p>
        </div>
        <label class="field stack">
          <span>Keep this much free on the disk</span>
          <input v-model.number="minFreeDiskGb" type="number" :min="MIN_FREE_DISK_GB" :max="MAX_FREE_DISK_GB" step="1" />
          <span class="muted">
            Downloads wait while less than <strong>{{ minFreeDiskGb }} GB</strong> is free. An album is a few hundred
            megabytes, so this is room for a box set rather than a limit on one record.
          </span>
        </label>
        <label class="field stack check-row">
          <input id="setup-sync-discogs" v-model="syncDiscogsNow" type="checkbox" name="syncDiscogsNow" :disabled="!discogsConfigured" />
          <span>
            Bring my Discogs collection in now
            <span class="muted">
              {{
                discogsConfigured
                  ? "One sync on the first launch, so the app opens with your records instead of an empty list. It runs in the background; you can start using the app while it fills."
                  : "Needs the Discogs details from the previous step."
              }}
            </span>
          </span>
        </label>
      </section>

      <p v-if="submitError" class="error" role="alert">{{ submitError }}</p>

      <div class="actions">
        <button v-if="step > 0" type="button" :disabled="isSubmitting" @click="back">Back</button>
        <button v-if="step < 3" type="button" class="primary" :disabled="!canContinue" @click="next">Continue</button>
        <template v-else-if="needsReplaceConfirm">
          <button type="button" class="danger" :disabled="isSubmitting" @click="submit(true)">
            Replace the existing account
          </button>
        </template>
        <button v-else type="button" class="primary" :disabled="!canContinue || isSubmitting" @click="submit()">
          <AppIcon name="save" />
          {{ isSubmitting ? "Setting up…" : "Finish setup" }}
        </button>
      </div>
    </template>
  </main>
</template>

<style scoped>
/* The wizard renders instead of the shell, so it has no `.main` to inherit padding from: it draws its own
   page. A centred column keeps the first-run screen readable on a wide window instead of pinned to the corner. */
.setup {
  box-sizing: border-box;
  width: 100%;
  max-width: 640px;
  height: 100%;
  min-height: 0;
  margin: 0 auto;
  overflow-y: auto;
  padding: 32px 24px 64px;
  background: var(--bg);
  color: var(--fg);
  font-size: 13px;
  line-height: 1.5;
}
@media (max-width: 640px) {
  .setup {
    padding: 20px 16px 48px;
  }
}
.setup :deep(.brand) {
  margin-bottom: 12px;
}
/* Long lines on a wide wizard are fine; on a phone the column is as wide as the screen, so cap the measure. */
.setup .muted {
  max-width: 42ch;
}
.steps {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  font-size: 13px;
  color: var(--muted);
  margin: 8px 0 16px;
}
.steps .active {
  color: var(--accent-text);
  font-weight: 600;
}
.steps .done {
  color: var(--success);
}
.block {
  border: 0.5px solid var(--hairline);
  border-radius: 8px;
  background: var(--surface);
  box-shadow: var(--shadow-sm);
  padding: 12px;
}
.field {
  display: flex;
  gap: 8px;
  font-size: 14px;
}
/* A labelled text field: the label above the input, which the other panels do not need. */
.field.stack {
  flex-direction: column;
  gap: 8px;
  margin: 8px 0;
}
.field.stack span {
  color: var(--muted);
  font-size: 13px;
}
.field input {
  min-height: 28px;
  padding: 0 12px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: 6px;
  font: inherit;
  font-size: 13px;
  background: var(--surface);
  color: var(--text);
}
/* A path field takes the row, its Browse button sits at the end and keeps its width. */
.path-row {
  display: flex;
  gap: 8px;
  align-items: center;
}
.path-row input {
  flex: 1;
  min-width: 0;
  font-family: ui-monospace, monospace;
}
.path-row button {
  flex: none;
  white-space: nowrap;
}
/* Step 0: what must exist first, one row per prerequisite. */
.checks-list {
  list-style: none;
  margin: 8px 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
.checks-list li {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: 13px;
}
.tick {
  color: var(--success);
  font-weight: 700;
}
.cross {
  color: var(--danger);
  font-weight: 700;
}
.check-body {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.check-body a {
  color: var(--link);
  font-size: 13px;
}
.block a {
  color: var(--link);
}
.soulseek-account {
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 0.5px solid var(--hairline);
  border-radius: 8px;
  background: var(--hover);
}
.soulseek-account ul {
  margin: 8px 0 0;
  padding-left: 1.2rem;
}
.soulseek-account li {
  margin: 6px 0;
}
.soulseek-account li::marker {
  color: var(--muted);
}
.discogs-token-figure {
  margin: 10px 0 4px;
}
.discogs-token-figure img {
  display: block;
  width: 100%;
  max-width: 100%;
  height: auto;
  border: 0.5px solid var(--hairline);
  border-radius: 6px;
}
/* A numbered walkthrough: readable line height, and a little air so the numbers do not crowd the text. */
/* The image pull: a thin bar that fills as the layers arrive. Width is the only animated part. */
.bar {
  height: 4px;
  margin: 6px 0 2px;
  border-radius: 2px;
  background: var(--hover);
  overflow: hidden;
}
.bar span {
  display: block;
  width: 100%;
  height: 100%;
  background: var(--accent-text);
  transform-origin: left center;
  transition: transform 220ms linear;
}
/* Quality floor: one button per choice, the chosen one filled. */
.floor-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 2px 0 4px;
}
.floor-row button.chosen {
  border-color: var(--accent-text);
  background: var(--accent-text);
  color: var(--surface);
}
/* A checkbox and its explanation, side by side so the label does not run under the box. */
.check-row {
  flex-direction: row;
  align-items: flex-start;
  gap: 8px;
}
.check-row > span {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.check-row input {
  margin-top: 2px;
  padding: 0;
}
.actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 16px 0 8px;
}
.checks p {
  margin: 6px 0;
}
code {
  font-size: 12px;
  background: var(--hover);
  padding: 1px 4px;
  border-radius: 4px;
}
</style>
