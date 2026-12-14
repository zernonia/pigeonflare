<script setup lang="ts">
import { useRoute, useRouter } from "vue-router";
import { Button } from "@ui-sdk/vue/button";
import Card from "../components/uispace/card.vue";
import CodeBlock from "../components/uispace/code-block.vue";
import Skeleton from "../components/uispace/skeleton.vue";
import PageHeader from "../components/PageHeader.vue";
import StatusBadge from "../components/StatusBadge.vue";
import TableSkeleton from "../components/TableSkeleton.vue";
import ErrorState from "../components/ErrorState.vue";
import { api, post } from "../lib/api";
import { confirm } from "../lib/confirm";
import { fmtDate, useAction, useLoad } from "../lib/use";

const route = useRoute();
const router = useRouter();
const id = String(route.params.id);
const { data, loading, error, reload } = useLoad(() => api(`/subscribers/${id}`));
const { busy, run } = useAction();

async function unsub() {
  if (await run(() => post(`/subscribers/${id}/unsubscribe`), "Unsubscribed.")) reload(true);
}
async function erase() {
  if (!(await confirm({ title: "Erase this person?", description: "Their record and history are deleted. Only a hashed suppression is kept, so they can't be re-added by accident.", action: "Erase", destructive: true }))) return;
  if (await run(() => post(`/subscribers/${id}/erase`), "Erased.")) router.push("/subscribers");
}
</script>

<template>
  <PageHeader :back="{ to: '/subscribers', label: 'Subscribers' }">
    <template #title><span v-if="data">{{ data.subscriber.email }}</span><span v-else data-slot="skeleton" class="pf-bar pf-bar-lg" style="width: 280px; display: inline-block"></span></template>
    <div v-if="data" class="pf-row" style="gap: 8px">
      <StatusBadge :status="data.subscriber.status" />
      <span class="pf-small">Source {{ data.subscriber.source ?? "—" }} · joined {{ fmtDate(data.subscriber.createdAt) }} · confirmed {{ fmtDate(data.subscriber.confirmedAt) }}</span>
    </div>
    <template #actions>
      <Button v-if="data && data.subscriber.status !== 'unsubscribed'" :disabled="busy" @click="unsub">Unsubscribe</Button>
      <Button data-variant="destructive-soft" :disabled="busy || !data" @click="erase">Erase (GDPR)</Button>
    </template>
  </PageHeader>
  <ErrorState v-if="error" :message="error" @retry="reload()" />
  <div v-else class="pf-two">
    <Card>
      <template #title>Fields and tags</template>
      <Skeleton :loading="loading" :lines="4">
        <div v-if="data" class="pf-stack">
          <CodeBlock :code="JSON.stringify(data.subscriber.fields, null, 2)" filename="fields.json" />
          <p class="pf-small"><span class="pf-muted">Tags:</span> {{ data.subscriber.tags.join(", ") || "—" }}</p>
        </div>
      </Skeleton>
    </Card>
    <Card>
      <template #title>History</template>
      <TableSkeleton v-if="loading" :columns="['When', 'Event']" :rows="5" />
      <div v-else class="pf-table">
        <table data-slot="table">
          <thead><tr><th scope="col">When</th><th scope="col">Event</th></tr></thead>
          <tbody>
            <tr v-for="e in data.events" :key="e.id"><td class="pf-small pf-muted pf-nowrap">{{ fmtDate(e.at) }}</td><td>{{ e.type }}</td></tr>
            <tr v-if="!data.events.length"><td colspan="2" class="pf-muted">No events yet.</td></tr>
          </tbody>
        </table>
      </div>
    </Card>
  </div>
</template>
