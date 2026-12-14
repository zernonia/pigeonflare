<script setup lang="ts">
import { ref } from "vue";
import { CloudIcon, RefreshCwIcon, ShieldIcon } from "@lucide/vue";
import { Button } from "@ui-sdk/vue/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/vue/field";
import { Input } from "@ui-sdk/vue/input";
import { RadioGroup, Radio, RadioIndicator } from "@ui-sdk/vue/radio";
import Card from "../components/uispace/card.vue";
import Alert from "../components/uispace/alert.vue";
import Badge from "../components/uispace/badge.vue";
import CodeBlock from "../components/uispace/code-block.vue";
import Skeleton from "../components/uispace/skeleton.vue";
import RelativeTime from "../components/uispace/relative-time.vue";
import PageHeader from "../components/PageHeader.vue";
import StatusBadge from "../components/StatusBadge.vue";
import TableSkeleton from "../components/TableSkeleton.vue";
import ErrorState from "../components/ErrorState.vue";
import { api, post } from "../lib/api";
import { confirm } from "../lib/confirm";
import { useAction, useLoad } from "../lib/use";

const { data, loading, error, reload } = useLoad(() => api("/cloudflare"));
const { busy, run } = useAction();
const token = ref("");
const account = ref("");

const act = async (path: string, body?: unknown) => { if (await run(() => post(path, body), (r: any) => r.message)) reload(true); };
async function connectOAuth() {
  const r = await run(() => post("/cloudflare/connect"));
  if (r) location.href = r.url;
}
async function disconnect() {
  if (await confirm({ title: "Disconnect Cloudflare?", description: "Pigeonflare keeps working; the domain picker, bounce setup, suppression sync and Access setup stop.", action: "Disconnect", destructive: true })) act("/cloudflare/disconnect");
}
</script>

<template>
  <ErrorState v-if="error" :message="error" @retry="reload()" />

  <template v-else-if="loading">
    <PageHeader title="Cloudflare"><span data-slot="skeleton" class="pf-bar" style="width: 360px; max-width: 100%"></span></PageHeader>
    <Card><template #title>Sending domains</template><TableSkeleton :columns="['Domain', 'Status', 'Used by', 'Bounce & complaint events']" :rows="4" /></Card>
    <div class="pf-two"><Card><Skeleton :loading="true" :lines="4" /></Card><Card><Skeleton :loading="true" :lines="4" /></Card></div>
  </template>

  <template v-else-if="data.state === 'disconnected'">
    <PageHeader title="Connect Cloudflare">Pigeonflare works without this. Connecting lets it pick your sending domains, set up bounce handling, sync suppressions and protect the dashboard with Cloudflare Access, all from here.</PageHeader>
    <div class="pf-two">
      <Card>
        <template #title>Sign in with Cloudflare</template>
        <template #description>
          <template v-if="data.oauthConfigured">You'll approve exactly what Pigeonflare can do on Cloudflare's consent screen, and can revoke it any time under Profile → Connected Applications.</template>
          <template v-else>OAuth isn't set up on this install. Set <code>CF_OAUTH_CLIENT_ID</code> (see the README), or use an API token.</template>
        </template>
        <div v-if="data.oauthConfigured"><Button data-variant="solid" :disabled="busy" @click="connectOAuth"><CloudIcon aria-hidden="true" />Connect with Cloudflare</Button></div>
      </Card>
      <Card>
        <template #title>Or paste an API token</template>
        <template #description>Create one at <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener">My Profile → API Tokens</a>. It's stored encrypted in D1.</template>
        <div class="pf-stack">
          <ul class="pf-small pf-stack-sm" style="margin: 0; padding-left: 18px"><li v-for="p in data.tokenPermissions" :key="p">{{ p }}</li></ul>
          <form class="pf-inline" @submit.prevent="act('/cloudflare/token', { token })">
            <Input v-model="token" placeholder="API token" autocomplete="off" required aria-label="API token" />
            <Button type="submit" :disabled="busy">Connect</Button>
          </form>
        </div>
      </Card>
    </div>
  </template>

  <template v-else-if="data.state === 'choose_account'">
    <PageHeader title="Which account?">This connection can see several Cloudflare accounts. Pick the one Pigeonflare runs in.</PageHeader>
    <Card style="max-width: 560px">
      <form class="pf-form" @submit.prevent="act('/cloudflare/account', { account: account || data.accounts[0]?.id })">
        <RadioGroup v-model="account" :default-value="data.accounts[0]?.id">
          <Field v-for="a in data.accounts" :key="a.id">
            <Radio :value="a.id"><RadioIndicator /></Radio>
            <div class="pf-stack-sm" style="gap: 2px"><FieldLabel>{{ a.name }}</FieldLabel><FieldDescription class="pf-mono">{{ a.id }}</FieldDescription></div>
          </Field>
        </RadioGroup>
        <div><Button type="submit" data-variant="solid" :disabled="busy">Use this account</Button></div>
      </form>
    </Card>
  </template>

  <template v-else>
    <PageHeader title="Cloudflare">
      Connected to <strong>{{ data.connection.accountName ?? data.connection.accountId }}</strong> by {{ data.connection.method === "oauth" ? "OAuth" : "API token" }} · {{ data.connection.connectedBy }} · <RelativeTime :date="data.connection.connectedAt" />
      <template #actions>
        <Button v-if="data.connection.method === 'oauth' && data.oauthConfigured" :disabled="busy" title="Approve again, for example after the OAuth client's scopes changed" @click="connectOAuth"><RefreshCwIcon aria-hidden="true" />Reconnect</Button>
        <Button data-variant="ghost" :disabled="busy" @click="disconnect">Disconnect</Button>
      </template>
    </PageHeader>

    <Alert v-for="d in data.unknownFromDomains" :key="d" variant="destructive">
      <template #title>{{ d }} is used as a from-address but isn't an onboarded sending domain</template>
      Sends from it will fail until it's onboarded in this account.
    </Alert>
    <Alert v-if="data.eventsError" variant="destructive">
      <template #title>Couldn't read event subscriptions ({{ data.eventsError }})</template>
      Give the connection Queues access, or run the command below.
      <CodeBlock :code="data.bounceCommand" />
    </Alert>

    <Card>
      <template #title>Sending domains</template>
      <template #description>Checked <RelativeTime v-if="data.domainsCheckedAt" :date="data.domainsCheckedAt" /><span v-else>never</span>. Bounce and complaint events go to the <code>{{ data.eventsQueue }}</code> queue, which marks those subscribers.</template>
      <template #action><Button data-variant="ghost" data-size="sm" :disabled="busy" @click="act('/cloudflare/domains/refresh')"><RefreshCwIcon aria-hidden="true" />Refresh</Button></template>
      <div class="pf-table">
        <table data-slot="table">
          <thead><tr><th scope="col">Domain</th><th scope="col">Status</th><th scope="col">Used by</th><th scope="col">Bounce &amp; complaint events</th></tr></thead>
          <tbody>
            <tr v-for="d in data.domains" :key="d.name">
              <td class="pf-mono">{{ d.name }}</td>
              <td><StatusBadge :status="d.enabled ? 'ready' : 'not enabled'" /></td>
              <td class="pf-small">{{ d.usedBy.join(", ") || "—" }}</td>
              <td>
                <StatusBadge v-if="d.eventsConnected" status="connected" />
                <Button v-else-if="d.enabled" data-size="sm" :disabled="busy" @click="act('/cloudflare/bounces', { domain: d.name })">Connect events</Button>
                <span v-else class="pf-muted">—</span>
              </td>
            </tr>
            <tr v-if="!data.domains.length"><td colspan="4" class="pf-muted">No onboarded sending domains. Add one in Email Service → Email Sending, then refresh.</td></tr>
          </tbody>
        </table>
      </div>
      <template v-if="data.domainErrors.length" #footer><p class="pf-small pf-muted">Some zones couldn't be read: {{ data.domainErrors.join("; ") }}</p></template>
    </Card>

    <div class="pf-two">
      <Card>
        <template #title>Suppression sync</template>
        <template #description>Unsubscribes are added to Cloudflare's suppression list, so no other tool on this account can email those people either. Every hour, Cloudflare's own bounce, complaint and manual suppressions are pulled into Pigeonflare.</template>
        <div class="pf-stack">
          <p class="pf-small pf-muted">Last pull: <template v-if="data.suppressionSync"><RelativeTime :date="data.suppressionSync.at" /> · {{ data.suppressionSync.checked }} entries checked, {{ data.suppressionSync.added }} new, {{ data.suppressionSync.statusChanged }} subscribers marked</template><template v-else>not yet</template>.</p>
          <div><Button :disabled="busy" @click="act('/cloudflare/suppressions/sync')"><RefreshCwIcon aria-hidden="true" />Sync now</Button></div>
        </div>
      </Card>
      <Card>
        <template #title>Dashboard sign-in</template>
        <template #action><Badge :variant="data.access ? 'success' : 'outline'">{{ data.access ? "Access on" : "Emailed codes" }}</Badge></template>
        <template #description>
          <template v-if="data.access">Cloudflare Access protects <code>{{ data.access.hostname }}/admin</code> via <code>{{ data.access.teamDomain }}</code>. Only {{ data.adminEmails.join(", ") }} can get past it.</template>
          <template v-else>Protect <code>{{ data.host }}/admin</code> with Cloudflare Access instead of emailed codes. Pigeonflare creates an Access application and a policy allowing {{ data.adminEmails.join(", ") }}.</template>
        </template>
        <p v-if="data.access" class="pf-small pf-muted">Emailed codes still work as a fallback, for example on the workers.dev address. Edit the policy in Zero Trust → Access → Applications.</p>
        <div v-else class="pf-stack">
          <Alert v-if="data.host.endsWith('.workers.dev')" variant="info"><template #title>Access needs a custom domain</template>Add one to the Worker (Settings → Domains &amp; Routes), then open the dashboard there.</Alert>
          <div><Button data-variant="solid" :disabled="busy || data.host.endsWith('.workers.dev')" @click="act('/cloudflare/access')"><ShieldIcon aria-hidden="true" />Set up Cloudflare Access</Button></div>
        </div>
      </Card>
    </div>
    <p class="pf-small pf-muted">Callback for OAuth clients: <code>{{ data.callbackUrl }}</code></p>
  </template>
</template>
