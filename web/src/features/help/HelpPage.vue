<script setup lang="ts">
/**
 * Help: workflow strip, searchable FAQ, then About (version, diagnostics).
 */
import { useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";

import { appInfoQuery, updateCheckQuery } from "@/app/queries";
import type { UpdateActionDto, UpdateCheckDto } from "@/shared/ipc";
import { openInBrowser } from "@/shared/ipc/native";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiFaqItem from "@/shared/ui/UiFaqItem.vue";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { FAQ_CATEGORIES, FAQ_ENTRIES, WORKFLOW_STEPS, type FaqCategory } from "./help-content";

const info = useQuery(appInfoQuery);
const build = computed(() => info.data.value?.version);
const update = useQuery(updateCheckQuery);
const updateStatus = computed(() => update.data.value ?? null);

const openUpdate = async (check: UpdateCheckDto) => {
  const action = check.action;
  if (action === null) {
    if (check.notesUrl) {
      await openInBrowser(check.notesUrl);
    }
    return;
  }
  switch (action.kind) {
    case "open_url":
      await openInBrowser(action.url);
      break;
    case "show_pull":
      await navigator.clipboard.writeText(`${action.image}\n${action.compose_hint}`);
      break;
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
};

const primaryLabel = (action: UpdateActionDto | null, latest: string | null): string => {
  if (action === null) {
    return "Open release notes";
  }
  switch (action.kind) {
    case "open_url":
      return latest === null ? "Download update" : `Download ${latest}`;
    case "show_pull":
      return "Copy image and pull commands";
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
};

const selectedCategory = ref<FaqCategory>("all");
const searchText = ref("");

const categoryLabel = (key: FaqCategory): string =>
  FAQ_CATEGORIES.find((category) => category.key === key)?.label ?? key;

const filteredEntries = computed(() => {
  const query = searchText.value.trim().toLowerCase();
  return FAQ_ENTRIES.filter((entry) => {
    if (selectedCategory.value !== "all" && entry.topic !== selectedCategory.value) {
      return false;
    }
    if (query === "") {
      return true;
    }
    const haystack = [
      entry.question,
      ...entry.paragraphs,
      ...(entry.bullets ?? []),
      entry.keywords ?? "",
      categoryLabel(entry.topic),
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });
});
</script>

<template>
  <section class="help" aria-labelledby="help-title">
    <UiPageHeader
      eyebrow="Support"
      title="Help & FAQ"
      title-id="help-title"
      description="How darksoulseek works, and the answers to the questions it raises."
    />

    <section class="story" aria-labelledby="workflow-title">
      <h2 id="workflow-title">How darksoulseek works</h2>
      <ol class="steps">
        <li v-for="item in WORKFLOW_STEPS" :key="item.step" class="step">
          <div class="step-body">
            <div class="step-head">
              <span class="step-num" aria-hidden="true">{{ item.step }}</span>
              <UiIcon :name="item.icon" size="sm" class="step-icon" />
              <span class="step-title">{{ item.title }}</span>
            </div>
            <p class="step-summary">{{ item.summary }}</p>
            <RouterLink class="link step-cta" :to="item.to">{{ item.linkLabel }}</RouterLink>
          </div>
        </li>
      </ol>
    </section>

    <section class="faq" aria-labelledby="faq-title">
      <div class="faq-head">
        <h2 id="faq-title">Frequently asked questions</h2>
        <UiTextField
          v-model="searchText"
          class="search-input"
          label="Search help topics"
          hide-label
          type="search"
          size="sm"
          placeholder="Search help…"
        />
      </div>

      <div class="topics" role="group" aria-label="Filter FAQ by topic">
        <button
          v-for="category in FAQ_CATEGORIES"
          :key="category.key"
          type="button"
          class="topic-chip"
          :aria-pressed="selectedCategory === category.key"
          :data-active="selectedCategory === category.key ? 'true' : undefined"
          @click="selectedCategory = category.key"
        >
          {{ category.label }}
        </button>
      </div>

      <UiSettingsGroup v-if="filteredEntries.length > 0" class="faq-list">
        <UiFaqItem
          v-for="entry in filteredEntries"
          :key="entry.id"
          :question="entry.question"
          :tag="selectedCategory === 'all' ? categoryLabel(entry.topic) : undefined"
        >
          <p v-for="paragraph in entry.paragraphs" :key="paragraph">{{ paragraph }}</p>
          <ul v-if="entry.bullets">
            <li v-for="bullet in entry.bullets" :key="bullet">{{ bullet }}</li>
          </ul>
          <div v-if="entry.links && entry.links.length > 0" class="entry-links">
            <RouterLink v-for="item in entry.links" :key="item.label" class="link" :to="item.to">
              {{ item.label }}
            </RouterLink>
          </div>
        </UiFaqItem>
      </UiSettingsGroup>

      <UiEmptyState
        v-else
        icon="search"
        title="No matching questions"
        body="Try a different keyword or switch back to All topics."
      >
        <UiButton
          size="sm"
          @click="
            searchText = '';
            selectedCategory = 'all';
          "
        >
          Reset filters
        </UiButton>
      </UiEmptyState>
    </section>

    <aside class="meta" aria-label="About this app">
      <img class="logo" src="/logo.png" alt="darksoulseek logo" width="56" height="56" />
      <p class="name">darksoulseek</p>
      <p v-if="build" class="build">Version {{ build }}</p>
      <p v-if="updateStatus?.status === 'up_to_date'" class="update-status" data-status="up_to_date">
        Up to date
      </p>
      <template v-else-if="updateStatus?.status === 'available'">
        <p class="update-status" data-status="available">{{ updateStatus.latest }} is available</p>
        <p v-if="updateStatus.action?.kind === 'show_pull'" class="update-detail">
          {{ updateStatus.action.image }}
        </p>
        <p v-else class="update-detail">
          macOS or Windows may ask you to allow this build again. Your library and sign-in stay.
        </p>
        <UiButton size="sm" @click="updateStatus && openUpdate(updateStatus)">
          {{ primaryLabel(updateStatus.action, updateStatus.latest) }}
        </UiButton>
        <UiButton
          v-if="updateStatus.notesUrl"
          size="sm"
          variant="plain"
          @click="updateStatus.notesUrl && openInBrowser(updateStatus.notesUrl)"
        >
          Release notes
        </UiButton>
      </template>
      <p v-else-if="updateStatus?.status === 'unknown'" class="update-status" data-status="unknown">
        Could not check for updates
      </p>
      <UiButton
        size="sm"
        variant="plain"
        icon="activity"
        @click="$router.push({ name: 'settings', query: { section: 'diagnostics' } })"
      >
        Run diagnostics
      </UiButton>
    </aside>
  </section>
</template>

<style scoped>
.help {
  --help-logo: 56px;

  /* ponytail: 48px between major blocks; add --space-4xl if reused elsewhere */
  --help-section-gap: 48px;

  display: grid;
  gap: var(--help-section-gap);
  align-content: start;
}

.meta {
  display: grid;
  justify-items: center;
  gap: var(--space-sm);
  padding-block: var(--space-md);
  text-align: center;
}

.logo {
  display: block;
  width: var(--help-logo);
  height: var(--help-logo);
  border-radius: var(--radius-pill);
  object-fit: contain;
}

.name {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-title-2);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-title-2);
}

.build,
.update-status,
.update-detail {
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.update-status[data-status="available"] {
  color: var(--color-fg);
  font-weight: var(--font-weight-semibold);
}

.story {
  display: grid;
  gap: var(--space-lg);
  min-width: 0;
}

.story h2,
.faq-head h2 {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-title-3);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-title-3);
}

.steps {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: var(--space-lg);
  margin: 0;
  padding: 0;
  list-style: none;
}

.step-body {
  display: grid;
  gap: var(--space-sm);
  align-content: start;
  height: 100%;
  padding: var(--space-lg);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.step-head {
  display: flex;
  align-items: center;
  gap: var(--space-xs);
}

.step-num {
  display: inline-grid;
  place-items: center;
  width: 18px;
  height: 18px;
  border-radius: var(--radius-pill);
  background-color: var(--color-accent-soft);
  color: var(--color-on-accent-soft);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.step-icon {
  color: var(--color-accent);
}

.step-title {
  color: var(--color-fg);
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-callout);
}

.step-summary {
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-body);
}

.step-cta {
  padding-block-start: var(--space-xs);
}

.faq {
  display: grid;
  gap: var(--space-lg);
  min-width: 0;
}

.faq-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-md);
}

.search-input {
  flex: 1 1 12rem;
  min-width: 0;
  max-width: 24rem;
  margin-inline-start: auto;
}

.topics {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm);
}

.topic-chip {
  flex: none;
  min-height: var(--size-control-sm);
  padding: 0 var(--size-control-pad-x);
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-pill);
  background-color: var(--color-panel);
  color: var(--color-fg-2);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-caption);
  cursor: pointer;
  transition:
    background-color var(--duration-fast) var(--ease-out),
    border-color var(--duration-fast) var(--ease-out),
    color var(--duration-fast) var(--ease-out);
}

.topic-chip:hover {
  background-color: var(--color-hover);
  color: var(--color-fg);
}

.topic-chip[data-active] {
  border-color: var(--color-accent-line);
  background-color: var(--color-accent-soft);
  color: var(--color-on-accent-soft);
}

.faq-list {
  min-width: 0;
}

.entry-links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-sm) var(--space-lg);
  padding-block-start: var(--space-xs);
}

.link {
  color: var(--color-link);
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
  text-decoration: underline;
  text-decoration-color: var(--color-accent-line);
  text-underline-offset: 2px;
}

.link:hover {
  text-decoration-color: currentcolor;
}

@media (width < 56.25rem) {
  .steps {
    grid-template-columns: minmax(0, 1fr);
  }

  .faq-head {
    flex-direction: column;
    align-items: stretch;
  }

  .topic-chip {
    min-height: var(--size-tap);
    padding-inline: var(--space-md);
  }

  .search-input {
    margin-inline-start: 0;
    max-width: none;
  }
}
</style>
