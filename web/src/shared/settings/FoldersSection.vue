<script setup lang="ts">
import { useMutation, useQuery } from "@tanstack/vue-query";
import { computed, onUnmounted, ref, watch } from "vue";

import { commands, errorMessage, type FoldersDto, pickFolder } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";
import UiVisuallyHidden from "@/shared/ui/UiVisuallyHidden.vue";

import { useSettingsMutation } from "./settings-mutation";

const { saved } = defineProps<{ saved: FoldersDto | null }>();

const fields = [
  {
    key: "downloads",
    label: "Downloads",
    description: "Where Soulseek moves completed transfers before darksoulseek files them.",
    hint: "Must be separate from your Library folder.",
    placeholder: "/path/to/downloads",
  },
  {
    key: "incomplete",
    label: "Incomplete downloads",
    description: "Temporary folder where Soulseek writes partial files while transfers are in progress.",
    hint: "Safe to keep on fast local storage.",
    placeholder: "/path/to/incomplete",
  },
  {
    key: "library",
    label: "Library",
    description: "Where finished albums are organized, one Artist - Album folder per release.",
    hint: "Changing this sets where future albums go. If you moved an existing library, use Repoint below instead.",
    placeholder: "/path/to/library",
  },
] as const satisfies readonly {
  key: keyof FoldersDto;
  label: string;
  description: string;
  hint: string;
  placeholder: string;
}[];

const folders = ref<FoldersDto>({ downloads: "", incomplete: "", library: "" });

watch(
  () => saved,
  (current) => {
    if (current) {
      folders.value = { ...current };
    }
  },
  { immediate: true },
);

const save = useSettingsMutation((input: FoldersDto) => commands.saveFolders(input));

const pickError = ref<string>();

const choose = async (key: keyof FoldersDto, label: string) => {
  pickError.value = undefined;
  try {
    const picked = await pickFolder(`Choose the ${label.toLowerCase()} folder`);
    if (picked !== undefined) {
      folders.value[key] = picked;
    }
  } catch (error) {
    pickError.value = `The folder picker did not open: ${errorMessage(error)}`;
  }
};

const complete = () => fields.every((field) => folders.value[field.key].trim() !== "");

const submit = () => {
  if (complete()) {
    save.mutate({ ...folders.value });
  }
};

const unchanged = computed(
  () => saved !== null && fields.every((field) => folders.value[field.key] === saved[field.key]),
);

/** Repoint: the library moved, the files did not change — this makes the store say the new root. */
const repointFrom = ref("");
const repointTo = ref("");

const repointPreview = useQuery({
  queryKey: ["repoint-preview"] as const,
  queryFn: () => commands.repointPreview(repointFrom.value),
  enabled: false,
});

const repoint = useMutation({
  mutationFn: () => commands.repointLibraryRoot(repointFrom.value, repointTo.value),
  onSuccess: () => {
    void repointPreview.refetch();
  },
});

// Typing a path is not a request: wait for the user to stop before counting the paths it would rewrite.
let previewTimer: ReturnType<typeof setTimeout> | undefined;
watch(repointFrom, (from) => {
  clearTimeout(previewTimer);
  if (from.trim() === "") {
    return;
  }
  previewTimer = setTimeout(() => {
    void repointPreview.refetch();
  }, 250);
});
onUnmounted(() => {
  clearTimeout(previewTimer);
});

const repointPickError = ref<string>();

const chooseRepoint = async (which: "old" | "new") => {
  repointPickError.value = undefined;
  try {
    const picked = await pickFolder(
      which === "old" ? "Choose the old library root" : "Choose the new library root",
    );
    if (picked !== undefined) {
      if (which === "old") {
        repointFrom.value = picked;
      } else {
        repointTo.value = picked;
      }
    }
  } catch (error) {
    repointPickError.value = `The folder picker did not open: ${errorMessage(error)}`;
  }
};

const previewLine = computed(() => {
  const count = repointPreview.data.value;
  if (count === undefined) {
    return undefined;
  }
  return count === 0
    ? "No filed path starts with that root — nothing would change."
    : `${count.toLocaleString()} filed ${count === 1 ? "path starts" : "paths start"} with that root.`;
});

const repointLine = computed(() => {
  const updated = repoint.data.value;
  return updated === undefined ? undefined : `Rewrote ${updated.toLocaleString()} filed paths.`;
});
</script>

<template>
  <section class="section" aria-labelledby="folders-title">
    <header class="section-head">
      <h2 id="folders-title">Folders</h2>
      <p class="section-note">
        Where Soulseek writes incoming transfers and where darksoulseek files finished albums. Missing folders
        are created when you save.
      </p>
    </header>

    <form class="form" @submit.prevent="submit">
      <UiSettingsGroup>
        <UiSettingsRow
          v-for="field in fields"
          :key="field.key"
          :label="field.label"
          :description="field.description"
          :hint="field.hint"
          layout="stacked"
        >
          <div class="folder">
            <UiTextField
              v-model="folders[field.key]"
              class="path"
              :label="field.label"
              hide-label
              :placeholder="field.placeholder"
            />
            <UiButton size="sm" @click="choose(field.key, field.label)">
              Choose… <UiVisuallyHidden>the {{ field.label.toLowerCase() }} folder</UiVisuallyHidden>
            </UiButton>
          </div>
        </UiSettingsRow>

        <UiSettingsRow
          label="Apply folder paths"
          description="Saves all three folder locations and creates any missing directories."
        >
          <span role="status" class="done">{{
            unchanged && !save.isPending.value && !save.message() ? "Saved" : ""
          }}</span>
          <UiButton
            type="submit"
            variant="primary"
            size="sm"
            :busy="save.isPending.value"
            :disabled="!complete()"
          >
            Save folders
          </UiButton>
        </UiSettingsRow>
      </UiSettingsGroup>

      <p v-if="pickError" class="error" role="alert">{{ pickError }}</p>
      <p v-if="save.message()" class="error" role="alert">{{ save.message() }}</p>
    </form>

    <UiSettingsGroup
      title="Library moved?"
      title-id="repoint-title"
      description="After you moved the library folder yourself, point darksoulseek at it. Rewrites saved paths; it does not move files."
    >
      <UiSettingsRow
        label="Old and new root"
        description="Every filed path under the old root is rewritten to the new one. Set the Library path above too, so future albums land there."
        layout="stacked"
      >
        <div class="repoint-fields">
          <div class="folder">
            <UiTextField v-model="repointFrom" label="Old root" size="sm" placeholder="/old/library" />
            <UiButton size="sm" @click="chooseRepoint('old')">
              Choose… <UiVisuallyHidden>the old library root</UiVisuallyHidden>
            </UiButton>
          </div>
          <div class="folder">
            <UiTextField v-model="repointTo" label="New root" size="sm" placeholder="/new/library" />
            <UiButton size="sm" @click="chooseRepoint('new')">
              Choose… <UiVisuallyHidden>the new library root</UiVisuallyHidden>
            </UiButton>
          </div>
        </div>
        <p v-if="repointPickError" class="error" role="alert">{{ repointPickError }}</p>
        <p v-if="previewLine" class="note" role="status">{{ previewLine }}</p>
        <p v-if="repointLine" class="status" role="status">{{ repointLine }}</p>
        <div class="form-actions">
          <UiButton
            variant="primary"
            size="sm"
            :disabled="repointFrom === '' || repointTo === ''"
            :busy="repoint.isPending.value"
            @click="repoint.mutate()"
          >
            Repoint
          </UiButton>
        </div>
      </UiSettingsRow>
    </UiSettingsGroup>
  </section>
</template>

<style scoped>
.section,
.form {
  display: grid;
  gap: var(--space-lg);
}

.section-head {
  display: grid;
  gap: var(--space-2xs);
}

.section-head h2 {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-title-2);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-title-2);
}

.section-note {
  max-width: 60ch;
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.folder {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  align-items: center;
  gap: var(--space-md);
}

.done {
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
}

.error {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}
</style>
