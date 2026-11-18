<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";
import { useRouter } from "vue-router";

import { settingsQuery } from "@/app/queries";
import { commands } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

import DiscogsSection from "@/shared/settings/DiscogsSection.vue";
import FoldersSection from "@/shared/settings/FoldersSection.vue";
import PreferencesSection from "@/shared/settings/PreferencesSection.vue";
import SoulseekSection from "@/shared/settings/SoulseekSection.vue";
import { useSettingsMutation } from "@/shared/settings/settings-mutation";

const router = useRouter();
const settings = useQuery(settingsQuery);

const ready = computed(() => {
  const current = settings.data.value;
  return Boolean(current?.folders && current.discogsConnected && current.soulseekReady);
});

const finish = useSettingsMutation(() => commands.finishOnboarding());

const done = () => {
  finish.mutate(undefined, {
    onSuccess: () => {
      void router.replace({ name: "library" });
    },
  });
};
</script>

<template>
  <main class="setup" tabindex="-1" aria-labelledby="setup-title" :aria-busy="settings.isPending.value">
    <UiPageHeader title="Set up darksoulseek" title-id="setup-title" />
    <UiSkeleton v-if="settings.isPending.value" shape="text" :lines="6" />
    <UiEmptyState
      v-else-if="!settings.data.value"
      icon="alert"
      role="alert"
      title="Could not read the settings"
      body="The app's store did not answer. Restart the app; if it happens again, the log says why."
    />
    <template v-else>
      <FoldersSection :saved="settings.data.value.folders" />
      <DiscogsSection
        :connected="settings.data.value.discogsConnected"
        :username="settings.data.value.discogsUsername"
      />
      <SoulseekSection :settings="settings.data.value" />
      <PreferencesSection :preferences="settings.data.value.preferences" />
      <section class="section" aria-labelledby="finish-title">
        <h2 id="finish-title">Finish</h2>
        <p v-if="!ready">Save the folders, connect Discogs and set up Soulseek to continue.</p>
        <p v-else>Finishing starts a full sync of your Discogs collection and wantlist.</p>
        <p v-if="finish.message()" role="alert">{{ finish.message() }}</p>
        <div>
          <UiButton variant="primary" :disabled="!ready" :busy="finish.isPending.value" @click="done">
            Finish setup
          </UiButton>
        </div>
      </section>
    </template>
  </main>
</template>

<style scoped>
.setup {
  display: grid;
  outline: none;
  gap: var(--space-2xl);
  max-width: 640px;
  margin-inline: auto;
  padding: 0 var(--space-2xl) var(--space-2xl);
}

.section {
  display: grid;
  gap: var(--space-md);
}
</style>
