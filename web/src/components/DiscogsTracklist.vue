<script setup lang="ts">
// The picked release's tracklist. Discogs is a catalogue, not a store for files: this list is what a Soulseek folder
// is measured against, and picking individual tracks happens in the candidate panel, which already knows the files.
defineProps<{
  tracklist: { position: string; title: string }[];
}>();
</script>

<template>
  <div class="tracklist-wrap">
    <p class="muted small">
      {{ tracklist.length }} {{ tracklist.length === 1 ? "track" : "tracks" }}. This is what a folder is checked
      against: a copy missing a track shows up short in the candidate panel.
    </p>
    <ol v-if="tracklist.length > 0" class="tracklist">
      <li v-for="track in tracklist" :key="`${track.position}-${track.title}`">
        <span class="position">{{ track.position }}</span>
        <span class="title">{{ track.title }}</span>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.tracklist-wrap {
  margin-top: 10px;
  border-top: 1px dashed var(--border);
  padding-top: 8px;
}
.tracklist {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
  max-height: 240px;
  overflow-y: auto;
}
.tracklist li {
  display: grid;
  grid-template-columns: 40px minmax(0, 1fr);
  gap: 8px;
  padding: 2px 0;
  font-size: 13px;
}
.position {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.small {
  font-size: 12px;
  margin: 0;
}
</style>
