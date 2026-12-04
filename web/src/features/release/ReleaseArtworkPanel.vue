<script setup lang="ts">
import { useMutation, useQueryClient } from "@tanstack/vue-query";
import { computed, ref, watch } from "vue";

import {
  commands,
  errorMessage,
  type ArtworkVariantDto,
  type CoverArtOutcomeDto,
  type ScanReleaseArtworkDto,
} from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";
import UiCover from "@/shared/ui/UiCover.vue";
import UiIcon from "@/shared/ui/UiIcon.vue";
import { releaseArtworkKey } from "./use-release-artwork";

const { releaseId, scan, loading, refetching, error, discogsCoverUrl } = defineProps<{
  releaseId: number;
  scan: ScanReleaseArtworkDto | undefined;
  loading: boolean;
  refetching?: boolean;
  error?: string | undefined;
  discogsCoverUrl?: string | undefined;
}>();

const client = useQueryClient();
const selected = ref<string | null>(null);
const hovered = ref<string | null>(null);
const outcomeNote = ref<string | null>(null);
const actionError = ref<string | undefined>(undefined);

const catalogUrl = computed(() => scan?.catalogCoverUrl ?? discogsCoverUrl ?? undefined);
const hasDiscogs = computed(() => Boolean(catalogUrl.value));
const hasOnDisk = computed(() => (scan?.variants.length ?? 0) > 0);
const variantCount = computed(() => scan?.variants.length ?? 0);
const soleVariant = computed(() => (scan?.variants.length === 1 ? scan.variants[0] : undefined));

const partialScan = computed(
  () => scan !== undefined && scan.totalTracks > 0 && scan.scannedTracks < scan.totalTracks,
);

const statusLine = computed(() => {
  if (loading) {
    return "Reading cover art from filed tracks…";
  }
  if (refetching) {
    return "Refreshing…";
  }
  if (!scan || scan.totalTracks === 0) {
    return undefined;
  }
  if (partialScan.value) {
    return `${String(scan.scannedTracks)} of ${String(scan.totalTracks)} tracks read`;
  }
  return undefined;
});

const nothingToPick = computed(() => Boolean(scan) && !hasDiscogs.value && !hasOnDisk.value);
const isSettled = computed(() => Boolean(scan?.settled) && !loading && !error);

watch(
  soleVariant,
  (variant) => {
    if (variant && selected.value === null) {
      selected.value = variant.fingerprint;
    }
  },
  { immediate: true },
);

const sourceLabel = (variant: ArtworkVariantDto) => {
  const fromCover = variant.sources.includes("cover_jpg");
  const fromEmbed = variant.sources.includes("embedded");
  if (fromCover && fromEmbed) {
    return "Tags and cover.jpg";
  }
  if (fromCover) {
    return "cover.jpg";
  }
  return "In file tags";
};

const dataUrl = (variant: ArtworkVariantDto, preview: boolean) => {
  const encoded = preview ? variant.previewBase64 : variant.thumbBase64;
  return `data:${variant.mime};base64,${encoded}`;
};

const variantById = (fingerprint: string | null) =>
  fingerprint && scan ? scan.variants.find((variant) => variant.fingerprint === fingerprint) : undefined;

const hoveredVariant = computed(() => variantById(hovered.value));

/** Peek: hover wins; one on-disk image needs no empty frame. */
const peekVariant = computed(() => hoveredVariant.value ?? soleVariant.value);

const formatOutcome = (label: string, outcome: CoverArtOutcomeDto) => {
  const parts: string[] = [];
  if (outcome.embedded > 0) {
    const noun = outcome.embedded === 1 ? "file" : "files";
    parts.push(`tags in ${String(outcome.embedded)} ${noun}`);
  }
  if (outcome.written > 0) {
    parts.push("cover.jpg");
  }
  return parts.length > 0 ? `${label} · ${parts.join(" · ")}` : label;
};

const onApplied = async (label: string, outcome: CoverArtOutcomeDto) => {
  outcomeNote.value = formatOutcome(label, outcome);
  actionError.value = undefined;
  await client.invalidateQueries({ queryKey: releaseArtworkKey(releaseId) });
};

const applyDiscogs = useMutation({
  mutationFn: () => commands.applyDiscogsCoverArt(releaseId),
  onSuccess: (outcome) => {
    void onApplied("Discogs cover applied", outcome);
  },
  onError: (failure) => {
    actionError.value = errorMessage(failure);
    outcomeNote.value = null;
  },
});

const applyOnDisk = useMutation({
  mutationFn: (fingerprint: string) => commands.applyOnDiskArtworkVariant(releaseId, fingerprint),
  onSuccess: (outcome) => {
    void onApplied("On-disk cover applied", outcome);
  },
  onError: (failure) => {
    actionError.value = errorMessage(failure);
    outcomeNote.value = null;
  },
});

const pickVariant = (fingerprint: string) => {
  selected.value = selected.value === fingerprint ? null : fingerprint;
  outcomeNote.value = null;
  actionError.value = undefined;
};

const busy = computed(() => applyDiscogs.isPending.value || applyOnDisk.isPending.value);

const useDiscogs = () => {
  outcomeNote.value = null;
  actionError.value = undefined;
  applyDiscogs.mutate();
};

const useSelected = () => {
  if (!selected.value) {
    return;
  }
  outcomeNote.value = null;
  actionError.value = undefined;
  applyOnDisk.mutate(selected.value);
};

const clearHover = () => {
  hovered.value = null;
};
</script>

<template>
  <article
    class="artwork"
    aria-labelledby="artwork-title"
    :aria-busy="loading || refetching ? 'true' : undefined"
  >
    <header class="head">
      <div class="head-copy">
        <h2 id="artwork-title">Cover art</h2>
        <p v-if="!isSettled" class="lede">
          Pick what every filed track should use — Discogs or something already on disk.
        </p>
      </div>
      <p v-if="statusLine" class="status" role="status">{{ statusLine }}</p>
    </header>

    <div v-if="loading" class="lanes lanes-skeleton" aria-hidden="true">
      <div class="divider" />
      <div class="skel-bar col-left" />
      <div class="skel-bar col-right" />
      <div class="skel-frame col-left" />
      <div class="skel-frame col-right" />
      <div class="skel-strip col-left" />
      <div class="skel-strip col-right" />
      <div class="skel-action col-left" />
      <div class="skel-action col-right" />
    </div>

    <p v-else-if="error" class="error" role="alert">Could not read cover art from your files. {{ error }}</p>

    <p v-else-if="isSettled" class="settled" role="status">
      <UiIcon class="settled-icon" name="check" size="sm" />
      Filed tracks match the Discogs cover — nothing to change.
    </p>

    <p v-else-if="nothingToPick" class="empty" role="status">
      Nothing to compare yet — no Discogs image and no art in filed tracks. Enrich from Discogs or tag files,
      then open this release again.
    </p>

    <div v-else class="lanes" :class="{ 'lanes-refetching': refetching }">
      <div class="divider" role="presentation" aria-hidden="true" />

      <h3 id="discogs-lane" class="lane-title col-left">Discogs</h3>
      <h3 id="files-lane" class="lane-title col-right" @mouseleave="clearHover">
        On your files
        <span v-if="variantCount > 1" class="variant-count">{{ String(variantCount) }} unique</span>
      </h3>

      <div class="compare compare-discogs col-left" :data-empty="hasDiscogs ? undefined : 'true'">
        <UiCover v-if="hasDiscogs" :url="catalogUrl" size="xl" alt="" />
        <p v-else class="compare-placeholder" role="status">No Discogs image for this release.</p>
      </div>
      <img
        v-if="peekVariant"
        class="compare peek col-right"
        :src="dataUrl(peekVariant, true)"
        alt=""
        width="224"
        height="224"
        decoding="async"
        role="img"
        :aria-label="sourceLabel(peekVariant)"
      />
      <p v-else class="compare peek compare-placeholder col-right" role="status">
        {{
          hasOnDisk
            ? variantCount > 1
              ? "Tap or hover a thumb to preview."
              : "Preview unavailable."
            : "No art in filed tracks yet."
        }}
      </p>

      <p v-if="!hasDiscogs && hasOnDisk" class="lane-detail lane-detail-discogs col-left" role="note">
        Link Discogs on this release to compare with catalog art.
      </p>
      <p v-else class="lane-detail lane-detail-discogs col-left lane-detail-spacer" aria-hidden="true">
        &nbsp;
      </p>
      <div
        v-if="hasOnDisk"
        class="lane-detail lane-detail-files col-right"
        role="list"
        aria-label="On-disk covers"
      >
        <figure
          v-for="variant in scan?.variants ?? []"
          :key="variant.fingerprint"
          class="tile"
          role="listitem"
        >
          <button
            type="button"
            class="thumb"
            :class="{ selected: selected === variant.fingerprint }"
            :aria-pressed="selected === variant.fingerprint"
            :aria-label="`${sourceLabel(variant)} — select for apply`"
            @mouseenter="hovered = variant.fingerprint"
            @focus="hovered = variant.fingerprint"
            @click="
              hovered = variant.fingerprint;
              pickVariant(variant.fingerprint);
            "
          >
            <img
              :src="dataUrl(variant, false)"
              alt=""
              width="72"
              height="72"
              loading="lazy"
              decoding="async"
            />
          </button>
          <figcaption>
            {{ sourceLabel(variant) }}
            <span class="tile-size">{{ variant.width }}×{{ variant.height }}</span>
          </figcaption>
        </figure>
      </div>
      <p v-else class="lane-detail lane-detail-files col-right lane-detail-spacer" aria-hidden="true">
        &nbsp;
      </p>

      <div class="lane-action col-left">
        <UiButton
          v-if="hasDiscogs"
          variant="primary"
          size="sm"
          class="action"
          :busy="applyDiscogs.isPending.value"
          :disabled="busy"
          @click="useDiscogs"
        >
          Use Discogs cover
        </UiButton>
      </div>
      <div class="lane-action col-right">
        <UiButton
          v-if="hasOnDisk"
          size="sm"
          class="action"
          :disabled="!selected || busy"
          :busy="applyOnDisk.isPending.value"
          @click="useSelected"
        >
          Use selected cover
        </UiButton>
      </div>
    </div>

    <p v-if="actionError" class="error" role="alert">{{ actionError }}</p>
    <p v-if="outcomeNote" class="outcome" role="status">{{ outcomeNote }}</p>
  </article>
</template>

<style scoped>
.artwork {
  container-type: inline-size;
  display: grid;
  gap: var(--space-md);
  padding: var(--space-lg);
  border: var(--border-hairline) solid var(--color-hairline);
  border-radius: var(--radius-md);
  background-color: var(--color-panel);
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-sm) var(--space-lg);
}

.head-copy {
  display: grid;
  gap: var(--space-2xs);
  max-width: 36rem;
}

h2 {
  margin: 0;
  font-size: var(--font-size-title-3);
  line-height: var(--line-height-title-3);
}

.lede {
  margin: 0;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  color: var(--color-fg-2);
}

.status {
  margin: 0;
  font-size: var(--font-size-caption);
  color: var(--color-fg-3);
}

.settled {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  margin: 0;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  color: var(--color-fg-2);
}

.settled-icon {
  flex-shrink: 0;
  color: var(--color-ok);
}

/* One grid: row 1 titles, row 2 compare frames, row 3 details, row 4 actions — columns stay aligned. */
.lanes {
  display: grid;
  grid-template-columns: minmax(0, 1fr) var(--border-hairline) minmax(0, 1fr);
  grid-template-rows:
    auto
    var(--size-cover-xl)
    minmax(calc(var(--size-cover-lg) + var(--space-xl)), auto)
    auto;
  gap: var(--space-sm) var(--space-lg);
  align-items: center;
}

.divider {
  grid-column: 2;
  grid-row: 1 / -1;
  inline-size: var(--border-hairline);
  background-color: var(--color-hairline);
  place-self: stretch center;
}

.col-left {
  grid-column: 1;
}

.col-right {
  grid-column: 3;
}

.lane-title.col-left {
  grid-row: 1;
}

.lane-title.col-right {
  grid-row: 1;
}

.compare-discogs {
  grid-row: 2;
  display: flex;
  align-items: center;
  justify-content: center;
}

.peek.col-right {
  grid-row: 2;
}

.lane-detail-discogs {
  grid-row: 3;
}

.lane-detail-files.col-right,
.lane-detail-empty.col-right {
  grid-row: 3;
}

.lane-action.col-left {
  grid-row: 4;
}

.lane-action.col-right {
  grid-row: 4;
}

/* The two lanes sit inside the page, after the rail: ask the panel how much room it has, not the window. Below that
   width the lanes stop being columns and become two sections — Discogs, then the files — in DOM order of the story
   (title, preview, detail, actions), not the desktop grid rows. */
@container (width < 44rem) {
  .lanes {
    grid-template-columns: 1fr;
    grid-template-rows: repeat(8, auto);
    gap: var(--space-sm) 0;
  }

  .divider {
    display: none;
  }

  .col-left,
  .col-right {
    grid-column: 1;
  }

  .lane-title.col-left {
    grid-row: 1;
  }

  .compare-discogs {
    grid-row: 2;
  }

  .lane-detail-discogs {
    grid-row: 3;
  }

  /* No catalog image: the note says it, the empty 182px frame would only push the files lane down. */
  .compare-discogs[data-empty] {
    display: none;
  }

  .lanes .lane-detail {
    min-block-size: 0;
  }

  .lane-title.col-right {
    grid-row: 4;
    margin-block-start: var(--space-md);
    padding-block-start: var(--space-md);
    border-block-start: var(--border-hairline) solid var(--color-hairline);
  }

  .peek.col-right {
    grid-row: 5;
  }

  .lane-detail-files.col-right {
    grid-row: 6;
  }

  .lane-action.col-left {
    grid-row: 7;
  }

  .lane-action.col-right {
    grid-row: 8;
  }

  /* One full-width verb per section, so the compare ends in a clear action. */
  .lane-action {
    display: grid;
  }

  .lane-action .action {
    inline-size: 100%;
  }
}

.lane-title {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--space-xs);
  margin: 0;
  font-size: var(--font-size-callout);
  font-weight: var(--font-weight-semibold);
  line-height: var(--line-height-callout);
}

.variant-count {
  font-size: var(--font-size-caption);
  font-weight: var(--font-weight-regular);
  color: var(--color-fg-3);
}

.compare {
  justify-self: center;
  inline-size: var(--size-cover-xl);
  block-size: var(--size-cover-xl);
  margin: 0;
  border-radius: var(--radius-sm);
}

.peek {
  display: block;
  object-fit: cover;
  background-color: var(--color-panel-2);
  border: var(--border-hairline) solid var(--color-hairline);
}

.compare-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  margin: 0;
  padding-inline: var(--space-sm);
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
  color: var(--color-fg-3);
  text-align: center;
  background-color: var(--color-panel-2);
  border: var(--border-hairline) solid var(--color-hairline);
}

.lane-detail {
  margin: 0;
  min-block-size: calc(var(--size-cover-lg) + var(--space-md));
  font-size: var(--font-size-caption);
  line-height: var(--line-height-caption);
  color: var(--color-fg-3);
}

.lane-detail-files {
  display: flex;
  flex-wrap: nowrap;
  gap: var(--space-sm);
  justify-content: flex-start;
  inline-size: 100%;
  max-inline-size: 100%;
  justify-self: stretch;
  overflow: auto hidden;
  padding-block: var(--space-2xs);
  padding-inline: var(--space-2xs);
  scroll-snap-type: x mandatory;
  scroll-padding-inline: var(--space-2xs);
  -webkit-overflow-scrolling: touch;
}

.lane-detail-empty {
  visibility: hidden;
}

.tile {
  display: grid;
  flex: none;
  gap: var(--space-2xs);
  margin: 0;
  justify-items: center;
  width: var(--size-cover-lg);
  scroll-snap-align: start;
}

.tile figcaption {
  margin: 0;
  font-size: var(--font-size-caption);
  color: var(--color-fg-3);
  text-align: center;
}

.tile-size {
  display: block;
  color: var(--color-fg-3);
  font-variant-numeric: tabular-nums;
}

.thumb {
  padding: 0;
  border: var(--border-hairline) solid var(--color-line);
  border-radius: var(--radius-sm);
  background: var(--color-panel-2);
  cursor: pointer;
}

.thumb:hover {
  border-color: var(--color-hairline-strong);
  box-shadow: var(--shadow-sm);
}

.thumb:focus-visible {
  outline: var(--focus-ring-width) solid var(--color-focus);
  outline-offset: var(--focus-ring-offset);
}

.thumb.selected {
  border-color: var(--color-accent);
  box-shadow: var(--shadow-focus);
}

.thumb img {
  display: block;
  inline-size: var(--size-cover-lg);
  block-size: var(--size-cover-lg);
  object-fit: cover;
  border-radius: calc(var(--radius-sm) - 1px);
}

.lane-action {
  justify-self: stretch;
  display: flex;
  justify-content: center;
}

.action {
  inline-size: 100%;
  max-inline-size: var(--size-cover-xl);
}

.lanes-skeleton {
  pointer-events: none;
}

.skel-bar,
.skel-frame,
.skel-strip,
.skel-action {
  border-radius: var(--radius-sm);
  background-color: var(--color-panel-3);
  animation-name: skeleton-pulse;
  animation-duration: var(--duration-pulse);
  animation-timing-function: var(--ease-in-out);
  animation-iteration-count: infinite;
  animation-direction: alternate;
}

.skel-bar {
  block-size: var(--line-height-callout);
  inline-size: 40%;
  justify-self: center;
}

.skel-bar.col-left {
  grid-row: 1;
}

.skel-bar.col-right {
  grid-row: 1;
}

.skel-frame {
  block-size: var(--size-cover-xl);
  inline-size: var(--size-cover-xl);
  justify-self: center;
}

.skel-frame.col-left {
  grid-row: 2;
}

.skel-frame.col-right {
  grid-row: 2;
}

.skel-strip {
  block-size: calc(var(--size-cover-lg) + var(--space-md));
  inline-size: min(100%, var(--size-cover-xl));
  justify-self: center;
}

.skel-strip.col-left {
  grid-row: 3;
}

.skel-strip.col-right {
  grid-row: 3;
}

.skel-action {
  block-size: var(--size-control-sm);
  inline-size: min(100%, var(--size-cover-xl));
  justify-self: center;
}

.skel-action.col-left {
  grid-row: 4;
}

.skel-action.col-right {
  grid-row: 4;
}

.lanes-refetching {
  opacity: var(--opacity-dimmed);
  pointer-events: none;
}

.empty {
  margin: 0;
  font-size: var(--font-size-callout);
  line-height: var(--line-height-callout);
  color: var(--color-fg-2);
}

.error {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-bad);
}

.outcome {
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-2);
}

@keyframes skeleton-pulse {
  to {
    opacity: var(--opacity-dimmed);
  }
}
</style>
