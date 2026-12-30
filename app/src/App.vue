<script setup lang="ts">
import { watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { toast } from "@uispace/core/toaster";
import AppShell from "./components/AppShell.vue";
import ConfirmHost from "./components/ConfirmHost.vue";
import Toaster from "./components/uispace/toaster.vue";
import { auth } from "./lib/api";
import { session } from "./lib/session";

const route = useRoute();
const router = useRouter();

// A 401 from any call: the session ended, go sign in again.
watch(() => auth.signedOut, (out) => {
  if (!out) return;
  auth.signedOut = false;
  session.ready = false;
  if (!route.meta.public) router.push({ path: "/login", query: { next: route.fullPath } });
});

// Server redirects (the Cloudflare OAuth round trip) report back with ?ok= or ?err=.
watch(() => [route.query.ok, route.query.err], ([ok, err]) => {
  if (!ok && !err) return;
  if (ok) toast({ title: String(ok) });
  if (err) toast({ title: "That didn't work", description: String(err), duration: 8000 });
  const { ok: _o, err: _e, ...rest } = route.query;
  router.replace({ query: rest });
}, { immediate: true });
</script>

<template>
  <RouterView v-if="route.meta.public" />
  <!-- Keyed by newsletter too, so switching reloads the page even when the URL stays the same. -->
  <AppShell v-else-if="session.ready"><RouterView :key="`${session.publication?.id}:${route.fullPath}`" /></AppShell>
  <Toaster class="pf-toaster" />
  <ConfirmHost />
</template>
