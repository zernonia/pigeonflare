<script setup lang="ts">
import { computed, reactive } from "vue";
import { Button } from "@ui-sdk/vue/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/vue/field";
import { Input } from "@ui-sdk/vue/input";
import { Textarea } from "@ui-sdk/vue/textarea";
import { Switch, SwitchThumb } from "@ui-sdk/vue/switch";
import NativeSelect from "./uispace/native-select.vue";
import type { Publication } from "../lib/session";

const props = defineProps<{ publication?: Publication | null; domains: string[]; busy?: boolean; submitLabel: string }>();
const emit = defineEmits<{ submit: [value: Record<string, unknown>] }>();
const p = props.publication;
const [local0, domain0] = (p?.fromEmail ?? "hello@").split("@");
const f = reactive({
  name: p?.name ?? "",
  slug: p?.slug ?? "",
  description: p?.description ?? "",
  fromName: p?.fromName ?? "",
  fromEmail: p?.fromEmail ?? "",
  fromLocal: local0 || "hello",
  fromDomain: (domain0 && props.domains.includes(domain0) ? domain0 : props.domains[0]) ?? "",
  replyTo: p?.replyTo ?? "",
  websiteUrl: p?.websiteUrl ?? "",
  footerAddress: p?.footerAddress ?? "",
  allowedOrigins: (p?.allowedOrigins ?? []).join("\n"),
  webhookUrl: p?.webhookUrl ?? "",
  sender: p?.sender ?? "cloudflare",
  doubleOptIn: p?.doubleOptIn ?? true,
  archiveEnabled: p?.archiveEnabled ?? true,
});
const picker = computed(() => props.domains.length > 0);
const domainOptions = computed(() => {
  const opts = props.domains.map((d) => ({ value: d, label: d }));
  if (domain0 && !props.domains.includes(domain0) && picker.value) opts.push({ value: domain0, label: `${domain0} (not onboarded)` });
  return opts;
});
if (domain0 && picker.value && !props.domains.includes(domain0)) f.fromDomain = domain0;

function submit() {
  const { fromLocal, fromDomain, ...rest } = f;
  emit("submit", { ...rest, fromEmail: picker.value ? `${fromLocal.trim()}@${fromDomain}` : f.fromEmail });
}
</script>

<template>
  <form class="pf-form" @submit.prevent="submit">
    <div class="pf-two">
      <Field><FieldLabel>Name</FieldLabel><Input v-model="f.name" required /></Field>
      <Field><FieldLabel>Slug</FieldLabel><Input v-model="f.slug" /><FieldDescription>Used in /p/&lt;slug&gt;</FieldDescription></Field>
    </div>
    <Field><FieldLabel>Description</FieldLabel><Input v-model="f.description" /><FieldDescription>Shown on the archive page.</FieldDescription></Field>
    <div class="pf-two">
      <Field><FieldLabel>From name</FieldLabel><Input v-model="f.fromName" /></Field>
      <Field v-if="picker">
        <FieldLabel>From email</FieldLabel>
        <div class="pf-at">
          <Input v-model="f.fromLocal" required aria-label="Address before the @" />
          <span class="pf-muted">@</span>
          <NativeSelect :options="domainOptions" :value="f.fromDomain" placeholder="Sending domain" @value-change="(e) => (f.fromDomain = e.value)" />
        </div>
        <FieldDescription>Your onboarded Email Service domains.</FieldDescription>
      </Field>
      <Field v-else>
        <FieldLabel>From email</FieldLabel>
        <Input v-model="f.fromEmail" type="email" required />
        <FieldDescription>On a domain onboarded to Email Service, e.g. hello@news.example.com. <RouterLink to="/cloudflare">Connect Cloudflare</RouterLink> to pick from your domains.</FieldDescription>
      </Field>
    </div>
    <div class="pf-two">
      <Field><FieldLabel>Reply-to</FieldLabel><Input v-model="f.replyTo" type="email" /><FieldDescription>Optional</FieldDescription></Field>
      <Field><FieldLabel>Website</FieldLabel><Input v-model="f.websiteUrl" type="url" placeholder="https://" /></Field>
    </div>
    <Field><FieldLabel>Postal address for the footer</FieldLabel><Input v-model="f.footerAddress" required /><FieldDescription>Required before sending.</FieldDescription></Field>
    <Field><FieldLabel>Allowed form origins</FieldLabel><Textarea v-model="f.allowedOrigins" rows="3" /><FieldDescription>One per line, e.g. https://aigamevault.com. Browsers on other sites can't post to the public form.</FieldDescription></Field>
    <Field><FieldLabel>Outgoing webhook URL</FieldLabel><Input v-model="f.webhookUrl" type="url" placeholder="https://" /><FieldDescription>Optional. subscriber.confirmed, subscriber.unsubscribed, campaign.sent; signed with X-Pigeonflare-Signature.</FieldDescription></Field>
    <div class="pf-two">
      <Field>
        <FieldLabel>Sender</FieldLabel>
        <NativeSelect :options="[{ value: 'cloudflare', label: 'Cloudflare Email Service' }, { value: 'ses', label: 'Amazon SES (v1.1)' }]" :value="f.sender" @value-change="(e) => (f.sender = e.value as 'cloudflare' | 'ses')" />
      </Field>
      <Field data-variant="card">
        <div class="pf-stack-sm" style="gap: 2px"><FieldLabel>Confirmed opt-in</FieldLabel><FieldDescription>Recommended. New subscribers confirm by email first.</FieldDescription></div>
        <Switch v-model="f.doubleOptIn"><SwitchThumb /></Switch>
      </Field>
    </div>
    <Field data-variant="card">
      <div class="pf-stack-sm" style="gap: 2px"><FieldLabel>Public archive</FieldLabel><FieldDescription>Lists past issues, with RSS and a sitemap. When off, the archive goes to your website, or shows "Not found" if you haven't set one. "View in browser" links in emails keep working.</FieldDescription></div>
      <Switch v-model="f.archiveEnabled"><SwitchThumb /></Switch>
    </Field>
    <div><Button type="submit" data-variant="solid" :disabled="busy">{{ submitLabel }}</Button></div>
  </form>
</template>
