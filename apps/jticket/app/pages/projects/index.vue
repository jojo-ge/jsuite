<script setup lang="ts">
// Every project is listed on the homepage (All projects, /), and each project
// type has a page of its own (Builds, Plans, Predeploy, Research —
// ~/utils/projectPages.ts). Old links to /projects land on the homepage. A
// project's own URL, /projects/KEY, is unchanged.
definePageMeta({ redirect: '/' })
</script>

<template>
  <div />
</template>
