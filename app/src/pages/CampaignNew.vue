<script setup lang="ts">
import { useRouter } from "vue-router";
import Card from "../components/uispace/card.vue";
import PageHeader from "../components/PageHeader.vue";
import CampaignForm from "../components/CampaignForm.vue";
import { post } from "../lib/api";
import { useAction } from "../lib/use";

const router = useRouter();
const { busy, run } = useAction();
async function save(v: Record<string, string>) {
  const r = await run(() => post("/campaigns", v), "Draft saved.");
  if (r) router.push(`/campaigns/${r.id}`);
}
</script>

<template>
  <PageHeader title="New campaign" :back="{ to: '/campaigns', label: 'Campaigns' }">Saved as a draft. Nothing is sent until you schedule it.</PageHeader>
  <Card><CampaignForm :busy="busy" @submit="save" /></Card>
</template>
