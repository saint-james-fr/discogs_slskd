<script setup lang="ts">
/**
 * Daemon sign-in account (browser builds only). Changing it ends every session; the next sign-in uses the new
 * credentials. Username is prefilled so changing only the password is one form.
 */
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";

import { authStatus, changeCredentials } from "@/app/auth";
import UiButton from "@/shared/ui/UiButton.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

const client = useQueryClient();
const status = useQuery({
  queryKey: ["auth-status"] as const,
  queryFn: authStatus,
});

const username = ref("");
const currentPassword = ref("");
const password = ref("");
const confirm = ref("");
const error = ref<string>();
const saved = ref(false);
const busy = ref(false);

watch(
  () => status.data.value?.username,
  (value) => {
    if (value !== null && value !== undefined && username.value === "") {
      username.value = value;
    }
  },
  { immediate: true },
);

const accountId = computed(() => status.data.value?.username ?? "—");

const canSave = computed(
  () =>
    username.value.trim() !== "" &&
    currentPassword.value !== "" &&
    password.value !== "" &&
    password.value === confirm.value,
);

const save = async () => {
  if (busy.value || !canSave.value) {
    return;
  }
  error.value = undefined;
  saved.value = false;
  busy.value = true;
  try {
    const outcome = await changeCredentials(currentPassword.value, username.value, password.value);
    if (outcome === "ok") {
      currentPassword.value = "";
      password.value = "";
      confirm.value = "";
      saved.value = true;
      await client.invalidateQueries({ queryKey: ["auth-status"] });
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
  <section class="section" aria-labelledby="profile-title">
    <header class="section-head">
      <h2 id="profile-title">Profile</h2>
      <p class="section-note">
        The one account used to sign in to this daemon. Changing it signs out every other browser.
      </p>
    </header>

    <UiSettingsGroup>
      <UiSettingsRow label="Signed in as" description="The id this daemon asks for on the login page.">
        <code class="account-id">{{ accountId }}</code>
      </UiSettingsRow>

      <UiSettingsRow
        label="Username and password"
        description="Choose a new id or password. Your current password is required, and the new one is hashed before it is written."
        layout="stacked"
      >
        <form class="form" @submit.prevent="save">
          <UiTextField v-model="username" label="Username" autocomplete="username" spellcheck="false" />
          <UiTextField
            v-model="currentPassword"
            label="Current password"
            type="password"
            autocomplete="current-password"
          />
          <UiTextField v-model="password" label="New password" type="password" autocomplete="new-password" />
          <UiTextField
            v-model="confirm"
            label="Confirm new password"
            type="password"
            autocomplete="new-password"
          />
          <p v-if="error" class="error" role="alert">{{ error }}</p>
          <p v-if="saved" class="status" role="status">
            Saved. Use the new credentials the next time you sign in.
          </p>
          <div class="form-actions">
            <UiButton type="submit" variant="primary" size="sm" :busy="busy" :disabled="!canSave">
              Save password
            </UiButton>
          </div>
        </form>
      </UiSettingsRow>
    </UiSettingsGroup>
  </section>
</template>

<style scoped>
.section {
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

.account-id {
  padding: var(--space-2xs) var(--space-sm);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-sm);
  background-color: var(--color-panel-2);
  color: var(--color-fg);
  font-size: var(--font-size-callout);
  font-variant-numeric: tabular-nums;
}

.form {
  display: grid;
  gap: var(--space-md);
  max-width: 26rem;
}

.form-actions {
  display: flex;
  justify-content: flex-end;
}

.error {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}

.status {
  margin: 0;
  color: var(--color-ok);
  font-size: var(--font-size-callout);
}
</style>
