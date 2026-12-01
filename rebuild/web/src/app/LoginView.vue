<script setup lang="ts">
import { ref } from "vue";

import UiButton from "@/shared/ui/UiButton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { signIn } from "./auth";

const emit = defineEmits<{ signedIn: [] }>();

const password = ref("");
const error = ref<string>();
const busy = ref(false);

const submit = async () => {
  if (busy.value) {
    return;
  }
  busy.value = true;
  error.value = undefined;
  try {
    const outcome = await signIn(password.value);
    if (outcome === "ok") {
      emit("signedIn");
      return;
    }
    error.value = outcome === "throttled" ? "Too many attempts. Wait a few minutes." : "Wrong password.";
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : "The daemon did not answer.";
  }
  busy.value = false;
};
</script>

<template>
  <main class="login">
    <form class="card" @submit.prevent="submit">
      <h1>Dark Soulseek</h1>
      <p class="lede">Sign in to this daemon.</p>
      <UiTextField
        v-model="password"
        label="Password"
        type="password"
        :error="error"
        autocomplete="current-password"
      />
      <UiButton type="submit" variant="primary" :busy="busy">Sign in</UiButton>
    </form>
  </main>
</template>

<style scoped>
.login {
  display: grid;
  place-items: center;
  min-height: 100vh;
  padding: var(--space-xl);
  background: var(--color-bg);
}

.card {
  display: grid;
  gap: var(--space-lg);
  width: min(24rem, 100%);
  padding: var(--space-xl);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background: var(--color-panel);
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
}
</style>
