<script setup lang="ts">
import { computed } from "vue";
import { PlusIcon, SendIcon } from "@lucide/vue";
import { Button } from "@ui-sdk/vue/button";
import Card from "../components/uispace/card.vue";
import StatCard from "../components/uispace/stat-card.vue";
import ColumnChart from "../components/uispace/column-chart.vue";
import Empty from "../components/uispace/empty.vue";
import Skeleton from "../components/uispace/skeleton.vue";
import RelativeTime from "../components/uispace/relative-time.vue";
import PageHeader from "../components/PageHeader.vue";
import LinkButton from "../components/LinkButton.vue";
import StatusBadge from "../components/StatusBadge.vue";
import StatsSkeleton from "../components/StatsSkeleton.vue";
import TableSkeleton from "../components/TableSkeleton.vue";
import ErrorState from "../components/ErrorState.vue";
import { api } from "../lib/api";
import { session } from "../lib/session";
import { useLoad } from "../lib/use";

const { data, loading, error, reload } = useLoad(() => api("/overview"));
const STATUSES = ["active", "pending", "unsubscribed", "bounced", "complained"] as const;

// Active subscribers over the last 12 weeks, rebuilt from weekly confirmed minus lost.
const activeTrend = computed(() => {
  const weeks: { confirmed: number; lost: number }[] = data.value?.stats.growthByWeek ?? [];
  let v = data.value?.stats.byStatus.active ?? 0;
  const pts = [v];
  for (let i = weeks.length - 1; i > 0; i--) pts.unshift((v -= weeks[i]!.confirmed - weeks[i]!.lost));
  return pts.map((n) => Math.max(0, n));
});
const growth = computed(() =>
  (data.value?.stats.growthByWeek ?? []).map((w: { weekStart: string; confirmed: number; lost: number }, i: number, all: unknown[]) => ({
    label: i === all.length - 1 ? "This week" : new Date(w.weekStart).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }),
    values: { confirmed: w.confirmed, lost: w.lost },
  })),
);
const archive = computed(() => `${session.baseUrl}/p/${session.publication?.slug}`);
</script>

<template>
  <PageHeader :title="session.publication?.name">
    <template v-if="session.publication?.archiveEnabled">Archive: <a :href="archive">{{ archive.replace(/^https?:\/\//, "") }}</a></template>
    <template v-else>Public archive is off. <RouterLink to="/settings">Settings</RouterLink></template>
    <template #actions><LinkButton data-variant="solid" to="/campaigns/new"><PlusIcon aria-hidden="true" />New campaign</LinkButton></template>
  </PageHeader>

  <ErrorState v-if="error" :message="error" @retry="reload()" />
  <StatsSkeleton v-else-if="loading" />
  <div v-else class="pf-stats">
    <StatCard
      v-for="k in STATUSES"
      :key="k"
      :label="k[0]!.toUpperCase() + k.slice(1)"
      :value="data.stats.byStatus[k] ?? 0"
      :points="k === 'active' ? activeTrend : undefined"
      :previous="k === 'active' && activeTrend.length > 4 ? activeTrend[activeTrend.length - 5] || undefined : undefined"
      :better="k === 'active' || k === 'pending' ? 'up' : 'down'"
      :period="k === 'active' ? 'vs 4 weeks ago' : ''"
      :class="{ 'pf-trend': k === 'active' }"
    />
  </div>

  <Card class="pf-chart">
    <template #title>New confirmed subscribers</template>
    <template #description>Confirmed and lost per week, the last 12 weeks (Monday to Sunday, UTC).</template>
    <Skeleton :loading="loading" :lines="5">
      <ColumnChart v-if="data" :series="[{ id: 'confirmed', label: 'Confirmed' }, { id: 'lost', label: 'Lost' }]" :data="growth" />
    </Skeleton>
  </Card>

  <div class="pf-two pf-two-wide">
    <Card>
      <template #title>Recent campaigns</template>
      <template #action><LinkButton data-variant="ghost" data-size="sm" to="/campaigns">All</LinkButton></template>
      <TableSkeleton v-if="loading" :columns="['Subject', 'Status']" :rows="4" />
      <div v-else-if="data?.recent.length" class="pf-table">
        <table data-slot="table">
          <thead><tr><th scope="col">Subject</th><th scope="col">Status</th></tr></thead>
          <tbody>
            <tr v-for="r in data.recent" :key="r.id">
              <td><RouterLink class="pf-cell-link" :to="`/campaigns/${r.id}`">{{ r.subject }}</RouterLink></td>
              <td><StatusBadge :status="r.status" /></td>
            </tr>
          </tbody>
        </table>
      </div>
      <Empty v-else>
        <template #icon><SendIcon /></template>
        <template #title>No campaigns yet</template>
        Write one, send yourself a test, then schedule it.
        <template #actions><LinkButton data-size="sm" to="/campaigns/new">New campaign</LinkButton></template>
      </Empty>
    </Card>

  <Card>
    <template #title>Activity</template>
    <template #description>Who changed what, from the dashboard, the API and the MCP server.</template>
    <TableSkeleton v-if="loading" :columns="['When', 'Who', 'What']" :rows="6" />
    <div v-else class="pf-table">
      <table data-slot="table">
        <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th></tr></thead>
        <tbody>
          <tr v-for="a in data?.activity ?? []" :key="a.id">
            <td class="pf-nowrap pf-muted"><RelativeTime :date="a.at" /></td>
            <td class="pf-mono">{{ a.actor }}</td>
            <td>{{ a.action }} <span class="pf-muted pf-small">{{ a.target }}</span></td>
          </tr>
          <tr v-if="!data?.activity?.length"><td colspan="3" class="pf-muted">Nothing yet.</td></tr>
        </tbody>
      </table>
    </div>
  </Card>
  </div>
</template>
