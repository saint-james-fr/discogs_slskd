<script setup lang="ts">
import { onMounted, ref } from "vue";

import UiButton from "@/shared/ui/UiButton.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { authStatus, register, signIn } from "./auth";

const emit = defineEmits<{ signedIn: [] }>();

const mode = ref<"checking" | "signin" | "signup">("checking");
const username = ref("admin");
const password = ref("");
const confirm = ref("");
const error = ref<string>();
const busy = ref(false);

onMounted(async () => {
  try {
    const status = await authStatus();
    mode.value = status.configured ? "signin" : "signup";
    if (status.username !== null) {
      username.value = status.username;
    }
  } catch {
    // A daemon that cannot answer still needs a form; sign-in is the safe guess.
    mode.value = "signin";
  }
});

const submit = async () => {
  if (busy.value) {
    return;
  }
  error.value = undefined;
  if (mode.value === "signup" && password.value !== confirm.value) {
    error.value = "The two passwords do not match.";
    return;
  }
  busy.value = true;
  try {
    if (mode.value === "signup") {
      const outcome = await register(username.value, password.value);
      if (outcome === "ok") {
        emit("signedIn");
        return;
      }
      if (outcome === "taken") {
        mode.value = "signin";
        error.value = "An account already exists. Sign in instead.";
        return;
      }
      error.value = "Pick a name and a password.";
      return;
    }
    const outcome = await signIn(username.value, password.value);
    if (outcome === "ok") {
      emit("signedIn");
      return;
    }
    error.value =
      outcome === "throttled" ? "Too many attempts. Wait a few minutes." : "Wrong name or password.";
  } catch (failure) {
    error.value = failure instanceof Error ? failure.message : "The daemon did not answer.";
  } finally {
    busy.value = false;
  }
};
</script>

<template>
  <main class="login">
    <form v-if="mode !== 'checking'" class="card" @submit.prevent="submit">
      <div class="head">
        <img class="logo" src="/logo.png" alt="" width="44" height="44" />
        <h1>Dark Soulseek</h1>
        <p class="lede">
          {{ mode === "signup" ? "Create the account for this daemon." : "Sign in to this daemon." }}
        </p>
      </div>
      <UiTextField v-model="username" label="Username" autocomplete="username" />
      <UiTextField
        v-model="password"
        label="Password"
        type="password"
        :error="error"
        :autocomplete="mode === 'signup' ? 'new-password' : 'current-password'"
      />
      <UiTextField
        v-if="mode === 'signup'"
        v-model="confirm"
        label="Confirm password"
        type="password"
        autocomplete="new-password"
      />
      <UiButton type="submit" variant="primary" :busy="busy">
        {{ mode === "signup" ? "Create account" : "Sign in" }}
      </UiButton>
    </form>
  </main>
</template>

<style scoped>
.login {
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
  width: min(22rem, 100%);
  padding: var(--space-xl);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background: var(--color-panel);
  box-shadow: var(--shadow-sm);
}

.head {
  display: grid;
  justify-items: center;
  gap: var(--space-sm);
  text-align: center;
}

.logo {
  display: block;
  width: 44px;
  height: 44px;
  border-radius: var(--radius-md);
  object-fit: contain;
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
