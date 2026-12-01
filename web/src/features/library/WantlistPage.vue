<script setup lang="ts">
import LibraryList from "./LibraryList.vue";
</script>

<template>
  <!-- The same list, fixed to the wantlist scope, at its own address. Not a filter on the Collection: a collector
       works the wantlist as its own list, and its rail count is its own. -->
  <LibraryList fixed-scope="wantlist" />
</template>
