<script setup lang="ts">
import { CompassIcon } from "@lucide/vue";
import Card from "../components/uispace/card.vue";
import Empty from "../components/uispace/empty.vue";
import LinkButton from "../components/LinkButton.vue";
</script>

<template>
  <Card>
    <Empty>
      <template #icon><CompassIcon /></template>
      <template #title>Nothing here</template>
      That page doesn't exist.
      <template #actions><LinkButton to="/">Back to the overview</LinkButton></template>
    </Empty>
  </Card>
</template>
