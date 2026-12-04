<script setup lang="ts">
import { useQuery } from "@tanstack/vue-query";
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";

import { commands, type PaletteHitDto } from "@/shared/ipc";
import UiIcon from "@/shared/ui/UiIcon.vue";
import UiKbd from "@/shared/ui/UiKbd.vue";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();

const router = useRouter();
const typed = ref("");
const field = ref<HTMLInputElement | null>(null);

/** The arrow keys move through the list; the open result is the one Enter takes. */
const active = ref(0);

const hits = useQuery({
  queryKey: computed(() => ["palette", typed.value] as const),
  queryFn: () => commands.paletteHits(typed.value, 12),
  // Nothing typed means the palette is showing its hint, not an empty library.
  enabled: computed(() => typed.value.trim().length > 0),
});

const rows = computed(() => hits.data.value ?? []);

/** A row's two lines: what it is, and which release or track it belongs to. */
const label = (hit: PaletteHitDto) =>
  hit.kind === "release"
    ? { line: `${hit.artist} — ${hit.title}`, detail: "" }
    : { line: hit.track, detail: `${hit.artist} — ${hit.title} · ${hit.position}` };

const pick = async (hit: PaletteHitDto | undefined) => {
  if (!hit) {
    return;
  }
  // A track opens the release that holds it: the palette is a way in, not a second release page.
  await router.push({ name: "release", params: { id: hit.release } });
  emit("close");
};

const move = (by: number) => {
  const count = rows.value.length;
  if (count === 0) {
    return;
  }
  active.value = (active.value + by + count) % count;
};

/** Arrow keys and Enter belong to the list, so they are handled where the list has focus. */
const onKeydown = (event: KeyboardEvent) => {
  if (event.key === "ArrowDown") {
    event.preventDefault();
    move(1);
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    move(-1);
    return;
  }
  if (event.key === "Enter") {
    event.preventDefault();
    void pick(rows.value[active.value]);
  }
};
const onDocumentKeydown = (event: KeyboardEvent) => {
  if (props.open && event.key === "Escape") {
    event.preventDefault();
    emit("close");
  }
};

onMounted(() => {
  document.addEventListener("keydown", onDocumentKeydown);
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onDocumentKeydown);
});

// Opening starts on an empty field with the first result selected, as a palette should.
watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      typed.value = "";
      active.value = 0;
      await nextTick();
      field.value?.focus();
    }
  },
);

// New results put the selection back at the top, so Enter always takes what is shown first.
watch(rows, () => {
  active.value = 0;
});
</script>

<template>
  <Teleport to="body">
    <div v-if="props.open" class="scrim" @click.self="emit('close')">
      <div
        class="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Search releases and tracks"
        @keydown="onKeydown"
      >
        <div class="field">
          <UiIcon name="search" size="sm" />
          <input
            ref="field"
            v-model="typed"
            type="text"
            placeholder="Releases and tracks"
            aria-label="Search releases and tracks"
            autocorrect="off"
            autocapitalize="off"
            spellcheck="false"
          />
          <UiKbd keys="esc" aria-hidden="true" />
        </div>
        <p v-if="typed.trim() === ''" class="hint">
          Type an artist, an album, or a track. Return opens the first result.
        </p>
        <ul v-else-if="rows.length > 0" class="hits" role="listbox" aria-label="Results">
          <li
            v-for="(hit, index) in rows"
            :key="`${hit.kind}-${String(hit.release)}-${hit.kind === 'track' ? hit.position : ''}`"
            role="option"
            :aria-selected="index === active"
            :data-active="index === active ? 'true' : undefined"
            @mouseenter="active = index"
            @click="pick(hit)"
          >
            <span class="glyph" aria-hidden="true">
              <UiIcon :name="hit.kind === 'release' ? 'album' : 'music'" size="sm" />
            </span>
            <span class="kind">{{ hit.kind === "release" ? "Release" : "Track" }}</span>
            <span class="lines">
              <span class="line">{{ label(hit).line }}</span>
              <span v-if="label(hit).detail" class="detail">{{ label(hit).detail }}</span>
            </span>
          </li>
        </ul>
        <p v-else-if="hits.isPending.value" class="hint">Searching…</p>
        <p v-else class="hint">Nothing matches yet.</p>
        <div class="footer" aria-hidden="true">
          <span><UiKbd keys="↑↓" /> Navigate</span>
          <span><UiKbd keys="↵" /> Open</span>
          <span><UiKbd keys="esc" /> Close</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.scrim {
  position: fixed;
  inset: 0;
  z-index: var(--z-overlay);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-block-start: var(--space-2xl);
  background: var(--color-scrim);
  backdrop-filter: var(--blur-vibrancy);
}

.palette {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  gap: var(--space-xs);
  width: min(38rem, 92vw);
  max-height: 70vh;
  padding: var(--space-sm);
  border: var(--border-hairline) solid var(--color-hairline-strong);
  border-radius: var(--radius-md);
  background: var(--color-vibrancy-bar);
  box-shadow: var(--shadow-overlay);
  backdrop-filter: var(--blur-vibrancy);
  overflow: hidden;
}

.field {
  display: flex;
  align-items: center;
  gap: var(--space-sm);
  min-height: var(--size-control-md);
  padding: var(--space-xs) var(--space-sm);
  border-block-end: var(--border-hairline) solid var(--color-line);
}

.field input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font-size: var(--font-size-body);
  outline: none;
}

.hint {
  margin: 0;
  padding: var(--space-xs) var(--space-sm);
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}

.hits {
  margin: 0;
  padding: 0;
  list-style: none;
  overflow-y: auto;
}

.hits li {
  display: grid;
  grid-template-columns: 1.25rem 4.25rem minmax(0, 1fr);
  align-items: center;
  gap: var(--space-sm);
  min-height: var(--size-row-compact);
  padding-inline: var(--space-sm);
  border-inline-start: 2px solid transparent;
  border-radius: var(--radius-sm);
  cursor: pointer;
}

.hits li[data-active] {
  border-inline-start-color: var(--color-accent);
  background: var(--color-hover);
}

.glyph {
  display: inline-flex;
  color: var(--color-fg-3);
}

.kind {
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}

.footer {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-md);
  padding: var(--space-xs) var(--space-sm) 0;
  border-block-start: var(--border-hairline) solid var(--color-line);
  color: var(--color-fg-3);
  font-size: var(--font-size-caption);
}

.footer span {
  display: inline-flex;
  align-items: center;
  gap: var(--space-xs);
}

.lines {
  display: grid;
  gap: var(--space-2xs);
  min-width: 0;
}

.line,
.detail {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.detail {
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}

/* Phone widths: the palette keeps its rows finger-sized and drops the keyboard footer, which a touch reader cannot
   use; Escape still closes it. */
@media (width < 56.25rem) {
  .scrim {
    padding-block-start: calc(var(--space-md) + env(safe-area-inset-top));
  }

  .palette {
    max-height: 80dvh;
  }

  .field {
    min-height: var(--size-tap);
  }

  .hits li {
    min-height: var(--size-tap);
  }

  .footer {
    display: none;
  }
}
</style>
