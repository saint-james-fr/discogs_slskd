<script setup lang="ts">
import LibraryList from "./LibraryList.vue";
</script>

<template>
  <!-- Releases Discogs does not file under the collection or the wantlist, at their own address: `other` is a
       third list a collector works, not a filter the Collection offers. -->
  <LibraryList fixed-scope="other" />
</template>
