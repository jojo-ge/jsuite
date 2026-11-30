<script setup lang="ts">
// The Projects page is retired: each project type has a page of its own
// (Builds, Plans, Predeploy, Research — ~/utils/projectPages.ts) and what is
// running is on Running. Old links land there. A project's own URL,
// /projects/KEY, is unchanged.
definePageMeta({ redirect: '/running' })
</script>

<template>
  <div />
</template>
