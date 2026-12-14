<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { CloudIcon, HouseIcon, KeyRoundIcon, LogOutIcon, SendIcon, SettingsIcon, UsersIcon } from "@lucide/vue";
import { Button } from "@ui-sdk/vue/button";
import Sidebar from "./uispace/sidebar.vue";
import NativeSelect from "./uispace/native-select.vue";
import { post } from "../lib/api";
import { session, loadSession } from "../lib/session";
import mascot from "../assets/mascot.png";

const route = useRoute();
const router = useRouter();

const ICONS = { home: HouseIcon, subs: UsersIcon, campaigns: SendIcon, keys: KeyRoundIcon, cloudflare: CloudIcon, settings: SettingsIcon } as const;
const PATHS: Record<string, string> = { home: "/", subs: "/subscribers", campaigns: "/campaigns", keys: "/keys", cloudflare: "/cloudflare", settings: "/settings" };
const groups = [
  { id: "newsletter", label: "Newsletter", items: [{ id: "home", label: "Overview" }, { id: "subs", label: "Subscribers" }, { id: "campaigns", label: "Campaigns" }] },
  { id: "setup", label: "Setup", items: [{ id: "keys", label: "API keys" }, { id: "cloudflare", label: "Cloudflare" }, { id: "settings", label: "Settings" }] },
];
const current = computed(() => (route.meta.nav as string) ?? "home");

async function switchTo(id: string) {
  await post("/switch", { publicationId: id });
  await loadSession();
  router.push("/");
}
async function signOut() {
  await post("/logout");
  location.href = "/admin/login";
}
</script>

<template>
  <div class="pf-app">
    <Sidebar :groups="groups" :value="current" @value-change="(e) => router.push(PATHS[e.value]!)">
      <template #brand><RouterLink to="/" class="pf-brand"><img :src="mascot" class="pf-mascot" alt="" /><b>Pigeonflare</b></RouterLink></template>
      <template #icon="{ id }"><component :is="ICONS[id as keyof typeof ICONS]" /></template>
      <template #footer>
        <div v-if="session.publications.length > 1" class="pf-pub">
          <NativeSelect

            :options="session.publications.map((p) => ({ value: p.id, label: p.name }))"
            :value="session.publication?.id"
            placeholder="Newsletter"
            @value-change="(e) => switchTo(e.value)"
          />
        </div>
        <div class="pf-side-foot">
          <span class="pf-small pf-muted" :title="session.email">{{ session.email }}</span>
          <Button data-variant="ghost" data-size="sm" @click="signOut"><LogOutIcon aria-hidden="true" />Sign out</Button>
        </div>
      </template>
    </Sidebar>
    <main class="pf-main"><div class="pf-stack-lg"><slot /></div></main>
  </div>
</template>
