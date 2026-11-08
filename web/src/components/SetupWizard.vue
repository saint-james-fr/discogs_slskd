<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import { checkSetup, fetchOnboarding, fetchPrerequisites, pickFolder, runSetup, type Prerequisite, type SetupCheck, type SetupState } from "../api.ts";
import AppBrand from "./AppBrand.vue";
import AppIcon from "./AppIcon.vue";

// First launch. Step 0 checks what must exist, then three steps with only the important values: everything
// else has a working default. The one thing it cannot do is forward port 50300, so that step offers a
// button that checks it instead.
const emit = defineEmits<{ done: [] }>();

const STEP_TITLES = ["Prerequisites", "Folders", "Soulseek", "Discogs"] as const;
type Step = 0 | 1 | 2 | 3;

const state = ref<SetupState | null>(null);
const step = ref<Step>(0);
const loadError = ref<string | null>(null);

const prerequisites = ref<Prerequisite[]>([]);
const prerequisitesOk = ref(true);
const isCheckingPrerequisites = ref(true);

const downloadsDir = ref("");
const incompleteDir = ref("");
const libraryDir = ref("");
const soulseekUsername = ref("");
const soulseekPassword = ref("");
const discogsUsername = ref("");
const discogsToken = ref("");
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

const loadPrerequisites = async (): Promise<void> => {
  isCheckingPrerequisites.value = true;
  try {
    const checked = await fetchPrerequisites();
    prerequisites.value = checked.checks;
    prerequisitesOk.value = checked.ok;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Could not check the prerequisites.";
  } finally {
    isCheckingPrerequisites.value = false;
  }
};

onMounted(async () => {
  try {
    const loaded = await fetchOnboarding();
    state.value = loaded;
    downloadsDir.value = loaded.defaults.downloadsDir;
    incompleteDir.value = loaded.defaults.incompleteDir;
    libraryDir.value = loaded.defaults.libraryDir;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Could not read the setup state.";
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

// Step 0 needs Docker; the rest need their own fields. Discogs is optional.
const canContinue = computed(() => {
  if (step.value === 0) return prerequisitesOk.value && !isCheckingPrerequisites.value;
  if (step.value === 1) return foldersValid.value;
  if (step.value === 2) return soulseekValid.value;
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
    pickerUnavailable.value = error instanceof Error ? error.message : "The folder dialog could not be opened.";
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
      startContainers: state.value?.composeAvailable === true,
      confirmReplace,
    });
    needsReplaceConfirm.value = false;
  } catch (error) {
    const message = error instanceof Error ? error.message : "Setup failed.";
    // The server refuses to overwrite a live install with another account. Offer the explicit choice.
    needsReplaceConfirm.value = message.includes("already configured");
    submitError.value = message;
  } finally {
    isSubmitting.value = false;
  }
};

// Re-checks slskd and the forwarded port, so the user can fix one thing and see the tick without reloading.
const recheck = async (): Promise<void> => {
  if (isChecking.value) return;
  isChecking.value = true;
  try {
    check.value = await checkSetup();
  } catch (error) {
    submitError.value = error instanceof Error ? error.message : "The check failed.";
  } finally {
    isChecking.value = false;
  }
};
</script>

<template>
  <main class="page setup">
    <AppBrand />
    <header class="page-header">
      <h1>First-time setup</h1>
      <p class="muted">
        Four short steps. It checks Docker and slskd, writes <code>.env</code>, creates the folders, generates the
        slskd API key and starts the containers, so nothing has to be typed by hand.
      </p>
    </header>

    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>

    <!-- Finished: slskd either answered or it did not. Both are shown, with what to do next. -->
    <section v-if="result" class="block">
      <p :class="result.slskdReachable ? 'notice success' : 'notice'" role="status">{{ result.message }}</p>
      <p v-if="!result.slskdReachable" class="muted">
        The configuration is saved either way. Fixing Docker and pressing Check again is enough; there is no need to
        redo this form.
      </p>
      <div class="actions">
        <button type="button" :disabled="isChecking" @click="recheck">
          <AppIcon name="refresh" />
          {{ isChecking ? "Checking…" : "Check again" }}
        </button>
        <button type="button" class="primary" @click="emit('done')">
          <AppIcon name="download" />
          Open the app
        </button>
      </div>
      <div v-if="check" class="checks">
        <p :class="check.slskd ? 'notice success' : 'error'">
          slskd: {{ check.slskd ? "reachable and logged in" : "not answering yet" }}
        </p>
        <p :class="check.port.reachable ? 'notice success' : 'error'">{{ check.port.detail }}</p>
        <p class="muted">
          Port 50300 must be forwarded on the router for Soulseek searches to return results. This step cannot be
          automated: reserve the Mac an IP and forward TCP 50300 to it, then press Check again.
        </p>
      </div>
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
          The app drives slskd, which runs in Docker. These are checked before anything else so nothing is typed
          twice.
        </p>
        <ul class="checks-list">
          <li v-for="item in prerequisites" :key="item.id">
            <span :class="item.ok ? 'tick' : 'cross'">{{ item.ok ? "✓" : "✕" }}</span>
            <span class="check-body">
              <strong>{{ item.label }}</strong>
              <span class="muted">{{ item.detail }}</span>
              <!-- A failing check that needs installing says where. Opens in a new tab. -->
              <a v-if="!item.ok && item.url" :href="item.url" target="_blank" rel="noreferrer noopener">
                Install {{ item.label }}
              </a>
            </span>
          </li>
        </ul>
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
          Where slskd writes downloads and where finished albums are moved to. The defaults work on macOS; change them
          if you keep music elsewhere.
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
        <p v-if="!foldersValid" class="error" role="alert">All three folders must be absolute paths.</p>
      </section>

      <!-- Step 2: the Soulseek account slskd logs in with. A new username creates a new account. -->
      <section v-else-if="step === 2" class="block">
        <p class="muted">
          slskd logs in to Soulseek with its own account. Use a new username, not the one you use in SoulseekQt: the
          password you set here becomes that account's password.
        </p>
        <label class="field stack">
          <span>Soulseek username</span>
          <input v-model="soulseekUsername" type="text" autocomplete="off" spellcheck="false" />
        </label>
        <label class="field stack">
          <span>Soulseek password</span>
          <input v-model="soulseekPassword" type="password" autocomplete="new-password" />
        </label>
        <p class="muted">
          The slskd API key is generated for you. It never reaches the browser or the database: it goes into
          <code>.env</code>, which is the one file Docker needs before this app runs.
        </p>
        <p v-if="!soulseekValid" class="error" role="alert">Both a username and a password are required.</p>
      </section>

      <!-- Step 3: Discogs, optional. Skipping is a normal choice, not a failure. -->
      <section v-else class="block">
        <p class="muted">
          Optional. A read-only personal access token (Discogs → Settings → Developers) lets the app fill genres,
          styles and covers, and add records new to your collection. Leave both blank to skip.
        </p>
        <label class="field stack">
          <span>Discogs username</span>
          <input v-model="discogsUsername" type="text" autocomplete="off" spellcheck="false" />
        </label>
        <label class="field stack">
          <span>Personal access token</span>
          <input v-model="discogsToken" type="password" autocomplete="off" />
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
        <button v-if="step === 3 && !needsReplaceConfirm" type="button" :disabled="isSubmitting" @click="submit()">
          Skip Discogs
        </button>
      </div>
    </template>
  </main>
</template>

<style scoped>
.setup {
  max-width: 640px;
}
.setup :deep(.brand) {
  margin-bottom: 12px;
}
.steps {
  display: flex;
  gap: 14px;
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
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  padding: 12px 14px;
}
.field {
  display: flex;
  gap: 10px;
  font-size: 14px;
}
/* A labelled text field: the label above the input, which the other panels do not need. */
.field.stack {
  flex-direction: column;
  gap: 4px;
  margin: 10px 0;
}
.field.stack span {
  color: var(--muted);
  font-size: 13px;
}
.field input {
  padding: 5px 8px;
  border: 1px solid var(--border-strong);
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
  gap: 10px;
}
.checks-list li {
  display: flex;
  gap: 9px;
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
.actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 14px 0 4px;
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
