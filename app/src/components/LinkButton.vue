<script setup lang="ts">
// A UI SDK Button that is a link: a router link for `to`, a plain link for `href`.
import { Button } from "@ui-sdk/vue/button";
defineProps<{ to?: string; href?: string; download?: boolean }>();
</script>

<template>
  <Button>
    <template #render="{ props }">
      <RouterLink v-if="to" :to="to" custom v-slot="{ href: h, navigate }">
        <a v-bind="props" :href="h" @click="navigate"><slot /></a>
      </RouterLink>
      <a v-else v-bind="props" :href="href" :download="download || undefined"><slot /></a>
    </template>
  </Button>
</template>
