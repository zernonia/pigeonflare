<script setup lang="ts">
import { CircleAlertIcon } from "@lucide/vue";
import { Button } from "@ui-sdk/vue/button";
import Alert from "./uispace/alert.vue";
defineProps<{ message: string }>();
defineEmits<{ retry: [] }>();
</script>

<template>
  <Alert variant="destructive">
    <template #icon><CircleAlertIcon /></template>
    <template #title>Couldn't load this page</template>
    <div class="pf-stack-sm">{{ message }} <div><Button data-size="sm" @click="$emit('retry')">Try again</Button></div></div>
  </Alert>
</template>
