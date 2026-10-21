<script setup lang="ts">
import { computed, onMounted, ref } from "vue";

import type { SettingsResponse } from "../../../src/app.ts";
import type { MatchMode } from "../../../src/settings/match-settings.ts";
import { PAGE_SIZES, type PageSize } from "../../../src/settings/page-size.ts";
import { fetchSettings, saveSettings } from "../api.ts";
import AppIcon from "./AppIcon.vue";

const emit = defineEmits<{ saved: [settings: SettingsResponse] }>();

const settings = ref<SettingsResponse | null>(null);
const draftMode = ref<MatchMode>("strict");
const draftCatalogSignal = ref(true);
const draftPageSize = ref<PageSize>(100);
const loadError = ref<string | null>(null);
const saveError = ref<string | null>(null);
const isSaving = ref(false);
const savedNotice = ref(false);

const isDirty = computed(
  () =>
    settings.value !== null &&
    (draftMode.value !== settings.value.mode ||
      draftCatalogSignal.value !== settings.value.catalogSignal ||
      draftPageSize.value !== settings.value.pageSize),
  );

const applySettings = (next: SettingsResponse): void => {
  settings.value = next;
  draftMode.value = next.mode;
  draftCatalogSignal.value = next.catalogSignal;
  draftPageSize.value = next.pageSize;
};

const load = async (): Promise<void> => {
  try {
    applySettings(await fetchSettings());
    loadError.value = null;
  } catch (error) {
    loadError.value = error instanceof Error ? error.message : "Unknown error";
  }
};

const save = async (): Promise<void> => {
  isSaving.value = true;
  saveError.value = null;
  savedNotice.value = false;
  try {
    const next = await saveSettings({
      mode: draftMode.value,
      catalogSignal: draftCatalogSignal.value,
      pageSize: draftPageSize.value,
    });
    applySettings(next);
    emit("saved", next);
    savedNotice.value = true;
  } catch (error) {
    saveError.value = error instanceof Error ? error.message : "Unknown error";
  } finally {
    isSaving.value = false;
  }
};

onMounted(load);
</script>

<template>
  <section class="settings">
    <p v-if="loadError" class="error" role="alert">{{ loadError }}</p>

    <template v-if="settings">
      <h2><AppIcon name="library" /> Collection</h2>
      <label class="field">
        <span>Releases per page</span>
        <select v-model.number="draftPageSize">
          <option v-for="size in PAGE_SIZES" :key="size" :value="size">{{ size }}</option>
        </select>
      </label>

      <h2><AppIcon name="sliders" /> Matching</h2>
      <fieldset class="group">
        <legend>Match mode</legend>
        <label class="option">
          <input
            type="radio"
            name="match-mode"
            :checked="draftMode === 'strict'"
            @change="draftMode = 'strict'"
          />
          <span><strong>Strict</strong>: artist and title must appear as whole phrases in the folder name. Fewer, more reliable candidates.</span>
        </label>
        <label class="option">
          <input
            type="radio"
            name="match-mode"
            :checked="draftMode === 'loose'"
            @change="draftMode = 'loose'"
          />
          <span><strong>Loose</strong>: most words must match. More candidates, more false matches.</span>
        </label>
      </fieldset>

      <label class="option">
        <input v-model="draftCatalogSignal" type="checkbox" />
        <span>Catalog number bonus: a catalog number found in the folder name raises the score.</span>
      </label>

      <div class="actions">
        <button type="button" class="primary" :disabled="!isDirty || isSaving" @click="save">
          <AppIcon name="save" />
          {{ isSaving ? "Saving…" : "Save" }}
        </button>
        <span v-if="savedNotice" class="notice success" role="status">
          <AppIcon name="check" />
          Saved.
        </span>
      </div>
      <p v-if="saveError" class="error" role="alert">{{ saveError }}</p>
      <p class="muted">Changes apply to the next search wave. Searches already running keep their settings.</p>

      <h2><AppIcon name="folder" /> Folders and limits</h2>
      <dl class="facts">
        <dt>Library folder</dt>
        <dd class="path">{{ settings.libraryDir || "Not set (LIBRARY_DIR in .env)" }}</dd>
        <dt>Batch size</dt>
        <dd>{{ settings.batchSize }} (BATCH_SIZE in .env)</dd>
        <dt>Search concurrency</dt>
        <dd>{{ settings.searchConcurrency }} (SEARCH_CONCURRENCY in .env)</dd>
        <dt>slskd</dt>
        <dd>{{ settings.slskdConfigured ? "Configured" : "Not configured. Set SLSKD_API_KEY in .env." }}</dd>
      </dl>
    </template>
  </section>
</template>

<style scoped>
.settings {
  margin-top: 12px;
}
h2 {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 20px 0 8px;
  font-size: 14px;
  font-weight: 600;
  color: var(--accent-text);
}
.group {
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  padding: 8px 12px;
  margin: 0 0 8px;
}
legend {
  font-size: 13px;
  color: var(--muted);
  padding: 0 4px;
}
.option {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  font-size: 14px;
  padding: 4px 0;
  cursor: pointer;
}
.option input {
  margin-top: 3px;
}
.field {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 14px;
}
.field select {
  padding: 4px 8px;
  border: 1px solid var(--border-strong);
  border-radius: 6px;
  font-size: 13px;
  background: var(--surface);
  color: var(--text);
}
.actions {
  display: flex;
  align-items: center;
  gap: 10px;
  margin: 12px 0 4px;
}
.muted {
  color: var(--muted);
  font-size: 13px;
  margin: 4px 0;
}
.notice.success {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
}
.facts {
  display: grid;
  grid-template-columns: max-content 1fr;
  gap: 6px 16px;
  font-size: 14px;
  margin: 0;
}
.facts dt {
  color: var(--muted);
}
.facts dd {
  margin: 0;
}
.path {
  word-break: break-all;
}
</style>
