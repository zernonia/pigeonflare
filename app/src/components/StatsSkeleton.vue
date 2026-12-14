<script setup lang="ts">
withDefaults(defineProps<{ count?: number }>(), { count: 5 });
</script>

<template>
  <div class="pf-stats" aria-busy="true">
    <article v-for="i in count" :key="i" data-slot="stat-card" data-visible>
      <span data-slot="skeleton" class="pf-bar" style="width: 45%"></span>
      <span data-slot="skeleton" class="pf-bar pf-bar-lg" style="width: 35%"></span>
      <span data-slot="skeleton" class="pf-bar" style="width: 60%; margin-bottom: 16px"></span>
    </article>
  </div>
</template>
