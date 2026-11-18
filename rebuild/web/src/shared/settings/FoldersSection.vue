<script setup lang="ts">
import { computed, ref, watch } from "vue";

import { commands, errorMessage, type FoldersDto, pickFolder } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";
import UiVisuallyHidden from "@/shared/ui/UiVisuallyHidden.vue";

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
</script>

<template>
  <section class="section" aria-labelledby="folders-title">
    <h2 id="folders-title">Folders</h2>
    <p>Missing folders are created when you save.</p>
    <form class="section" @submit.prevent="submit">
      <div v-for="field in fields" :key="field.key" class="folder">
        <UiTextField
          v-model="folders[field.key]"
          class="path"
          :label="field.label"
          :placeholder="field.hint"
        />
        <UiButton @click="choose(field.key, field.label)">
          Choose… <UiVisuallyHidden>the {{ field.label.toLowerCase() }} folder</UiVisuallyHidden>
        </UiButton>
      </div>
      <p v-if="pickError" role="alert">{{ pickError }}</p>
      <p v-if="save.message()" role="alert">{{ save.message() }}</p>
      <div>
        <UiButton type="submit" variant="primary" :busy="save.isPending.value" :disabled="!complete()">
          Save folders
        </UiButton>
        <span role="status" class="done">{{
          unchanged && !save.isPending.value && !save.message() ? "Saved" : ""
        }}</span>
      </div>
    </form>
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
