<script setup lang="ts">
/**
 * The deployed first start: the daemon created `admin`/`admin` so a browser could reach it, and this screen takes the
 * place of the app until the user chooses the name and password they will actually use. It is shown only while
 * `/auth/status` says the account is the bootstrap one; changing it writes a normal account and reloads into the app.
 */
import { ref } from "vue";

import UiButton from "@/shared/ui/UiButton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { changeCredentials, signOut } from "./auth";

const emit = defineEmits<{ done: [] }>();

const username = ref("");
const currentPassword = ref("");
const password = ref("");
const confirm = ref("");
const error = ref<string>();
const busy = ref(false);

const submit = async () => {
  if (busy.value) {
    return;
  }
  error.value = undefined;
  if (username.value.trim() === "") {
    error.value = "Pick a username.";
    return;
  }
  if (currentPassword.value === "") {
    error.value = "Enter the current password (admin on a fresh install).";
    return;
  }
  if (password.value === "") {
    error.value = "Pick a password.";
    return;
  }
  if (password.value !== confirm.value) {
    error.value = "The two passwords do not match.";
    return;
  }
  busy.value = true;
  try {
    const outcome = await changeCredentials(currentPassword.value, username.value, password.value);
    if (outcome === "ok") {
      emit("done");
      return;
    }
    error.value =
      outcome === "wrong"
        ? "The current password is wrong."
        : "Pick a username and a password (neither can be empty).";
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : "The daemon did not answer.";
  } finally {
    busy.value = false;
  }
};
</script>

<template>
  <main class="setup">
    <form class="card" @submit.prevent="submit">
      <h1>Set up your account</h1>
      <p class="lede">
        This daemon starts with <strong>admin</strong> / <strong>admin</strong> so you can reach it. Choose
        the name and password you will use from now on.
      </p>
      <UiTextField
        v-model="currentPassword"
        label="Current password"
        type="password"
        autocomplete="current-password"
      />
      <UiTextField v-model="username" label="Your username" autocomplete="username" spellcheck="false" />
      <UiTextField
        v-model="password"
        label="New password"
        type="password"
        autocomplete="new-password"
        :error="error"
      />
      <UiTextField v-model="confirm" label="Confirm password" type="password" autocomplete="new-password" />
      <UiButton type="submit" variant="primary" :busy="busy">Save account</UiButton>
      <button type="button" class="signout" @click="signOut()">Sign out</button>
    </form>
  </main>
</template>

<style scoped>
.setup {
  display: grid;
  place-items: center;
  min-height: 100dvh;
  padding: calc(var(--space-xl) + env(safe-area-inset-top)) var(--space-xl)
    calc(var(--space-xl) + env(safe-area-inset-bottom));
  background: var(--color-bg);
}

.card {
  display: grid;
  gap: var(--space-lg);
  width: min(26rem, 100%);
  padding: var(--space-xl);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  box-shadow: var(--shadow-sm);
}

h1 {
  margin: 0;
  font-size: var(--font-size-title-1);
  line-height: var(--line-height-title-1);
  font-weight: var(--font-weight-semibold);
}

.lede {
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.signout {
  justify-self: center;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--color-link);
  font: inherit;
  cursor: pointer;
}
</style>
