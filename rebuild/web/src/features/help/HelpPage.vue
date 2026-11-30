<script setup lang="ts">
/**
 * Help: a scannable, story-driven FAQ with a 4-step workflow overview, instant search/topic filtering,
 * and a compact About card carrying the app logo, build version, live Needs-you status, and Diagnostics link.
 */
import { useQuery } from "@tanstack/vue-query";
import { computed, ref } from "vue";
import { RouterLink } from "vue-router";

import { engineStatusQuery, needsYouQuery } from "@/app/queries";
import { commands } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiEmptyState from "@/shared/ui/UiEmptyState.vue";
import UiFaqItem from "@/shared/ui/UiFaqItem.vue";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiKbd from "@/shared/ui/UiKbd.vue";
import UiPageHeader from "@/shared/ui/UiPageHeader.vue";
import UiSettingsGroup from "@/shared/ui/UiSettingsGroup.vue";
import UiTextField from "@/shared/ui/UiTextField.vue";

import { FAQ_CATEGORIES, FAQ_ENTRIES, WORKFLOW_STEPS, type FaqCategory } from "./help-content";

const engine = useQuery(engineStatusQuery);
const needsYou = useQuery(needsYouQuery);

const badge = computed(() => needsYou.data.value?.badge ?? 0);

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

    <div class="layout">
      <div class="main">
        <!-- Main user story at a glance -->
        <section class="story" aria-labelledby="workflow-title">
          <div class="section-head">
            <h2 id="workflow-title">How darksoulseek works</h2>
            <p class="section-note">
              Your Discogs catalog drives everything: browse, hunt, download, and step in only when a decision
              is needed.
            </p>
          </div>
          <ol class="steps">
            <li v-for="item in WORKFLOW_STEPS" :key="item.step" class="step-card">
              <div class="step-top">
                <span class="step-num">{{ item.step }}</span>
                <span class="step-icon"><UiIcon :name="item.icon" size="sm" /></span>
                <h3>{{ item.title }}</h3>
              </div>
              <p class="step-summary">{{ item.summary }}</p>
              <RouterLink class="link" :to="item.to">{{ item.linkLabel }}</RouterLink>
            </li>
          </ol>
        </section>

        <!-- Searchable, categorized FAQ -->
        <section class="faq" aria-labelledby="faq-title">
          <div class="section-head">
            <h2 id="faq-title">Frequently asked questions</h2>
            <p class="section-note">
              Real behavior and edge cases across hunting, downloads, Needs you, Auto, and Settings.
            </p>
          </div>

          <div class="faq-controls">
            <UiTextField
              v-model="searchText"
              class="search-input"
              label="Search help topics"
              hide-label
              type="search"
              size="sm"
              placeholder="Search questions (e.g. quality floor, retries, wantlist, move library…)"
            />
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
          </div>

          <UiSettingsGroup v-if="filteredEntries.length > 0">
            <UiFaqItem
              v-for="(entry, index) in filteredEntries"
              :key="entry.id"
              :question="entry.question"
              :tag="selectedCategory === 'all' ? categoryLabel(entry.topic) : undefined"
              :open="isSearching || (selectedCategory === 'all' && index === 0)"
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
      </div>

      <aside class="aside" aria-label="About this app">
        <div class="about-card">
          <img class="logo" src="/logo.png" alt="darksoulseek logo" />
          <p class="name">darksoulseek</p>
          <p v-if="build" class="build">Version {{ build }}</p>
          <p v-if="badge > 0" class="waiting">
            {{ badge }} {{ badge === 1 ? "release needs" : "releases need" }} a decision.
            <RouterLink class="link" :to="{ name: 'needs-you' }">Open Needs you</RouterLink>
          </p>
          <div class="actions">
            <UiButton
              icon="activity"
              @click="$router.push({ name: 'settings', query: { section: 'diagnostics' } })"
            >
              Run diagnostics
            </UiButton>
          </div>
        </div>

        <div class="shortcuts-card" aria-label="Keyboard shortcuts">
          <h3>Command palette</h3>
          <dl class="shortcut-list">
            <div>
              <dt>Jump to a release or page</dt>
              <dd><UiKbd keys="Meta+K" /></dd>
            </div>
          </dl>
        </div>
      </aside>
    </div>
  </section>
</template>

<style scoped>
.help {
  display: grid;
  gap: var(--space-xl);
  align-content: start;
}

.layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 260px;
  gap: var(--space-2xl);
  align-items: start;
}

.main {
  display: grid;
  gap: var(--space-2xl);
  min-width: 0;
}

.story,
.faq {
  display: grid;
  gap: var(--space-md);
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
  max-width: 62ch;
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.steps {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-md);
  margin: 0;
  padding: 0;
  list-style: none;
}

.step-card {
  display: grid;
  align-content: start;
  gap: var(--space-sm);
  padding: var(--space-lg);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-sm);
}

.step-top {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
}

.step-num {
  display: inline-grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: var(--radius-pill);
  background-color: var(--color-accent-soft);
  color: var(--color-on-accent-soft);
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.step-icon {
  display: inline-flex;
  color: var(--color-accent);
}

.step-top h3 {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-body);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-body);
}

.step-summary {
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.faq-controls {
  display: grid;
  gap: var(--space-sm);
}

.search-input {
  max-width: 440px;
}

.topics {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-xs);
}

.topic-chip {
  min-height: var(--size-control-sm);
  padding: 0 var(--size-control-pad-x);
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-pill);
  background-color: var(--color-panel);
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-medium);
  line-height: var(--line-height-callout);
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

.aside {
  position: sticky;
  inset-block-start: var(--space-lg);
  display: grid;
  gap: var(--space-md);
  min-width: 0;
}

.about-card,
.shortcuts-card {
  display: grid;
  gap: var(--space-sm);
  padding: var(--space-xl);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
  box-shadow: var(--shadow-sm);
}

.about-card {
  justify-items: center;
  text-align: center;
}

.logo {
  display: block;
  width: 96px;
  height: 96px;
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
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
}

.waiting {
  display: grid;
  gap: var(--space-2xs);
  margin: 0;
  color: var(--color-fg-2);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.actions {
  display: grid;
  width: 100%;
  padding-block-start: var(--space-xs);
}

.shortcuts-card h3 {
  margin: 0;
  color: var(--color-fg);
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-callout);
}

.shortcut-list {
  display: grid;
  gap: var(--space-xs);
  margin: 0;
}

.shortcut-list > div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-sm);
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
}

.shortcut-list dt {
  color: var(--color-fg-2);
}

.shortcut-list dd {
  margin: 0;
}

@media (width <= 900px) {
  .layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .aside {
    position: static;
    order: -1;
  }
}

@media (width <= 640px) {
  .steps {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
