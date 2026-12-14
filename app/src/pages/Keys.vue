<script setup lang="ts">
import { reactive, ref } from "vue";
import { CheckIcon, KeyRoundIcon } from "@lucide/vue";
import { Button } from "@ui-sdk/vue/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/vue/checkbox";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/vue/field";
import { Input } from "@ui-sdk/vue/input";
import Card from "../components/uispace/card.vue";
import Alert from "../components/uispace/alert.vue";
import ApiKey from "../components/uispace/api-key.vue";
import CodeBlock from "../components/uispace/code-block.vue";
import Empty from "../components/uispace/empty.vue";
import RelativeTime from "../components/uispace/relative-time.vue";
import PageHeader from "../components/PageHeader.vue";
import StatusBadge from "../components/StatusBadge.vue";
import TableSkeleton from "../components/TableSkeleton.vue";
import ErrorState from "../components/ErrorState.vue";
import { api, post } from "../lib/api";
import { confirm } from "../lib/confirm";
import { session } from "../lib/session";
import { useAction, useLoad } from "../lib/use";

const { data, loading, error, reload } = useLoad(() => api("/keys"));
const { busy, run } = useAction();
const form = reactive({ name: "", scopes: ["subscribers:write", "campaigns:write", "read"] as string[] });
const created = ref<{ key: string; apiKey: { name: string; scopes: string[] } } | null>(null);

function toggle(scope: string, on: boolean) {
  form.scopes = on ? [...new Set([...form.scopes, scope])] : form.scopes.filter((s) => s !== scope);
}
async function create() {
  const r = await run(() => post("/keys", form), "Key created.");
  if (r) { created.value = r; form.name = ""; reload(true); }
}
async function revoke(k: { id: string; name: string }) {
  if (!(await confirm({ title: `Revoke ${k.name}?`, description: "Anything using this key stops working right away.", action: "Revoke", destructive: true }))) return;
  if (await run(() => post(`/keys/${k.id}/revoke`), "Key revoked.")) reload(true);
}
</script>

<template>
  <PageHeader title="API keys">Keys belong to <strong>{{ session.publication?.name }}</strong>. Use them for <code>/v1</code> and the MCP server at <code>{{ session.baseUrl }}/mcp</code>.</PageHeader>

  <Card v-if="created">
    <template #title>Your new key</template>
    <template #description>{{ created.apiKey.name }} · {{ created.apiKey.scopes.join(", ") }}</template>
    <div class="pf-stack">
      <Alert variant="warning"><template #title>Copy it now. It won't be shown again.</template></Alert>
      <ApiKey :value="created.key" :name="created.apiKey.name" />
      <CodeBlock filename="REST" :code="`curl ${session.baseUrl}/v1/stats -H &quot;Authorization: Bearer ${created.key}&quot;`" />
      <CodeBlock filename="Claude Code (MCP)" :code="`claude mcp add --transport http pigeonflare ${session.baseUrl}/mcp --header &quot;Authorization: Bearer ${created.key}&quot;`" />
      <div><Button @click="created = null">Done</Button></div>
    </div>
  </Card>

  <ErrorState v-if="error" :message="error" @retry="reload()" />
  <Card v-else>
    <TableSkeleton v-if="loading" :columns="['Name', 'Key', 'Scopes', 'Last used', '']" :rows="3" />
    <Empty v-else-if="!data.data.length">
      <template #icon><KeyRoundIcon /></template>
      <template #title>No keys yet</template>
      Create one for your site's server or for an agent.
    </Empty>
    <div v-else class="pf-table">
      <table data-slot="table">
        <thead><tr><th scope="col">Name</th><th scope="col">Key</th><th scope="col">Scopes</th><th scope="col">Last used</th><th scope="col"><span data-slot="sr-only">Actions</span></th></tr></thead>
        <tbody>
          <tr v-for="k in data.data" :key="k.id">
            <td>{{ k.name }}</td>
            <td class="pf-mono">{{ k.prefix }}…</td>
            <td class="pf-small">{{ k.scopes.join(", ") }}</td>
            <td class="pf-small pf-muted"><StatusBadge v-if="k.revokedAt" status="revoked" /><RelativeTime v-else-if="k.lastUsedAt" :date="k.lastUsedAt" /><span v-else>Never</span></td>
            <td class="pf-num"><Button v-if="!k.revokedAt" data-variant="destructive-soft" data-size="sm" :disabled="busy" @click="revoke(k)">Revoke</Button></td>
          </tr>
        </tbody>
      </table>
    </div>
  </Card>

  <Card style="max-width: 560px">
    <template #title>Create a key</template>
    <template #description>Shows up as <code>api:&lt;name&gt;</code> in the audit log.</template>
    <form class="pf-form" @submit.prevent="create">
      <Field><FieldLabel>Name</FieldLabel><Input v-model="form.name" required placeholder="aigamevault" /></Field>
      <div class="pf-stack-sm">
        <span data-slot="field-label">Scopes</span>
        <Field v-for="s in data?.scopes ?? ['subscribers:write', 'campaigns:write', 'read']" :key="s">
          <Checkbox :model-value="form.scopes.includes(s)" @update:model-value="(v: unknown) => toggle(s, v === true)"><CheckboxIndicator><CheckIcon aria-hidden="true" /></CheckboxIndicator></Checkbox>
          <FieldLabel><code>{{ s }}</code></FieldLabel>
        </Field>
        <FieldDescription>read covers stats, subscribers and campaigns.</FieldDescription>
      </div>
      <div><Button type="submit" data-variant="solid" :disabled="busy || !form.scopes.length"><KeyRoundIcon aria-hidden="true" />Create key</Button></div>
    </form>
  </Card>
</template>
