<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useIntervalFn } from "@vueuse/core";

import { checkSetup, fetchOnboarding, fetchPrerequisites, pickFolder, runSetup, type Prerequisite, type PullState, type SetupCheck, type SetupState } from "../api.ts";
import { errorMessageFor } from "../format.ts";
import type { QualityTier } from "../../../src/search/audio.ts";
import { MAX_FREE_DISK_GB, MIN_FREE_DISK_GB } from "../../../src/settings/disk-space-settings.ts";
import AppBrand from "./AppBrand.vue";
import AppIcon from "./AppIcon.vue";

// First launch. Step 0 checks what must exist, then four steps with only the important values: everything
// else has a working default. The one thing it cannot do is forward port 50300, so that step offers a
// button that checks it instead.
const emit = defineEmits<{ done: [] }>();

const STEP_TITLES = ["Prerequisites", "Folders", "Soulseek", "Discogs", "Preferences"] as const;
type Step = 0 | 1 | 2 | 3 | 4;

const state = ref<SetupState | null>(null);
const step = ref<Step>(0);
const loadError = ref<string | null>(null);

const prerequisites = ref<Prerequisite[]>([]);
const prerequisitesOk = ref(true);
const isCheckingPrerequisites = ref(true);
// The background image download. Polled only while it is moving, so a finished or impossible pull costs nothing.
const pull = ref<PullState>({ state: "idle", percent: null, detail: "" });

const downloadsDir = ref("");
const incompleteDir = ref("");
const libraryDir = ref("");
const soulseekUsername = ref("");
const soulseekPassword = ref("");
const discogsUsername = ref("");
const discogsToken = ref("");
// Step 4. Both are optional: the floor defaults to "anything", and the sync is a one-shot the user opts into.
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

// The pull is silent from the browser's point of view: the server owns the docker process, so it is read back
// through the same prerequisites route. Polling stops on its own once the download settles.
const { pause: stopPullPoll, resume: startPullPoll } = useIntervalFn(
  async () => {
    try {
      const checked = await fetchPrerequisites();
      prerequisites.value = checked.checks;
      prerequisitesOk.value = checked.ok;
      pull.value = checked.pull;
      if (checked.pull.state !== "pulling") stopPullPoll();
    } catch {
      // A failed poll is not worth a message: the next one, or the manual Check again, covers it.
    }
  },
  1_500,
  { immediate: false },
);

const loadPrerequisites = async (): Promise<void> => {
  isCheckingPrerequisites.value = true;
  try {
    const checked = await fetchPrerequisites();
    prerequisites.value = checked.checks;
    prerequisitesOk.value = checked.ok;
    pull.value = checked.pull;
    if (checked.pull.state === "pulling") startPullPoll();
  } catch (error) {
    loadError.value = errorMessageFor(error, "Could not check the prerequisites.");
  } finally {
    isCheckingPrerequisites.value = false;
  }
};

onUnmounted(stopPullPoll);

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
  await loadPrerequisites();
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

// Step 0 needs Docker; the rest need their own fields. Discogs and Preferences are optional.
const canContinue = computed(() => {
  if (step.value === 0) return prerequisitesOk.value && !isCheckingPrerequisites.value;
  if (step.value === 1) return foldersValid.value;
  if (step.value === 2) return soulseekValid.value;
  return true;
});

// The pull finishes on its own while the remaining steps are filled in. Finishing before then is allowed, but
// the last step says it is waiting rather than letting `compose up` do the same download with no feedback.
const isPullPending = computed(() => pull.value.state === "pulling");

const next = (): void => {
  if (step.value < 4) step.value = (step.value + 1) as Step;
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
      startContainers: state.value?.composeAvailable === true,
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

// The shell owns the server process, so only it can read the fresh .env. In a browser there is no bridge and
// the same effect comes from restarting `yarn dev`, which the message says instead.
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
        About five minutes. Docker is the one piece you install yourself; the app handles the rest. You pick folders,
        sign in to Soulseek, and set a few preferences. Nothing goes in a terminal.
      </p>
    </header>

    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>

    <!-- Finished: Soulseek either answered or it did not. Both are shown, with what to do next. -->
    <section v-if="result" class="block">
      <p :class="result.slskdReachable ? 'notice success' : 'notice'" role="status">{{ result.message }}</p>
      <p v-if="!result.slskdReachable" class="muted">
        Everything you typed is saved. Start Docker, then press Check again. You will not have to fill this in twice.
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
      <div v-if="check" class="checks">
        <p :class="check.slskd ? 'notice success' : 'error'">
          Soulseek: {{ check.slskd ? "connected" : "not answering yet" }}
        </p>
        <p :class="check.port.reachable ? 'notice success' : 'error'">{{ check.port.detail }}</p>
      </div>

      <!-- The one step no program can do for you. Written out in full, because "forward a port" means nothing
           to someone who has never opened a router page. Only once Soulseek answers: a dead port while it is also
           down says nothing about the router, and pointing at it then sends the user to the wrong place. -->
      <template v-if="result.slskdReachable && check && !check.port.reachable">
        <h2 class="howto-title">One last thing: let Soulseek reach you</h2>
        <p class="muted">
          On Soulseek, other people connect <em>to</em> you, not the other way round. Your router blocks that until
          you tell it not to, once. It sounds technical; it is five clicks in a web page.
        </p>
        <ol class="howto">
          <li>
            <strong>Keep this Mac on one address.</strong> Apple menu → System Settings → Wi-Fi → Details, and set
            <em>Private Wi-Fi address</em> to <em>Fixed</em>. Without this the Mac changes address and the rule below
            quietly stops working.
          </li>
          <li>
            <strong>Open your router's page.</strong> In a browser, go to <code>192.168.1.1</code> (or the address
            printed on the router's sticker). The password is usually on that sticker too, unless someone changed it.
          </li>
          <li>
            <strong>Pin the Mac to one address.</strong> Look for <em>DHCP reservation</em>, <em>Static lease</em> or
            <em>Bind IP</em>, and reserve an address for this Mac, for example <code>192.168.1.36</code>. Every router
            names this differently; it is the page that lists your devices by name.
          </li>
          <li>
            <strong>Forward the port.</strong> Find <em>Port forwarding</em> (sometimes <em>NAT</em> or
            <em>Virtual server</em>) and add one rule: protocol <code>TCP</code>, external port <code>50300</code>,
            internal port <code>50300</code>, destination the address you just reserved. Leave the source empty.
          </li>
          <li>
            <strong>Come back and press Check again.</strong> It can take a minute to apply. This check runs from the
            internet, not from inside your home, so it reports what a stranger's Soulseek client would see.
          </li>
        </ol>
        <p class="muted">
          Still closed? Give it two minutes and press again. Then make sure macOS's firewall is not blocking Docker
          (System Settings → Network → Firewall), and that the Mac is on the same Wi-Fi as when you reserved the
          address. You can also open the app anyway: everything except search results works, and this can be done
          later from Settings.
        </p>
      </template>
    </section>

    <template v-else>
      <nav class="steps" aria-label="Setup steps">
        <span v-for="(title, index) in STEP_TITLES" :key="title" :class="{ active: index === step, done: index < step }">
          {{ index + 1 }}. {{ title }}
        </span>
      </nav>

      <!-- Step 0: what has to exist first. Checked up front so a missing Docker is not found after the passwords. -->
      <section v-if="step === 0" class="block">
        <p class="muted">
          darksoulseek needs Docker to reach Soulseek. Install it once and the app handles the rest. Checking now so
          nothing is typed twice.
        </p>
        <ul class="checks-list">
          <li v-for="item in prerequisites" :key="item.id">
            <span :class="item.ok ? 'tick' : 'cross'">{{ item.ok ? "✓" : "✕" }}</span>
            <span class="check-body">
              <strong>{{ item.label }}</strong>
              <span class="muted">{{ item.detail }}</span>
              <!-- The walkthrough is only useful while something is wrong, so a green check stays one line. -->
              <ol v-if="!item.ok && item.steps.length > 0" class="howto">
                <li v-for="(line, index) in item.steps" :key="index">{{ line }}</li>
              </ol>
              <!-- The image downloads on its own, so it gets a bar instead of an ✕ that never changes. -->
              <div v-if="item.id === 'image' && pull.state === 'pulling'" class="bar" role="progressbar" :aria-valuenow="pull.percent ?? undefined" aria-valuemin="0" aria-valuemax="100">
                <span :style="{ transform: `scaleX(${(pull.percent ?? 5) / 100})` }"></span>
              </div>
              <!-- A failing check that needs installing says where. Opens in a new tab. -->
              <a v-if="!item.ok && item.url" :href="item.url" target="_blank" rel="noreferrer noopener">
                {{ item.id === "docker" ? "Download Docker Desktop" : "Open the download page" }}
              </a>
            </span>
          </li>
        </ul>
        <!-- Not a blocker: the download continues while the rest of the wizard is filled in. -->
        <p v-if="isPullPending" class="muted">
          The Soulseek engine is downloading in the background. Keep filling the next steps; it will be ready by the end.
        </p>
        <div class="actions">
          <button type="button" :disabled="isCheckingPrerequisites" @click="loadPrerequisites">
            <AppIcon name="refresh" />
            {{ isCheckingPrerequisites ? "Checking…" : "Check again" }}
          </button>
        </div>
      </section>

      <!-- Step 1: the folders. Docker creates a missing bind source as root, so they must exist first. -->
      <section v-else-if="step === 1" class="block">
        <p class="muted">
          Where downloads arrive and where finished albums are filed. The defaults are fine on a Mac. Change them if
          you keep your music somewhere else.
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
        <p v-if="!foldersValid" class="error" role="alert">Each folder needs a full path, starting with a slash.</p>
      </section>

      <!-- Step 2: the Soulseek account the app signs in with. A new username creates a new account. -->
      <section v-else-if="step === 2" class="block">
        <p class="muted">
          darksoulseek signs in to Soulseek with its own account. Pick a username you are not already using
          elsewhere. Whatever you type here becomes that account's password.
        </p>
        <label class="field stack">
          <span>Soulseek username</span>
          <input v-model="soulseekUsername" type="text" autocomplete="off" spellcheck="false" />
        </label>
        <label class="field stack">
          <span>Soulseek password</span>
          <input v-model="soulseekPassword" type="password" autocomplete="new-password" />
        </label>
        <p class="muted">Your sign-in is stored on this Mac and is never sent to the browser.</p>
        <p v-if="!soulseekValid" class="error" role="alert">Enter a username and a password.</p>
      </section>

      <!-- Step 3: Discogs, optional. Skipping is a normal choice, not a failure. -->
      <section v-else-if="step === 3" class="block">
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

      <!-- Step 4: the two settings worth choosing now rather than discovering later. -->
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
        <!-- Finishing early is allowed: compose waits for the same download, this only says so. -->
        <p v-if="isPullPending" class="notice">
          Still downloading the Soulseek engine
          {{ pull.percent === null ? "" : `(${pull.percent}%)` }}. Finishing now is fine. Setup waits for it and says when it
          is done.
        </p>
      </section>

      <p v-if="submitError" class="error" role="alert">{{ submitError }}</p>

      <div class="actions">
        <button v-if="step > 0" type="button" :disabled="isSubmitting" @click="back">Back</button>
        <button v-if="step < 4" type="button" class="primary" :disabled="!canContinue" @click="next">Continue</button>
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
.howto {
  margin: 8px 0;
  padding-left: 24px;
  display: grid;
  gap: 8px;
  font-size: 13px;
  line-height: 1.5;
}
.howto li::marker {
  color: var(--accent-text);
  font-weight: 600;
}
.howto-title {
  font-size: 15px;
  margin: 20px 0 6px;
}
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
