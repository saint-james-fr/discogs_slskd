<script setup lang="ts">
/**
 * Forgetting a release: the only destructive action on the page, kept in its own component so it can move when the
 * page is reworked. It deletes the app's rows, never the user's files.
 */
import { useMutation } from "@tanstack/vue-query";

import { commands, errorMessage } from "@/shared/ipc";
import UiButton from "@/shared/ui/UiButton.vue";

const { releaseId, line } = defineProps<{ releaseId: number; line: string }>();

const emit = defineEmits<{ removed: [] }>();

const remove = useMutation({ mutationFn: () => commands.removeRelease(releaseId) });

const confirmRemove = () => {
  const confirmed = window.confirm(
    `Remove “${line}” from the app?\n\n` +
      "Its tracklist, sources and timeline are deleted. Files already filed stay on disk.",
  );
  if (confirmed) {
    remove.mutate(undefined, {
      onSuccess: () => {
        emit("removed");
      },
    });
  }
};
</script>

<template>
  <section class="remove" aria-labelledby="remove-title">
    <h2 id="remove-title">Remove from the app</h2>
    <p class="note">
      Deletes this release, its tracklist, sources and timeline from the app's database. Files already filed
      stay on disk.
    </p>
    <div>
      <UiButton variant="danger" icon="x-circle" :busy="remove.isPending.value" @click="confirmRemove"
        >Remove from the app</UiButton
      >
    </div>
    <p v-if="remove.error.value" role="alert">{{ errorMessage(remove.error.value) }}</p>
  </section>
</template>

<style scoped>
/* Deleting is possible but not inviting: below everything it forgets, separated by a hairline, with a danger button. */
.remove {
  display: grid;
  gap: var(--space-sm);
  margin-block-start: var(--space-lg);
  padding-block-start: var(--space-md);
  border-block-start: var(--border-hairline) solid var(--color-hairline);
}

.remove h2 {
  margin: 0;
  font-size: var(--font-size-title-3);
  line-height: var(--line-height-title-3);
  font-weight: var(--font-weight-medium);
}

.note {
  max-width: 62ch;
  margin: 0;
  font-size: var(--font-size-callout);
  color: var(--color-fg-3);
}
</style>
