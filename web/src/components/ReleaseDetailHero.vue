<script setup lang="ts">
import { computed } from "vue";

import type { ReleaseDetail } from "../../../src/releases/release-detail.ts";
import type { ReleaseStatus } from "../../../src/db/schema.ts";
import {
  partialLibraryBannerVisible,
  releaseConditionLine,
  releaseHasLibraryPath,
  releaseHeadingOf,
  releaseMetaLine,
} from "../release-hero-copy.ts";
import {
  showReleaseInFileManagerLabel,
  showReleaseInFileManagerTitle,
} from "../file-manager-copy.ts";
import AppIcon from "./AppIcon.vue";
import StatusPill from "./StatusPill.vue";

const props = withDefaults(
  defineProps<{
    detail: ReleaseDetail | null;
    status: ReleaseStatus;
    loadError?: string | null;
    card?: boolean;
    titleTag?: "h1" | "h2";
    showStatusMessage?: boolean;
    showClose?: boolean;
    libraryFileCount?: number;
    removingWant?: boolean;
  }>(),
  {
    loadError: null,
    card: true,
    titleTag: "h2",
    showStatusMessage: false,
    showClose: false,
    libraryFileCount: 0,
    removingWant: false,
  },
);

const emit = defineEmits<{
  close: [];
  "open-folder": [];
  "remove-wantlist": [];
}>();

const heading = computed(() => releaseHeadingOf(props.detail, props.loadError));
const meta = computed(() => releaseMetaLine(props.detail));
const conditionLine = computed(() => releaseConditionLine(props.detail));
const hasLibraryPath = computed(() => releaseHasLibraryPath(props.detail));
const openReleaseFolderLabel = computed(() => showReleaseInFileManagerLabel());
const openReleaseFolderTitle = computed(() => showReleaseInFileManagerTitle());

const showPartialLibraryBanner = computed(() =>
  partialLibraryBannerVisible(props.libraryFileCount, props.detail?.trackSpine ?? null),
);

</script>

<template>
  <div :class="{ 'release-hero-card': card }">
    <header class="panel-header">
      <div class="heading">
        <img
          v-if="detail?.release.coverUrl"
          class="cover"
          :src="detail.release.coverUrl"
          :alt="`Cover of ${detail.release.title}`"
          loading="lazy"
          @error="($event.target as HTMLImageElement).style.display = 'none'"
        />
        <div class="heading-copy">
          <div class="title-row">
            <component :is="titleTag" class="release-heading">{{ heading }}</component>
            <StatusPill v-if="detail" :status="status" />
            <slot name="title-extra" />
          </div>
          <p v-if="showStatusMessage && detail?.release.statusMessage" class="status-message small muted">
            {{ detail.release.statusMessage }}
          </p>
          <p v-if="meta" class="muted">{{ meta }}</p>
          <p v-if="conditionLine" class="muted small">{{ conditionLine }}</p>
          <p v-if="detail?.release.collectionNotes" class="notes">{{ detail.release.collectionNotes }}</p>
          <p v-if="detail !== null && detail.release.wantlistAddedAt !== null" class="wanted-note">
            <AppIcon name="bookmark" />
            On your Discogs wantlist since {{ detail.release.wantlistAddedAt.slice(0, 10) }}.
            <button type="button" class="linkish" :disabled="removingWant" @click="emit('remove-wantlist')">
              {{ removingWant ? "Removing…" : "Remove from wantlist" }}
            </button>
            <span class="muted">The next Discogs sync restores it until you remove it there.</span>
          </p>
          <p v-if="(detail?.release.genres.length ?? 0) + (detail?.release.styles.length ?? 0) > 0" class="tags">
            <span v-for="genre in detail?.release.genres" :key="`g-${genre}`" class="tag genre">{{ genre }}</span>
            <span v-for="style in detail?.release.styles" :key="`s-${style}`" class="tag">{{ style }}</span>
          </p>
        </div>
      </div>
      <div v-if="showClose || $slots.headerActions || hasLibraryPath" class="hero-aside">
        <slot name="header-actions" />
        <button
          v-if="hasLibraryPath"
          type="button"
          class="compact link"
          :title="openReleaseFolderTitle"
          @click="emit('open-folder')"
        >
          <AppIcon name="folder" />
          {{ openReleaseFolderLabel }}
        </button>
        <button v-if="showClose" type="button" class="close" @click="emit('close')">
          <AppIcon name="x" />
          Close
        </button>
      </div>
    </header>
    <p v-if="showPartialLibraryBanner" class="warning" role="note">
      {{ libraryFileCount }} {{ libraryFileCount === 1 ? "track is" : "tracks are" }} already in your library from an
      earlier download. Anything new is added alongside them.
    </p>
    <slot name="below" />
  </div>
</template>

<style scoped>
.release-hero-card {
  margin-bottom: 12px;
  padding: 14px 16px;
  border: 0.5px solid var(--hairline-strong);
  border-radius: var(--r-md);
  background: color-mix(in srgb, var(--panel) 94%, var(--bg));
  box-sizing: border-box;
}
.release-hero-card .panel-header {
  margin-bottom: 0;
}
.release-hero-card .warning {
  margin: 10px 0 0;
}
.panel-header {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  align-items: flex-start;
}
.heading {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  min-width: 0;
  flex: 1;
}
.heading-copy {
  min-width: 0;
}
.cover {
  flex: 0 0 72px;
  width: 72px;
  height: 72px;
  object-fit: cover;
  border-radius: 4px;
  border: 0.5px solid var(--hairline);
  background: var(--hover);
}
.title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}
.release-heading {
  margin: 0;
  font-size: inherit;
  font-weight: 700;
  line-height: 1.25;
  letter-spacing: -0.02em;
}
h1.release-heading {
  font-size: var(--type-title-2, 1.25rem);
}
h2.release-heading {
  font-size: 1.125rem;
}
.status-message {
  margin: 4px 0 0;
}
.notes {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--muted);
  font-style: italic;
}
.tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin: 6px 0 0;
}
.tag {
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--panel-3);
  color: var(--fg-on-raised);
  font-size: 11px;
  font-weight: 500;
}
.tag.genre {
  background: var(--panel-3);
  color: var(--fg-on-raised);
}
.hero-aside {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: flex-end;
  gap: 8px;
}
</style>