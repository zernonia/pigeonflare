<script setup lang="ts">
import Badge from "./uispace/badge.vue";
const TONE: Record<string, "success" | "warning" | "destructive" | "outline" | "default"> = {
  active: "success", sent: "success", connected: "success", ready: "success",
  pending: "warning", queued: "warning", scheduled: "warning", sending: "warning", "not enabled": "warning",
  bounced: "destructive", complained: "destructive", failed: "destructive", paused: "destructive", cancelled: "destructive", revoked: "destructive",
  draft: "outline", unsubscribed: "default",
};
defineProps<{ status: string }>();
</script>

<template>
  <Badge :variant="TONE[status] ?? 'default'">{{ status }}</Badge>
</template>
