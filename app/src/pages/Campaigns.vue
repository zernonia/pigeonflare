<script setup lang="ts">
import { PlusIcon, SendIcon } from "@lucide/vue";
import Card from "../components/uispace/card.vue";
import Empty from "../components/uispace/empty.vue";
import PageHeader from "../components/PageHeader.vue";
import LinkButton from "../components/LinkButton.vue";
import Badge from "../components/uispace/badge.vue";
import StatusBadge from "../components/StatusBadge.vue";
import TableSkeleton from "../components/TableSkeleton.vue";
import ErrorState from "../components/ErrorState.vue";
import { api } from "../lib/api";
import { fmtDate, useLoad } from "../lib/use";

const { data, loading, error, reload } = useLoad(() => api("/campaigns"));
const when = (r: any) => (r.status === "sent" ? fmtDate(r.sentAt) : r.scheduledAt ? fmtDate(r.scheduledAt) : fmtDate(r.createdAt));
</script>

<template>
  <PageHeader title="Campaigns">
    Drafts, scheduled sends and everything already sent.
    <template #actions><LinkButton data-variant="solid" to="/campaigns/new"><PlusIcon aria-hidden="true" />New campaign</LinkButton></template>
  </PageHeader>
  <ErrorState v-if="error" :message="error" @retry="reload()" />
  <Card v-else>
    <TableSkeleton v-if="loading" :columns="['Subject', 'Status', 'When', 'By']" :rows="6" />
    <Empty v-else-if="!data.data.length">
      <template #icon><SendIcon /></template>
      <template #title>No campaigns yet</template>
      Write the first issue in Markdown. You can send yourself a test before it goes to anyone.
      <template #actions><LinkButton data-variant="solid" to="/campaigns/new"><PlusIcon aria-hidden="true" />New campaign</LinkButton></template>
    </Empty>
    <div v-else class="pf-table">
      <table data-slot="table">
        <thead><tr><th scope="col">Subject</th><th scope="col">Status</th><th scope="col">When</th><th scope="col">By</th></tr></thead>
        <tbody>
          <tr v-for="r in data.data" :key="r.id">
            <td><RouterLink class="pf-cell-link" :to="`/campaigns/${r.id}`">{{ r.subject }}</RouterLink></td>
            <td><span class="pf-row" style="gap: 6px"><StatusBadge :status="r.status" /><Badge v-if="r.hidden" variant="outline">hidden</Badge></span></td>
            <td class="pf-small pf-muted pf-nowrap">{{ when(r) }}</td>
            <td class="pf-mono">{{ r.createdBy }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </Card>
</template>
