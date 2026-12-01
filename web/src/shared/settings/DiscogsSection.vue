<script setup lang="ts">
import { ref, watch } from "vue";

import { commands } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";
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
    <header class="section-head">
      <h2 id="discogs-title">Discogs</h2>
      <p class="section-note">
        Syncs your Discogs Collection, Wantlist, and release tracklists. darksoulseek only reads from Discogs
        and never modifies your account.
      </p>
    </header>

    <UiSettingsGroup>
      <template v-if="connected">
        <UiSettingsRow
          label="Connected account"
          :description="`Connected as ${username ?? 'Discogs user'}. Disconnecting stops future Discogs syncs without deleting your local library.`"
          hint="Your personal access token stays in the system keychain and is never sent to the browser."
        >
          <template #meta>
            <UiPill tone="ok">Connected</UiPill>
          </template>
          <UiButton size="sm" :busy="disconnect.isPending.value" @click="disconnect.mutate(undefined)">
            Disconnect
          </UiButton>
        </UiSettingsRow>
      </template>

      <template v-else>
        <UiSettingsRow
          label="Personal access token"
          description="Generate a token in Discogs (Settings → Developers) and paste it here to sync your catalog and tracklists."
          hint="Verified immediately with Discogs and stored securely in the system keychain."
          layout="stacked"
        >
          <form class="connect" @submit.prevent="submit">
            <UiTextField
              v-model="token"
              label="Personal access token"
              hide-label
              type="password"
              autocomplete="off"
              spellcheck="false"
              placeholder="Paste your Discogs personal access token"
              :error="connect.message()"
            />
            <div class="form-actions">
              <UiButton
                type="submit"
                variant="primary"
                size="sm"
                :busy="connect.isPending.value"
                :disabled="token.trim() === ''"
              >
                Connect
              </UiButton>
            </div>
          </form>
        </UiSettingsRow>
      </template>
    </UiSettingsGroup>

    <p v-if="disconnect.message()" class="error" role="alert">{{ disconnect.message() }}</p>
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

.connect {
  display: grid;
  gap: var(--space-md);
}

/* A form's action is still a row action: it sits at the trailing edge. */
.form-actions {
  display: flex;
  justify-content: flex-end;
}

.error {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}
</style>
