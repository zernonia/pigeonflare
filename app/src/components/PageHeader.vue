<script setup lang="ts">
import { ArrowLeftIcon } from "@lucide/vue";
defineProps<{ title?: string; back?: { to: string; label: string } }>();
</script>

<template>
  <header class="pf-page-head">
    <RouterLink v-if="back" class="pf-back" :to="back.to"><ArrowLeftIcon aria-hidden="true" />{{ back.label }}</RouterLink>
    <div class="pf-page-row">
      <div class="pf-page-title">
        <h1><slot name="title">{{ title }}</slot></h1>
        <div v-if="$slots.default" class="pf-muted"><slot /></div>
      </div>
      <div v-if="$slots.actions" class="pf-actions"><slot name="actions" /></div>
    </div>
  </header>
</template>
