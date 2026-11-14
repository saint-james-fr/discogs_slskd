<script setup lang="ts">
import { onMounted, ref } from "vue";

import { checkSetup, type SetupCheck } from "../api.ts";
import { errorMessageFor } from "../format.ts";
import AppIcon from "./AppIcon.vue";
import SetupStatusPanel from "./SetupStatusPanel.vue";

const connectionCheck = ref<SetupCheck | null>(null);
const isChecking = ref(false);
const checkError = ref<string | null>(null);

const runCheck = async (): Promise<void> => {
  if (isChecking.value) return;
  isChecking.value = true;
  checkError.value = null;
  try {
    connectionCheck.value = await checkSetup();
  } catch (error) {
    checkError.value = errorMessageFor(error, "The check failed.");
  } finally {
    isChecking.value = false;
  }
};

onMounted(() => void runCheck());
</script>

<template>
  <div class="block">
    <div class="actions">
      <button type="button" :disabled="isChecking" @click="runCheck">
        <AppIcon name="refresh" />
        {{ isChecking ? "Checking…" : "Check again" }}
      </button>
    </div>
    <SetupStatusPanel v-if="connectionCheck" :check="connectionCheck" :show-diagnostics-link="true" />
    <p v-if="checkError" class="error" role="alert">{{ checkError }}</p>
  </div>
</template>