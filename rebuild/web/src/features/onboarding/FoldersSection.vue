<script setup lang="ts">
import { ref, watch } from "vue";

import { commands, type FoldersDto, pickFolder } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { useSettingsMutation } from "./settings-mutation";

const { saved } = defineProps<{ saved: FoldersDto | null }>();

const fields = [
  { key: "downloads", label: "Downloads", hint: "Where slskd writes finished transfers." },
  { key: "incomplete", label: "Incomplete downloads", hint: "Where slskd keeps transfers in progress." },
  { key: "library", label: "Library", hint: "Where filed albums go, one folder per release." },
] as const satisfies readonly { key: keyof FoldersDto; label: string; hint: string }[];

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

const choose = async (key: keyof FoldersDto, label: string) => {
  const picked = await pickFolder(`Choose the ${label.toLowerCase()} folder`);
  if (picked !== undefined) {
    folders.value[key] = picked;
  }
};

const complete = () => fields.every((field) => folders.value[field.key].trim() !== "");
</script>

<template>
  <section class="section" aria-labelledby="folders-title">
    <h2 id="folders-title">Folders</h2>
    <p>Missing folders are created when you save.</p>
    <div v-for="field in fields" :key="field.key" class="folder">
      <UiTextField v-model="folders[field.key]" class="path" :label="field.label" :placeholder="field.hint" />
      <UiButton
        :aria-label="`Choose the ${field.label.toLowerCase()} folder`"
        @click="choose(field.key, field.label)"
      >
        Choose…
      </UiButton>
    </div>
    <p v-if="save.message()" role="alert">{{ save.message() }}</p>
    <div>
      <UiButton
        variant="primary"
        :busy="save.isPending.value"
        :disabled="!complete()"
        @click="save.mutate({ ...folders })"
      >
        Save folders
      </UiButton>
      <span v-if="saved && !save.isPending.value" class="done">Saved</span>
    </div>
  </section>
</template>

<style scoped>
.section {
  display: grid;
  gap: var(--space-md);
}

.folder {
  display: grid;
  grid-template-columns: 1fr auto;
  align-items: end;
  gap: var(--space-md);
}

.done {
  padding-inline-start: var(--space-md);
}
</style>
