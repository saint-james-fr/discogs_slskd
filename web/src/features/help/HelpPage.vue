<script setup lang="ts">
/**
 * Help: compact workflow strip, searchable FAQ, and centered About (version, diagnostics).
 */
import { useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";

import { engineStatusQuery } from "@/app/queries";
import { commands } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiFaqItem from "@/shared/ui/UiFaqItem.vue";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { FAQ_CATEGORIES, FAQ_ENTRIES, WORKFLOW_STEPS, type FaqCategory } from "./help-content";

const engine = useQuery(engineStatusQuery);

const info = useQuery({
  queryKey: ["app-info"] as const,
  queryFn: () => commands.getAppInfo(),
});

const build = computed(() => info.data.value?.version);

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

const isSearching = computed(() => searchText.value.trim() !== "");
</script>

<template>
  <section class="help" aria-labelledby="help-title">
    <UiPageHeader title="Help & FAQ" title-id="help-title">
      <template v-if="engine.data.value" #status>
        {{ engine.data.value.detail }}
      </template>
    </UiPageHeader>

    <aside class="meta" aria-label="About this app">
      <img class="logo" src="/logo.png" alt="darksoulseek logo" width="56" height="56" />
      <p class="name">darksoulseek</p>
      <p v-if="build" class="build">Version {{ build }}</p>
      <UiButton
        size="sm"
        variant="plain"
        icon="activity"
        @click="$router.push({ name: 'settings', query: { section: 'diagnostics' } })"
      >
        Run diagnostics
      </UiButton>
    </aside>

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
          :open="isSearching"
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
  </section>
</template>

<style scoped>
.help {
  --help-logo: 56px;

  display: grid;
  gap: var(--space-xl);
  align-content: start;
}

.meta {
  display: grid;
  justify-items: center;
  gap: var(--space-xs);
  padding-block-end: var(--space-sm);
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

.build {
  margin: 0;
  color: var(--color-fg-3);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.story {
  display: grid;
  gap: var(--space-sm);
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
  gap: 0;
  margin: 0;
  padding: 0;
  list-style: none;
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.step-body {
  display: grid;
  gap: var(--space-2xs);
  align-content: start;
  height: 100%;
  padding: var(--space-md);
}

.step:not(:last-child) .step-body {
  border-inline-end: var(--border-hairline) solid var(--color-hairline);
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
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
}

.step-cta {
  padding-block-start: var(--space-2xs);
}

.faq {
  display: grid;
  gap: var(--space-sm);
  min-width: 0;
}

.faq-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-sm) var(--space-md);
}

.search-input {
  flex: 1 1 12rem;
  min-width: 0;
  max-width: 24rem;
  margin-inline-start: auto;
}

.topics {
  display: flex;
  flex-wrap: nowrap;
  gap: var(--space-xs);
  overflow-x: auto;
  padding-block-end: var(--space-2xs);
  scrollbar-width: thin;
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

@media (width <= 900px) {
  .steps {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .step:nth-child(2) .step-body {
    border-inline-end: none;
  }

  .step:not(:nth-child(2n)) .step-body {
    border-inline-end: var(--border-hairline) solid var(--color-hairline);
  }

  .step:nth-child(-n + 2) .step-body {
    border-block-end: var(--border-hairline) solid var(--color-hairline);
  }
}

@media (width <= 560px) {
  .steps {
    grid-template-columns: minmax(0, 1fr);
  }

  .step .step-body {
    border-inline-end: none;
    border-block-end: var(--border-hairline) solid var(--color-hairline);
  }

  .step:last-child .step-body {
    border-block-end: none;
  }

  .faq-head {
    flex-direction: column;
    align-items: stretch;
  }

  .search-input {
    margin-inline-start: 0;
    max-width: none;
  }
}
</style>
