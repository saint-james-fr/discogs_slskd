<script setup lang="ts">
import { useMutation, useQuery } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";

import { engineStatusQuery } from "@/app/queries";
import { commands, errorMessage, type SettingsDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSegmentedControl, { type Segment } from "@/shared/ui/UiSegmentedControl.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { useSettingsMutation } from "./settings-mutation";

const { settings } = defineProps<{ settings: SettingsDto }>();

type Mode = SettingsDto["engine"]["kind"];

const modes: Segment<Mode>[] = [
  { value: "bundled", label: "Built in" },
  { value: "external", label: "My own slskd" },
];

/** What the screen shows; the stored mode changes only once the user's own slskd answered, or on going back. */
const shown = ref<Mode>(settings.engine.kind);

const useBundled = useSettingsMutation(() => commands.useBundledEngine());

const mode = computed({
  get: () => shown.value,
  set: (value: Mode) => {
    shown.value = value;
    if (value === "bundled" && settings.engine.kind === "external") {
      useBundled.mutate(undefined, {
        onError: () => {
          shown.value = "external";
        },
      });
    }
  },
});

const username = ref(settings.soulseekUsername ?? "");
const password = ref("");
/** Set when the user typed another account than the saved one: saving it signs the saved one out (1.8). */
const swapping = ref<string>();

const saveAccount = useSettingsMutation((confirmSwap: boolean) =>
  commands.saveSoulseekAccount(username.value, password.value, confirmSwap),
);

watch([username, password], () => {
  if (!saveAccount.isPending.value) {
    saveAccount.reset();
  }
  swapping.value = undefined;
});

const save = (confirmSwap: boolean) => {
  const current = settings.soulseekUsername;
  if (!confirmSwap && current !== null && username.value.trim() !== current) {
    swapping.value = current;
    return;
  }
  saveAccount.mutate(confirmSwap, {
    onSuccess: () => {
      password.value = "";
      swapping.value = undefined;
    },
  });
};

const url = ref(settings.engine.kind === "external" ? settings.engine.url : "");
const apiKey = ref("");

const connect = useSettingsMutation(() => commands.useExternalEngine(url.value, apiKey.value));

watch([url, apiKey], () => {
  connect.reset();
});

const connectExternal = () => {
  connect.mutate(undefined, {
    onSuccess: () => {
      apiKey.value = "";
    },
  });
};

const engine = useQuery(engineStatusQuery);
const port = computed(() => engine.data.value?.listenPort ?? 50300);

const {
  mutate: checkPort,
  data: portCheck,
  error: portCheckError,
  isPending: checkingPort,
} = useMutation({ mutationFn: () => commands.checkListenPort() });
</script>

<template>
  <section class="section" aria-labelledby="soulseek-title">
    <h2 id="soulseek-title">Soulseek</h2>
    <UiSegmentedControl v-model="mode" label="Which slskd to use" :options="modes" />
    <p v-if="useBundled.message()" role="alert">{{ useBundled.message() }}</p>
    <template v-if="mode === 'bundled'">
      <p>
        The app runs its own slskd. Give it a Soulseek account of its own: signing in with the same account
        elsewhere signs the app out. The password stays in the system keychain.
      </p>
      <p v-if="settings.soulseekUsername && settings.soulseekPasswordSet">
        Signs in as {{ settings.soulseekUsername }}.
      </p>
      <form class="form" @submit.prevent="save(false)">
        <UiTextField v-model="username" label="Soulseek username" autocomplete="off" spellcheck="false" />
        <UiTextField
          v-model="password"
          label="Soulseek password"
          type="password"
          autocomplete="off"
          :placeholder="settings.soulseekPasswordSet ? 'Saved; leave blank to keep it' : undefined"
          :error="saveAccount.message()"
        />
        <div v-if="swapping" class="confirm" role="alert">
          <p>
            This install signs in as {{ swapping }}. Saving {{ username.trim() }} signs {{ swapping }} out of
            the app.
          </p>
          <div>
            <UiButton variant="danger" :busy="saveAccount.isPending.value" @click="save(true)"
              >Replace {{ swapping }}</UiButton
            >
          </div>
        </div>
        <div v-else>
          <UiButton
            type="submit"
            variant="primary"
            :busy="saveAccount.isPending.value"
            :disabled="username.trim() === ''"
            >Save account</UiButton
          >
        </div>
      </form>
    </template>
    <template v-else>
      <p>
        Use an slskd you already run. The app checks the address and API key now; the key stays in the system
        keychain.
      </p>
      <p v-if="settings.engine.kind === 'external' && settings.externalKeySet">
        Connected to {{ settings.engine.url }}.
      </p>
      <form class="form" @submit.prevent="connectExternal">
        <UiTextField
          v-model="url"
          label="slskd address"
          placeholder="http://localhost:5030"
          autocomplete="off"
          spellcheck="false"
        />
        <UiTextField
          v-model="apiKey"
          label="slskd API key"
          type="password"
          autocomplete="off"
          :error="connect.message()"
        />
        <div>
          <UiButton
            type="submit"
            variant="primary"
            :busy="connect.isPending.value"
            :disabled="url.trim() === '' || apiKey.trim() === ''"
            >Connect</UiButton
          >
        </div>
      </form>
    </template>
    <h3 id="port-title">Port forwarding</h3>
    <p>
      Peers download from you and send you search results on TCP port {{ port }}. Forward it to this computer
      on your router, then check it from outside.
    </p>
    <div>
      <UiButton :busy="checkingPort" @click="checkPort()">Check the port</UiButton>
    </div>
    <p v-if="portCheck" class="port-result" role="status">
      <UiPill :tone="portCheck.reachable ? 'ok' : 'bad'">{{
        portCheck.reachable ? "Open" : "Closed"
      }}</UiPill>
      {{ portCheck.detail }}
    </p>
    <p v-if="portCheckError" role="alert">{{ errorMessage(portCheckError) }}</p>
  </section>
</template>

<style scoped>
.section,
.form,
.confirm,
.port-result {
  display: grid;
  gap: var(--space-md);
}

.port-result {
  grid-template-columns: max-content 1fr;
  align-items: baseline;
}
</style>
