<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { MailIcon, SendIcon } from "@lucide/vue";
import { Button } from "@ui-sdk/vue/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/vue/field";
import { Input } from "@ui-sdk/vue/input";
import { Switch, SwitchThumb } from "@ui-sdk/vue/switch";
import Card from "../components/uispace/card.vue";
import Alert from "../components/uispace/alert.vue";
import StatCard from "../components/uispace/stat-card.vue";
import Skeleton from "../components/uispace/skeleton.vue";
import PageHeader from "../components/PageHeader.vue";
import Badge from "../components/uispace/badge.vue";
import StatusBadge from "../components/StatusBadge.vue";
import StatsSkeleton from "../components/StatsSkeleton.vue";
import ErrorState from "../components/ErrorState.vue";
import CampaignForm from "../components/CampaignForm.vue";
import { api, del, post, put } from "../lib/api";
import { confirm } from "../lib/confirm";
import { session } from "../lib/session";
import { fmtDate, useAction, useLoad } from "../lib/use";

const route = useRoute();
const router = useRouter();
const id = String(route.params.id);
const { data, loading, error, reload } = useLoad(() => api(`/campaigns/${id}`));
const { busy, run } = useAction();
const testTo = ref(session.email);
// Next morning 09:00 Malaysia time (01:00 UTC) as a sensible default.
const at = ref((() => { const d = new Date(Date.now() + 8 * 3600_000); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, 1, 0)).toISOString().slice(0, 16); })());

const editable = computed(() => data.value?.status === "draft");
const COUNTS = ["queued", "sent", "failed", "bounced", "complained"] as const;

// While sending, refresh the counts every few seconds.
let timer: ReturnType<typeof setInterval> | undefined;
watch(() => data.value?.status, (s) => {
  clearInterval(timer);
  if (s === "sending") timer = setInterval(() => reload(true), 4000);
});
onBeforeUnmount(() => clearInterval(timer));

const act = async (fn: () => Promise<unknown>, msg: string) => { if (await run(fn, msg)) reload(true); };
const sendTest = () => act(() => post(`/campaigns/${id}/test`, { to: testTo.value }), `Test sent to ${testTo.value}.`);
const schedule = () => act(() => post(`/campaigns/${id}/schedule`, { at: at.value }), "Scheduled.");
async function sendNow() {
  if (!(await confirm({ title: "Send to everyone now?", description: `This emails every active subscriber${data.value?.segment?.tags?.length ? ` tagged ${data.value.segment.tags.join(", ")}` : ""}.`, action: "Send now" }))) return;
  act(() => post(`/campaigns/${id}/send-now`), "Sending started.");
}
const unschedule = () => act(() => post(`/campaigns/${id}/unschedule`), "Back to draft.");
const resume = () => act(() => post(`/campaigns/${id}/resume`), "Resumed.");
async function cancel() {
  if (await confirm({ title: "Cancel this campaign?", description: "Anything not sent yet won't go out.", action: "Cancel campaign", destructive: true })) act(() => post(`/campaigns/${id}/cancel`), "Cancelled.");
}
const showInArchive = computed({
  get: () => !data.value?.hidden,
  set: (show) => { act(() => post(`/campaigns/${id}/visibility`, { hidden: !show }), show ? "Shown in the archive." : "Hidden from the archive."); },
});
async function remove() {
  if (!(await confirm({ title: "Delete this draft?", action: "Delete", destructive: true }))) return;
  if (await run(() => del(`/campaigns/${id}`), "Draft deleted.")) router.push("/campaigns");
}
const save = (v: Record<string, string>) => act(() => put(`/campaigns/${id}`, v), "Saved.");
const whenLine = computed(() => {
  const c = data.value;
  if (!c) return "";
  return c.status === "scheduled" ? `scheduled for ${fmtDate(c.scheduledAt)}` : c.status === "sent" ? `sent ${fmtDate(c.sentAt)}` : `updated ${fmtDate(c.updatedAt)}`;
});
</script>

<template>
  <PageHeader :back="{ to: '/campaigns', label: 'Campaigns' }">
    <template #title><span v-if="data">{{ data.subject }}</span><span v-else data-slot="skeleton" class="pf-bar pf-bar-lg" style="width: 420px; max-width: 100%; display: inline-block"></span></template>
    <div v-if="data" class="pf-row" style="gap: 8px">
      <StatusBadge :status="data.status" />
      <Badge v-if="data.hidden" variant="outline">hidden</Badge>
      <span class="pf-small">By <span class="pf-mono">{{ data.createdBy }}</span> · {{ whenLine }}<template v-if="data.status === 'sent'"> · <a :href="data.archiveUrl">archive page</a></template></span>
    </div>
    <template v-if="data" #actions>
      <Button v-if="data.status === 'paused'" data-variant="solid" :disabled="busy" @click="resume">Resume sending</Button>
      <Button v-if="['scheduled', 'sending', 'paused'].includes(data.status)" data-variant="destructive-soft" :disabled="busy" @click="cancel">Cancel campaign</Button>
      <Button v-if="editable" data-variant="destructive-soft" :disabled="busy" @click="remove">Delete draft</Button>
    </template>
  </PageHeader>

  <ErrorState v-if="error" :message="error" @retry="reload()" />
  <template v-else>
    <Alert v-if="data?.pausedReason" variant="destructive">
      <template #title>Paused automatically: {{ data.pausedReason }}</template>
      Check your list, then resume or cancel.
    </Alert>
    <StatsSkeleton v-if="loading" />
    <div v-else-if="data.counts?.total" class="pf-stats">
      <StatCard v-for="k in COUNTS" :key="k" :label="k[0]!.toUpperCase() + k.slice(1)" :value="data.counts[k]" period="" />
    </div>

    <div class="pf-split">
      <div class="pf-stack">
        <Card>
          <template #title>Send a test</template>
          <template #description>Goes to one address with a dummy unsubscribe link. Doesn't count toward stats.</template>
          <form class="pf-inline" @submit.prevent="sendTest">
            <Input v-model="testTo" type="email" required aria-label="Test recipient" />
            <Button type="submit" :disabled="busy || loading"><MailIcon aria-hidden="true" />Send test</Button>
          </form>
        </Card>
        <Card v-if="loading || editable || data?.status === 'scheduled'">
          <template #title>Schedule</template>
          <template #description>Emails every active subscriber{{ data?.segment?.tags?.length ? ` tagged ${data.segment.tags.join(", ")}` : "" }}. Times are UTC (09:00 Malaysia is 01:00 UTC).</template>
          <Skeleton :loading="loading" :lines="2">
            <div class="pf-stack">
              <form class="pf-inline" @submit.prevent="schedule">
                <Input v-model="at" type="datetime-local" required aria-label="Send at (UTC)" />
                <Button type="submit" data-variant="solid" :disabled="busy">Schedule</Button>
              </form>
              <div class="pf-row">
                <Button :disabled="busy" @click="sendNow"><SendIcon aria-hidden="true" />Send now</Button>
                <Button v-if="data?.status === 'scheduled'" data-variant="ghost" :disabled="busy" @click="unschedule">Back to draft</Button>
              </div>
            </div>
          </Skeleton>
        </Card>
        <Field v-if="data && data.status !== 'cancelled'" data-variant="card">
          <div class="pf-stack-sm" style="gap: 2px">
            <FieldLabel>Show in archive</FieldLabel>
            <FieldDescription>When off, this campaign is left out of the archive page, RSS and sitemap. Its "View in browser" link keeps working.<template v-if="!session.publication?.archiveEnabled"> The archive is off for this newsletter, so nothing is listed right now.</template></FieldDescription>
          </div>
          <Switch v-model="showInArchive" :disabled="busy"><SwitchThumb /></Switch>
        </Field>
        <Card v-if="editable">
          <template #title>Edit</template>
          <CampaignForm :initial="data" :busy="busy" @submit="save" />
        </Card>
      </div>
      <Card v-if="loading"><Skeleton :loading="true" :lines="14" /></Card>
      <iframe v-else class="pf-preview" sandbox="" title="Email preview" :srcdoc="data.preview"></iframe>
    </div>
  </template>
</template>
