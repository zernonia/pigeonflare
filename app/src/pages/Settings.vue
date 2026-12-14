<script setup lang="ts">
import { ref } from "vue";
import { useRouter } from "vue-router";
import { PlusIcon } from "@lucide/vue";
import { Button } from "@ui-sdk/vue/button";
import Card from "../components/uispace/card.vue";
import CodeBlock from "../components/uispace/code-block.vue";
import Skeleton from "../components/uispace/skeleton.vue";
import PageHeader from "../components/PageHeader.vue";
import PublicationForm from "../components/PublicationForm.vue";
import ErrorState from "../components/ErrorState.vue";
import { api, post, put } from "../lib/api";
import { loadSession, session } from "../lib/session";
import { useAction, useLoad } from "../lib/use";

const router = useRouter();
const { data, loading, error, reload } = useLoad(() => api("/settings"));
const { busy, run } = useAction();
const creating = ref(false);

async function save(v: Record<string, unknown>) {
  if (await run(() => put("/settings", v), "Settings saved.")) { await loadSession(); reload(true); }
}
async function create(v: Record<string, unknown>) {
  const r = await run(() => post("/publications", v), (r: any) => `Created ${r.publication.name}.`);
  if (r) { await loadSession(); router.push("/"); }
}
</script>

<template>
  <ErrorState v-if="error" :message="error" @retry="reload()" />
  <template v-else-if="!loading && !data.publication">
    <PageHeader title="Create your newsletter">One publication is one newsletter. You can add more later.</PageHeader>
    <Card><PublicationForm :domains="data.sendingDomains" :busy="busy" submit-label="Create publication" @submit="create" /></Card>
  </template>
  <template v-else>
    <PageHeader title="Settings">Everything about <strong>{{ session.publication?.name }}</strong>: who it's from, the footer, and where the signup form may live.</PageHeader>
    <Card>
      <Skeleton :loading="loading" :lines="12">
        <PublicationForm v-if="data" :key="data.publication.id" :publication="data.publication" :domains="data.sendingDomains" :busy="busy" submit-label="Save settings" @submit="save" />
      </Skeleton>
    </Card>
    <Card>
      <template #title>Embeddable form</template>
      <template #description>Paste into any page on an allowed origin. Works without JavaScript too.</template>
      <Skeleton :loading="loading" :lines="6"><CodeBlock v-if="data" :code="data.snippet" filename="subscribe.html" /></Skeleton>
    </Card>
    <Card>
      <template #title>Another newsletter</template>
      <template #description>Each newsletter has its own subscribers, campaigns, archive and API keys.</template>
      <template #action><Button v-if="!creating" data-size="sm" @click="creating = true"><PlusIcon aria-hidden="true" />New newsletter</Button></template>
      <PublicationForm v-if="creating && data" :domains="data.sendingDomains" :busy="busy" submit-label="Create publication" @submit="create" />
    </Card>
  </template>
</template>
