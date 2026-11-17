<script setup lang="ts">
import { ref, watch } from "vue";

import { commands } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { useSettingsMutation } from "./settings-mutation";

defineProps<{ connected: boolean; username: string | null }>();

const token = ref("");

const connect = useSettingsMutation((value: string) => commands.connectDiscogs(value));
const disconnect = useSettingsMutation(() => commands.disconnectDiscogs());

watch(token, () => {
  connect.reset();
});

const submit = () => {
  if (token.value.trim() === "") {
    return;
  }
  connect.mutate(token.value, {
    onSuccess: () => {
      token.value = "";
    },
  });
};
</script>

<template>
  <section class="section" aria-labelledby="discogs-title">
    <h2 id="discogs-title">Discogs</h2>
    <template v-if="connected">
      <p>Connected as {{ username }}. The token stays in the system keychain.</p>
      <div>
        <UiButton :busy="disconnect.isPending.value" @click="disconnect.mutate(undefined)"
          >Disconnect</UiButton
        >
      </div>
      <p v-if="disconnect.message()" role="alert">{{ disconnect.message() }}</p>
    </template>
    <template v-else>
      <p>
        Paste a personal access token from Discogs (Settings → Developers). It is checked with Discogs now and
        kept in the system keychain.
      </p>
      <form class="connect" @submit.prevent="submit">
        <UiTextField
          v-model="token"
          label="Personal access token"
          type="password"
          autocomplete="off"
          spellcheck="false"
          :error="connect.message()"
        />
        <div>
          <UiButton
            type="submit"
            variant="primary"
            :busy="connect.isPending.value"
            :disabled="token.trim() === ''"
          >
            Connect
          </UiButton>
        </div>
      </form>
    </template>
  </section>
</template>

<style scoped>
.section {
  display: grid;
  gap: var(--space-md);
}

.connect {
  display: grid;
  gap: var(--space-md);
}
</style>
