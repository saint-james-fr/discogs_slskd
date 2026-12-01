<script setup lang="ts">
import { useMutation, useQuery } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";

import { engineLight } from "@/app/engine-light";
import { engineStatusQuery } from "@/app/queries";
import { commands, errorMessage, type SettingsDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSegmentedControl, { type Segment } from "@/shared/ui/UiSegmentedControl.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiSettingsRow from "@/shared/ui/UiSettingsRow.vue";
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
const bundledError = computed(() => useBundled.message());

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
const light = computed(() => engineLight(engine.data.value, engine.isError.value));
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
    <header class="section-head">
      <h2 id="soulseek-title">Soulseek</h2>
      <p class="section-note">
        Choose how darksoulseek connects to the Soulseek network and verify your inbound peer port.
      </p>
    </header>

    <!-- The rail's dot leads here, so the reason it is not green is stated where it can be fixed. -->
    <p class="engine-line" :data-state="light.state">
      <span class="engine-dot" aria-hidden="true" />
      {{ light.title }}
    </p>

    <UiSettingsGroup title="Engine" title-id="engine-group-title">
      <UiSettingsRow
        label="Soulseek engine"
        description="Run the bundled slskd managed by darksoulseek, or connect to an existing slskd server you run yourself."
      >
        <UiSegmentedControl v-model="mode" label="Which slskd to use" :options="modes" />
      </UiSettingsRow>

      <UiSettingsRow
        v-if="mode === 'bundled'"
        label="Soulseek account"
        description="Give the built-in engine its own Soulseek username and password."
        hint="Signing into the same Soulseek account in another client disconnects the app. Your password stays in the system keychain."
        layout="stacked"
      >
        <template v-if="settings.soulseekUsername && settings.soulseekPasswordSet" #meta>
          <UiPill tone="ok">Signs in as {{ settings.soulseekUsername }}.</UiPill>
        </template>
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
              This install signs in as {{ swapping }}. Saving {{ username.trim() }} signs {{ swapping }} out
              of the app.
            </p>
            <div class="form-actions">
              <UiButton variant="danger" size="sm" :busy="saveAccount.isPending.value" @click="save(true)">
                Replace {{ swapping }}
              </UiButton>
            </div>
          </div>
          <div v-else class="form-actions">
            <UiButton
              type="submit"
              variant="primary"
              size="sm"
              :busy="saveAccount.isPending.value"
              :disabled="username.trim() === ''"
            >
              Save account
            </UiButton>
          </div>
        </form>
      </UiSettingsRow>

      <UiSettingsRow
        v-else
        label="External slskd server"
        description="Enter the address and API key of an slskd instance you already operate."
        hint="Tested immediately on connect; the API key stays in the system keychain."
        layout="stacked"
      >
        <template v-if="settings.engine.kind === 'external' && settings.externalKeySet" #meta>
          <UiPill tone="ok">Connected to {{ settings.engine.url }}.</UiPill>
        </template>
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
          <div class="form-actions">
            <UiButton
              type="submit"
              variant="primary"
              size="sm"
              :busy="connect.isPending.value"
              :disabled="url.trim() === '' || apiKey.trim() === ''"
            >
              Connect
            </UiButton>
          </div>
        </form>
      </UiSettingsRow>
    </UiSettingsGroup>

    <p v-if="bundledError" class="error" role="alert">{{ bundledError }}</p>

    <UiSettingsGroup title="Port forwarding" title-id="port-title">
      <UiSettingsRow
        :label="`Inbound TCP port ${String(port)}`"
        :description="`Peers download from you and send you search results on TCP port ${String(port)}. Forward it to this computer on your router for the best search results.`"
        hint="Checks reachability from outside your local network."
      >
        <UiButton size="sm" :busy="checkingPort" @click="checkPort()">Check the port</UiButton>
      </UiSettingsRow>
      <UiSettingsRow v-if="portCheck" layout="stacked">
        <p class="port-result" role="status">
          <UiPill :tone="portCheck.reachable ? 'ok' : 'bad'">{{
            portCheck.reachable ? "Open" : "Closed"
          }}</UiPill>
          <span>{{ portCheck.detail }}</span>
        </p>
      </UiSettingsRow>
    </UiSettingsGroup>

    <p v-if="portCheckError" class="error" role="alert">{{ errorMessage(portCheckError) }}</p>
  </section>
</template>

<style scoped>
.engine-line {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.engine-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: var(--radius-pill);
  background-color: var(--color-fg-3);
}

.engine-line[data-state="ok"] .engine-dot {
  background-color: var(--color-ok);
}

.engine-line[data-state="warn"] .engine-dot {
  background-color: var(--color-warn);
}

.engine-line[data-state="bad"] .engine-dot {
  background-color: var(--color-bad);
}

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

.form,
.confirm {
  display: grid;
  gap: var(--space-md);
}

/* A form's action is still a row action: it sits at the trailing edge. */
.form-actions {
  display: flex;
  justify-content: flex-end;
}

.confirm p {
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
}

.port-result {
  display: grid;
  grid-template-columns: max-content 1fr;
  align-items: baseline;
  gap: var(--space-md);
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
}

.error {
  margin: 0;
  color: var(--color-bad);
  font-size: var(--font-size-callout);
}
</style>
