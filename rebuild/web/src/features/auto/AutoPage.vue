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
import AutoScopePanel from "@/shared/settings/AutoScopePanel.vue";

import { WEEKDAYS, clockTime, minutesOf, pausedText, stagesLine, stagesOff, windowLine } from "./auto-text";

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
  onSuccess: () => {
    void client.invalidateQueries({ queryKey: settingsQuery.queryKey });
    // The switches read AutoView, not Settings: without this the master switch snaps back until a reload.
    void client.invalidateQueries({ queryKey: autoQuery.queryKey });
  },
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

/** The master switch: on when any stage is on, so one click stops everything the stages started. */
const autoOn = computed(() => (view.value === undefined ? false : !stagesOff(view.value)));

/** The master switch owns both stages. Turning it on turns both on; off stops both; the stage switches stay the
 * fine-grained controls. */
const toggleAuto = () => {
  const next = !autoOn.value;
  saveStage.mutate({ autoSearch: next, autoTransfer: next });
};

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
      <template v-if="view" #status>
        <UiPill :tone="view.paused ? 'warn' : 'ok'">{{
          view.paused ? (view.paused === "both_stages_off" ? "Off" : "Paused") : "On"
        }}</UiPill>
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

      <div class="layout">
        <section class="panel" aria-labelledby="stages-title">
          <div class="panel-head">
            <h2 id="stages-title">Stages</h2>
            <p class="panel-note">What Auto may start on its own.</p>
          </div>
          <div class="stage">
            <UiSwitch v-model="searchOn" label="Hunt releases in the collection that nobody has hunted" />
            <p class="stage-detail">
              {{ view.hunts }} {{ view.hunts === 1 ? "release waits" : "releases wait" }} for a hunt.
            </p>
          </div>
          <div class="stage">
            <UiSwitch
              v-model="transferOn"
              label="Download the best source of a release that has candidates"
            />
            <p class="stage-detail">
              {{ view.downloads }} {{ view.downloads === 1 ? "release has" : "releases have" }} something
              ready.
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
        </section>

        <section class="panel" aria-labelledby="scope-title">
          <div class="panel-head">
            <h2 id="scope-title">Scope</h2>
            <p class="panel-note">
              Which releases the stages may feed: the collection, and the wantlist when it is included.
            </p>
          </div>
          <AutoScopePanel :scope="settings.data.value?.autoScope ?? null" />
        </section>

        <div class="side">
          <section class="panel action" :data-on="autoOn ? 'true' : 'false'" aria-labelledby="action-title">
            <div class="panel-head">
              <h2 id="action-title">Automation</h2>
              <p class="panel-note">
                One switch for both stages. Off stops both; turning it on from off starts both.
              </p>
            </div>
            <button
              type="button"
              class="master"
              role="switch"
              :aria-checked="autoOn"
              :aria-label="autoOn ? 'Turn automation off' : 'Turn automation on'"
              :aria-busy="saveStage.isPending.value"
              :disabled="saveStage.isPending.value"
              @click="toggleAuto"
            >
              <span class="master-copy">
                <span class="master-state">
                  <span class="master-dot" aria-hidden="true" />
                  {{ autoOn ? "Automation is on" : "Automation is off" }}
                </span>
                <span class="master-line">{{ stagesLine(view) }}</span>
              </span>
              <span class="master-track" aria-hidden="true"><span class="master-knob" /></span>
            </button>
            <p v-if="view.paused" class="pause" role="status">{{ pausedText[view.paused] }}</p>
            <div class="pass">
              <UiButton
                variant="plain"
                size="sm"
                :busy="passNow.isPending.value"
                :disabled="stagesOff(view)"
                @click="passNow.mutate()"
              >
                Run a pass now
              </UiButton>
              <p v-if="passLine" class="pass-line" role="status">{{ passLine }}</p>
            </div>
          </section>

          <section class="panel" aria-labelledby="window-title">
            <div class="panel-head">
              <h2 id="window-title">Window</h2>
              <p class="panel-note">When Auto may run on its own.</p>
            </div>
            <p class="window-line">{{ draft ? windowLine(draft) : "" }}</p>
            <div v-if="draft" class="window-editor">
              <div class="clocks">
                <UiTextField
                  :model-value="clockTime(draft.startMinute)"
                  label="Starts"
                  type="time"
                  size="sm"
                  @update:model-value="(value) => (draft = { ...draft!, startMinute: minutesOf(value) })"
                />
                <UiTextField
                  :model-value="clockTime(draft.endMinute)"
                  label="Ends"
                  type="time"
                  size="sm"
                  @update:model-value="(value) => (draft = { ...draft!, endMinute: minutesOf(value) })"
                />
              </div>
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
                class="window-save"
                variant="primary"
                size="sm"
                :disabled="!dirty"
                :busy="saveSchedule.isPending.value"
                @click="saveDraft"
              >
                Save window
              </UiButton>
            </div>
          </section>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.auto {
  display: grid;
  gap: var(--space-lg);
  align-content: start;
}

.layout {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(320px, 0.95fr);
  align-items: start;
  gap: var(--space-lg);
}

.side {
  display: grid;
  gap: var(--space-lg);
}

.panel {
  display: grid;
  gap: var(--space-md);
  padding: var(--space-xl);
  border: var(--border-hairline) solid var(--color-line);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.panel-head {
  display: grid;
  gap: var(--space-2xs);
}

.panel-head h2 {
  margin: 0;
  font-size: var(--font-size-title-2);
  line-height: var(--line-height-title-2);
}

.panel-note {
  max-width: 60ch;
  margin: 0;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  color: var(--color-fg-3);
}

.stage {
  display: grid;
  gap: var(--space-2xs);
}

.stage + .stage,
.stage-note + .stage {
  padding-block-start: var(--space-md);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.stage-detail,
.stage-note,
.window-line,
.pass-line {
  margin: 0;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  color: var(--color-fg-3);
}

.stage-note {
  padding-block-start: var(--space-sm);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

/* The master switch is the page's one big action; the accent stays on the track, not the card. */
.action[data-on="true"] {
  border-color: var(--color-accent-line);
}

.master {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-lg);
  width: 100%;
  margin: 0;
  padding: var(--space-md);
  border: 0;
  border-radius: var(--radius-sm);
  background-color: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    transform var(--duration-press) var(--ease-out);
}

.master:hover {
  background-color: var(--color-hover);
}

.master:active {
  transform: scale(0.99);
}

.master:disabled {
  cursor: default;
  opacity: var(--opacity-dimmed);
}

.master-copy {
  display: grid;
  min-width: 0;
  gap: var(--space-2xs);
}

.master-state {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  font-size: var(--font-size-title-2);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-title-2);
}

.master-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--radius-pill);
  background-color: var(--color-fg-3);
  transition: background-color var(--duration-fast) var(--ease-out);
}

.master[data-on="true"] .master-dot {
  background-color: var(--color-ok);
}

.master-line {
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  color: var(--color-fg-2);
}

.master-track {
  position: relative;
  flex-shrink: 0;
  width: 76px;
  height: 42px;
  border-radius: var(--radius-pill);
  background-color: var(--color-panel-3);
  box-shadow: var(--shadow-inset);
  transition: background-color var(--duration-fast) var(--ease-out);
}

.master[data-on="true"] .master-track {
  background-color: var(--color-accent-fill);
}

.master-knob {
  position: absolute;
  inset-block-start: 4px;
  inset-inline-start: 4px;
  width: 34px;
  height: 34px;
  border-radius: var(--radius-pill);
  background-color: var(--color-knob);
  box-shadow: var(--shadow-sm);
  transition: transform var(--duration-fast) var(--ease-out);
}

.master[data-on="true"] .master-knob {
  transform: translateX(34px);
}

.pause {
  margin: 0;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  color: var(--color-warn);
}

.pass {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-md);
  padding-block-start: var(--space-md);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.window-editor {
  display: grid;
  gap: var(--space-md);
}

.clocks {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--space-md);
}

.days {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(3.25rem, 1fr));
  gap: var(--space-sm);
}

.window-save {
  justify-self: start;
}

@media (width <= 900px) {
  .layout {
    grid-template-columns: 1fr;
  }
}
</style>
