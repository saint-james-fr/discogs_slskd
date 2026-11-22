<script setup lang="ts">
import { useMutation, useQuery, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";

import { autoQuery, settingsQuery } from "@/app/queries";
import { commands, errorMessage, type ScheduleDto } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCheckbox from "@/shared/ui/UiCheckbox.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSwitch from "@/shared/ui/UiSwitch.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { WEEKDAYS, clockTime, minutesOf, pausedText, stagesOff, windowLine } from "./auto-text";

const client = useQueryClient();
const auto = useQuery(autoQuery);
const settings = useQuery(settingsQuery);

const view = computed(() => auto.data.value);

/** A stage toggle is a preference: it saves at once and the pass reads it fresh. */
const saveStage = useMutation({
  mutationFn: (patch: { autoSearch?: boolean; autoTransfer?: boolean; autoIncludeWantlist?: boolean }) => {
    const preferences = settings.data.value?.preferences;
    if (preferences === undefined) {
      return Promise.reject(new Error("settings are not loaded yet"));
    }
    return commands.savePreferences({ ...preferences, ...patch });
  },
  onSuccess: () => client.invalidateQueries({ queryKey: settingsQuery.queryKey }),
});

const searchOn = computed({
  get: () => view.value?.searchOn ?? false,
  set: (on: boolean) => {
    saveStage.mutate({ autoSearch: on });
  },
});

const transferOn = computed({
  get: () => view.value?.transferOn ?? false,
  set: (on: boolean) => {
    saveStage.mutate({ autoTransfer: on });
  },
});

/** Widening the scope is a preference like the stages, but it changes which releases they see (story 7.2). */
const includeWantlist = computed({
  get: () => view.value?.includeWantlist ?? false,
  set: (on: boolean) => {
    saveStage.mutate({ autoIncludeWantlist: on });
  },
});

/** The window editor works on a copy until saved, so a half-edited window never changes behaviour. */
const draft = ref<ScheduleDto | null>(null);

watch(
  view,
  (current) => {
    if (current !== undefined) {
      draft.value = { ...current.schedule, days: [...current.schedule.days] };
    }
  },
  { immediate: true },
);

const saveSchedule = useMutation({
  mutationFn: (schedule: ScheduleDto) => commands.saveSchedule(schedule),
  onSuccess: () => {
    void client.invalidateQueries({ queryKey: autoQuery.queryKey });
    void client.invalidateQueries({ queryKey: settingsQuery.queryKey });
  },
});

const dirty = computed(() => {
  const current = view.value?.schedule;
  const edited = draft.value;
  if (current === undefined || edited === null) {
    return false;
  }
  return (
    current.startMinute !== edited.startMinute ||
    current.endMinute !== edited.endMinute ||
    current.days.some((day, index) => day !== edited.days[index])
  );
});

const saveDraft = () => {
  if (draft.value !== null) {
    saveSchedule.mutate(draft.value);
  }
};

const toggleDay = (index: number) => {
  if (draft.value !== null) {
    const days = [...draft.value.days];
    days[index] = !days[index];
    draft.value = { ...draft.value, days };
  }
};

/** One pass now: the same work the app's own loop does on its next turn. */
const passNow = useMutation({
  mutationFn: () => commands.runAutoPass(),
  onSuccess: () => client.invalidateQueries({ queryKey: autoQuery.queryKey }),
});

const passLine = computed(() => {
  const result = passNow.data.value;
  if (result === undefined) {
    return undefined;
  }
  if (result.paused !== null) {
    return `Nothing started: ${pausedText[result.paused]}`;
  }
  return result.started === 0
    ? "Nothing to start right now."
    : `Started ${String(result.started)} ${result.started === 1 ? "release" : "releases"}.`;
});

const error = computed(() => {
  for (const failure of [
    auto.error.value,
    saveStage.error.value,
    saveSchedule.error.value,
    passNow.error.value,
  ]) {
    if (failure) {
      return errorMessage(failure);
    }
  }
  return undefined;
});
</script>

<template>
  <section class="auto" aria-labelledby="auto-title" :aria-busy="auto.isPending.value">
    <UiPageHeader title="Auto" title-id="auto-title">
      <template v-if="view?.paused" #status>
        <UiPill tone="warn">{{ view.paused === "both_stages_off" ? "Off" : "Paused" }}</UiPill>
      </template>
    </UiPageHeader>
    <UiEmptyState
      v-if="auto.isError.value"
      icon="alert"
      role="alert"
      title="Could not load Auto"
      body="The app's store did not answer. Restart the app; if it happens again, the log says why."
    />
    <template v-else-if="view">
      <p v-if="error" role="alert">{{ error }}</p>
      <p v-if="view.paused" class="paused" role="status">{{ pausedText[view.paused] }}</p>

      <h2>Stages</h2>
      <div class="stage">
        <UiSwitch v-model="searchOn" label="Hunt releases in the collection that nobody has hunted" />
        <p class="stage-detail">
          {{ view.hunts }} {{ view.hunts === 1 ? "release waits" : "releases wait" }} for a hunt.
        </p>
      </div>
      <div class="stage">
        <UiSwitch v-model="transferOn" label="Download the best source of a release that has candidates" />
        <p class="stage-detail">
          {{ view.downloads }} {{ view.downloads === 1 ? "release has" : "releases have" }} something ready.
        </p>
      </div>
      <p class="stage-note">
        Automatic downloads stay at or above your quality floor; a source under it is your choice, on the
        release page.
      </p>
      <div class="stage">
        <UiSwitch v-model="includeWantlist" label="Include the wantlist in what the stages may start" />
        <p class="stage-detail">Off, only the collection is fed.</p>
      </div>

      <h2>Window</h2>
      <p class="window-line">{{ draft ? windowLine(draft) : "" }}</p>
      <div v-if="draft" class="window">
        <UiTextField
          :model-value="clockTime(draft.startMinute)"
          class="clock"
          label="Starts"
          type="time"
          size="sm"
          @update:model-value="(value) => (draft = { ...draft!, startMinute: minutesOf(value) })"
        />
        <UiTextField
          :model-value="clockTime(draft.endMinute)"
          class="clock"
          label="Ends"
          type="time"
          size="sm"
          @update:model-value="(value) => (draft = { ...draft!, endMinute: minutesOf(value) })"
        />
        <div class="days" role="group" aria-label="Days">
          <UiCheckbox
            v-for="(day, index) in WEEKDAYS"
            :key="day"
            :model-value="draft.days[index] === true"
            :label="day"
            @update:model-value="toggleDay(index)"
          />
        </div>
        <UiButton
          variant="primary"
          size="sm"
          :disabled="!dirty"
          :busy="saveSchedule.isPending.value"
          @click="saveDraft"
        >
          Save window
        </UiButton>
      </div>

      <h2>Now</h2>
      <div class="now">
        <UiButton
          size="sm"
          :busy="passNow.isPending.value"
          :disabled="stagesOff(view)"
          @click="passNow.mutate()"
        >
          Run a pass now
        </UiButton>
        <p v-if="passLine" class="pass-line" role="status">{{ passLine }}</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.auto {
  display: grid;
  gap: var(--space-md);
  align-content: start;
}

.head {
  display: flex;
  align-items: center;
  gap: var(--space-md);
}

.paused {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.stage,
.now {
  display: grid;
  gap: var(--space-2xs);
}

.stage-detail,
.stage-note,
.window-line,
.pass-line {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}

.window {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  gap: var(--space-md);
}

.days {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-md);
}

/* The two clock fields share what the day toggles leave, so Save window closes the line at the right edge. */
.clock {
  flex: 1 1 8rem;
}
</style>
