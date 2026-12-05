<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed } from "vue";
import { useRouter } from "vue-router";

import { listLink } from "@/app/list-memory";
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
const client = useQueryClient();
const settings = useQuery(settingsQuery);

const legacy = useQuery({
  queryKey: ["legacy"] as const,
  queryFn: () => commands.getLegacyStatus(),
  retry: false,
});

const imported = useMutation({
  mutationFn: () => commands.importLegacy(),
  onSuccess: () => {
    // The import adopts the account and marks setup done, so the settings the shell gates on are stale now.
    void client.invalidateQueries({ queryKey: settingsQuery.queryKey });
    void client.invalidateQueries({ queryKey: ["library"] });
  },
});

const errorMessage = (error: unknown): string =>
  typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error);

const importError = computed(() => (imported.error.value ? errorMessage(imported.error.value) : undefined));

/**
 * What the import could not bring over, in the user's words. Read from the settings as they are *after* the import
 * rather than from its counts: the point is what is still missing, not what was attempted.
 */
const missingAfterImport = computed(() => {
  const current = settings.data.value;
  if (!current || !imported.data.value) {
    return [];
  }
  const missing: string[] = [];
  if (!current.folders) {
    missing.push("folders");
  }
  if (!current.discogsConnected) {
    missing.push("Discogs connection");
  }
  if (!current.soulseekReady) {
    missing.push("Soulseek account");
  }
  return missing;
});

const ready = computed(() => {
  const current = settings.data.value;
  return Boolean(current?.folders && current.discogsConnected && current.soulseekReady);
});

const finish = useSettingsMutation(() => commands.finishOnboarding());

const done = () => {
  finish.mutate(undefined, {
    onSuccess: () => {
      void router.replace(listLink("library"));
    },
  });
};
</script>

<template>
  <main class="setup" tabindex="-1" aria-labelledby="setup-title" :aria-busy="settings.isPending.value">
    <UiPageHeader
      eyebrow="Welcome"
      title="Set up darksoulseek"
      title-id="setup-title"
      description="Connect the folders and accounts the app needs. Everything can be changed later in Settings."
    />
    <UiSkeleton v-if="settings.isPending.value" shape="text" :lines="6" />
    <UiEmptyState
      v-else-if="!settings.data.value"
      icon="alert"
      role="alert"
      title="Could not read the settings"
      body="The app's store did not answer. Restart the app; if it happens again, the log says why."
    />
    <template v-else>
      <!--
        Today's app left a database here: the import supplies the folders, the accounts and the collection, so setup
        is one button. The forms would only ask again for what the import just wrote.
      -->
      <section v-if="legacy.data.value?.found" class="section" aria-labelledby="bring-over-title">
        <h2 id="bring-over-title">Bring your library over</h2>
        <p>
          Today's darksoulseek left {{ legacy.data.value.releases }} releases and
          {{ legacy.data.value.files }} files on this computer. Importing copies them here, reading the old
          one without writing to it, with its folders, accounts and settings. Running it again only adds what
          is new.
        </p>
        <p v-if="importError" role="alert">{{ importError }}</p>
        <div>
          <UiButton
            variant="primary"
            :busy="imported.isPending.value"
            :disabled="imported.isSuccess.value"
            @click="imported.mutate()"
          >
            {{ imported.isSuccess.value ? "Imported" : "Import my library" }}
          </UiButton>
        </div>
        <template v-if="imported.data.value">
          <!-- What is already here is the news when nothing new was needed: "0 releases" alone reads like a failure. -->
          <p v-if="imported.data.value.releases === 0 && imported.data.value.skipped > 0">
            Your library was already here: {{ imported.data.value.skipped }} releases, nothing new to add.
            <template v-if="imported.data.value.folders > 0 || imported.data.value.secrets.length > 0">
              Filled in {{ imported.data.value.folders }} folder paths and
              {{ imported.data.value.secrets.length }} accounts.
            </template>
          </p>
          <p v-else>
            Brought over {{ imported.data.value.releases }} releases,
            {{ imported.data.value.guessedTracks }} tracks read from file names,
            {{ imported.data.value.folders }} folder paths and
            {{ imported.data.value.secrets.length }} accounts.
          </p>
          <!-- Only what the old app could not supply is worth the user's attention. -->
          <p v-if="missingAfterImport.length > 0" role="alert">
            The old app had no {{ missingAfterImport.join(", ") }}. Set
            {{ missingAfterImport.length === 1 ? "it" : "them" }} in Settings after finishing.
          </p>
          <div>
            <UiButton variant="primary" :busy="finish.isPending.value" @click="done"> Finish setup </UiButton>
          </div>
        </template>
      </section>
      <!-- Nothing to import: ask for the folders and accounts by hand, as a first install does. -->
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
  padding: env(safe-area-inset-top) var(--space-2xl) calc(var(--space-2xl) + env(safe-area-inset-bottom));
  min-height: 100dvh;
}

.section {
  display: grid;
  gap: var(--space-md);
}
</style>
