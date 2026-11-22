<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed } from "vue";
import { RouterLink } from "vue-router";

import { engineStatusQuery } from "@/app/queries";
import { engineView } from "@/app/engine-issue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiPill from "@/shared/ui/UiPill.vue";
import UiSkeleton from "@/shared/ui/UiSkeleton.vue";

/**
 * Every Soulseek failure lands here instead of a banner over whatever page the reader was on: the rail links to it
 * and counts what is wrong, so a failure is a place to go back to until it is fixed, not a strip to scroll past.
 */
const engine = useQuery(engineStatusQuery);

const view = computed(() => engineView(engine.data.value, engine.isError.value));
const issues = computed(() => (view.value.severity === "fail" ? view.value.issues : []));
</script>

<template>
  <section class="health" aria-labelledby="health-title" :aria-busy="engine.isPending.value">
    <UiPageHeader title="Soulseek" title-id="health-title">
      <template #status>
        <UiPill v-if="view.severity === 'fail'" tone="bad">{{ issues.length }} unresolved</UiPill>
        <UiPill v-else tone="info">Connecting</UiPill>
      </template>
    </UiPageHeader>

    <UiSkeleton v-if="engine.isPending.value" shape="row" :lines="2" />

    <UiEmptyState
      v-else-if="view.severity === 'pending'"
      icon="refresh"
      :title="view.line"
      body="Searching and transfers start once Soulseek is connected and signed in. Your library, Needs you and settings work meanwhile."
    />

    <template v-else>
      <ul class="issues" aria-label="Unresolved">
        <li v-for="issue in issues" :key="issue.key" class="issue">
          <div class="text">
            <h2 class="title">{{ issue.title }}</h2>
            <p class="detail">
              {{ issue.title === engine.data.value?.detail ? "" : engine.data.value?.detail }}
            </p>
          </div>
          <RouterLink v-if="issue.fix" :to="issue.fix.to" class="fix">{{ issue.fix.label }}</RouterLink>
        </li>
      </ul>
      <p class="works">
        Until this is fixed, searching and transfers wait. Your library, Needs you, the discography and
        settings keep working.
      </p>
    </template>
  </section>
</template>

<style scoped>
.health {
  display: grid;
  gap: var(--space-lg);
}

.issues {
  display: grid;
  gap: var(--space-md);
  margin: 0;
  padding: 0;
  list-style: none;
}

/* The failure and its one action on one line, as a row in Settings, not a card. */
.issue {
  display: flex;
  align-items: start;
  gap: var(--space-lg);
  padding-block: var(--space-md);
  border-block-start: var(--border-hairline) solid var(--color-line);
}

.text {
  display: grid;
  gap: var(--space-2xs);
  flex: 1;
  min-width: 0;
}

.title {
  margin: 0;
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-medium);
}

.detail,
.works {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

.fix {
  flex: none;
  color: var(--color-accent);
}
</style>
