<script setup lang="ts">
import { reactive, ref } from "vue";
import { DownloadIcon, PlusIcon, SearchIcon, UsersIcon } from "@lucide/vue";
import { Button } from "@ui-sdk/vue/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/vue/field";
import { Input, InputGroup } from "@ui-sdk/vue/input";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/vue/checkbox";
import { CheckIcon } from "@lucide/vue";
import Card from "../components/uispace/card.vue";
import PillTabs from "../components/uispace/pill-tabs.vue";
import Empty from "../components/uispace/empty.vue";
import PageHeader from "../components/PageHeader.vue";
import LinkButton from "../components/LinkButton.vue";
import StatusBadge from "../components/StatusBadge.vue";
import TableSkeleton from "../components/TableSkeleton.vue";
import ErrorState from "../components/ErrorState.vue";
import { api, post } from "../lib/api";
import { session } from "../lib/session";
import { fmtDate, useAction, useLoad } from "../lib/use";

const filter = reactive({ q: "", status: "", tag: "" });
const cursor = ref<string | null>(null);
const pages = ref<string[]>([]);
const tabs = [{ id: "", label: "All" }, ...["active", "pending", "unsubscribed", "bounced", "complained"].map((s) => ({ id: s, label: s[0]!.toUpperCase() + s.slice(1) }))];

const { data, loading, error, reload } = useLoad(() =>
  api(`/subscribers?${new URLSearchParams({ ...(filter.q ? { q: filter.q } : {}), ...(filter.status ? { status: filter.status } : {}), ...(filter.tag ? { tag: filter.tag } : {}), ...(cursor.value ? { cursor: cursor.value } : {}) })}`),
);
const { data: tags, reload: reloadTags } = useLoad(() => api("/subscribers/tags"));
function search() { cursor.value = null; pages.value = []; reload(); }
function setStatus(id: string) { filter.status = id; search(); }
function next() { pages.value.push(cursor.value ?? ""); cursor.value = data.value.nextCursor; reload(); }
function prev() { cursor.value = pages.value.pop() || null; reload(); }

const add = reactive({ email: "", tags: "" });
const { busy: adding, run: runAdd } = useAction();
async function addOne() {
  const r = await runAdd(() => post("/subscribers", { email: add.email, tags: add.tags }), (r: any) => (r.created ? `Added: ${r.status}.` : `Already on the list (${r.status}).`));
  if (r) { add.email = ""; add.tags = ""; reload(true); reloadTags(true); }
}

const file = ref<File | null>(null);
const optedIn = ref(false);
const { busy: importing, run: runImport } = useAction();
async function importCsv() {
  if (!file.value) return;
  const form = new FormData();
  form.set("file", file.value);
  form.set("opted_in", optedIn.value ? "1" : "0");
  const r = await runImport(() => api("/subscribers/import", { method: "POST", form }), (r: any) => `Imported ${r.imported}. Skipped ${r.skippedExisting} existing, ${r.skippedSuppressed} suppressed, ${r.invalid} invalid.`);
  if (r) { file.value = null; optedIn.value = false; (document.getElementById("pf-csv") as HTMLInputElement).value = ""; reload(true); reloadTags(true); }
}
</script>

<template>
  <PageHeader title="Subscribers">
    Everyone on {{ session.publication?.name }}, newest first.
    <template #actions><LinkButton href="/admin/api/subscribers/export.csv" download><DownloadIcon aria-hidden="true" />Export CSV</LinkButton></template>
  </PageHeader>

  <Card>
    <template #title>
      <div class="pf-row" style="justify-content: space-between">
        <PillTabs :items="tabs" :value="filter.status" @change="(e) => setStatus(e.item.id)" />
        <form class="pf-inline" style="min-width: 260px; flex-wrap: wrap" @submit.prevent="search">
          <InputGroup style="flex: 1 1 170px">
            <SearchIcon aria-hidden="true" />
            <Input v-model="filter.q" type="search" placeholder="Search email" aria-label="Search email" />
          </InputGroup>
          <div v-if="tags?.data.length" data-slot="native-select" style="width: auto; max-width: 14rem">
            <select v-model="filter.tag" data-slot="native-select-field" aria-label="Filter by tag" @change="search">
              <option value="">All tags</option>
              <option v-for="t in tags.data" :key="t" :value="t">{{ t }}</option>
            </select>
          </div>
          <Button type="submit">Search</Button>
        </form>
      </div>
    </template>
    <ErrorState v-if="error" :message="error" @retry="reload()" />
    <TableSkeleton v-else-if="loading" :columns="['Email', 'Status', 'Source', 'Tags', 'Joined']" :rows="8" />
    <Empty v-else-if="!data.data.length">
      <template #icon><UsersIcon /></template>
      <template #title>{{ filter.q || filter.status || filter.tag ? "No subscribers match" : "No subscribers yet" }}</template>
      {{ filter.q || filter.status || filter.tag ? "Try another search, status or tag." : "Add one below, import a CSV, or put the signup form on your site." }}
    </Empty>
    <div v-else class="pf-table">
      <table data-slot="table">
        <thead><tr><th scope="col">Email</th><th scope="col">Status</th><th scope="col">Source</th><th scope="col">Tags</th><th scope="col">Joined</th></tr></thead>
        <tbody>
          <tr v-for="s in data.data" :key="s.id">
            <td><RouterLink class="pf-cell-link" :to="`/subscribers/${s.id}`">{{ s.email }}</RouterLink></td>
            <td><StatusBadge :status="s.status" /></td>
            <td class="pf-small pf-muted">{{ s.source }}</td>
            <td class="pf-small">{{ s.tags.join(", ") }}</td>
            <td class="pf-small pf-muted pf-nowrap">{{ fmtDate(s.createdAt) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <template #footer>
      <div v-if="pages.length || data?.nextCursor" class="pf-row">
        <Button data-size="sm" :disabled="!pages.length" @click="prev">Previous</Button>
        <Button data-size="sm" :disabled="!data?.nextCursor" @click="next">Next</Button>
      </div>
    </template>
  </Card>

  <div class="pf-two">
    <Card>
      <template #title>Add one subscriber</template>
      <template #description>{{ session.publication?.doubleOptIn ? "They get a confirmation email first." : "They're added as active right away." }}</template>
      <form class="pf-form" @submit.prevent="addOne">
        <Field><FieldLabel>Email</FieldLabel><Input v-model="add.email" type="email" required /></Field>
        <Field><FieldLabel>Tags</FieldLabel><Input v-model="add.tags" /><FieldDescription>Comma-separated</FieldDescription></Field>
        <div><Button type="submit" data-variant="solid" :disabled="adding"><PlusIcon aria-hidden="true" />{{ session.publication?.doubleOptIn ? "Add and send confirmation" : "Add" }}</Button></div>
      </form>
    </Card>
    <Card>
      <template #title>Import CSV</template>
      <template #description>Imported addresses become active right away. Suppressed and existing addresses are skipped, and the import is recorded in the audit log.</template>
      <form class="pf-form" @submit.prevent="importCsv">
        <Field>
          <FieldLabel>File</FieldLabel>
          <Input id="pf-csv" type="file" accept=".csv,text/csv" required @change="(e: Event) => (file = (e.target as HTMLInputElement).files?.[0] ?? null)" />
          <FieldDescription>Needs an <code>email</code> column. Optional <code>tags</code> (separate with ;). Other columns become fields.</FieldDescription>
        </Field>
        <Field>
          <Checkbox v-model="optedIn" required><CheckboxIndicator><CheckIcon aria-hidden="true" /></CheckboxIndicator></Checkbox>
          <FieldLabel>Everyone on this list opted in to receive {{ session.publication?.name }}.</FieldLabel>
        </Field>
        <div><Button type="submit" data-variant="solid" :disabled="importing || !optedIn || !file">Import</Button></div>
      </form>
    </Card>
  </div>
</template>
