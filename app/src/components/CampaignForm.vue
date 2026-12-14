<script setup lang="ts">
import { reactive } from "vue";
import { Button } from "@ui-sdk/vue/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/vue/field";
import { Input } from "@ui-sdk/vue/input";
import { Textarea } from "@ui-sdk/vue/textarea";

const props = defineProps<{ initial?: { subject?: string; preheader?: string | null; markdown?: string | null; slug?: string; segment?: { tags?: string[] } | null }; busy?: boolean; submitLabel?: string }>();
const emit = defineEmits<{ submit: [value: { subject: string; preheader: string; markdown: string; slug: string; tags: string }] }>();
const f = reactive({
  subject: props.initial?.subject ?? "",
  preheader: props.initial?.preheader ?? "",
  markdown: props.initial?.markdown ?? "",
  slug: props.initial?.slug ?? "",
  tags: props.initial?.segment?.tags?.join(", ") ?? "",
});
</script>

<template>
  <form class="pf-form" @submit.prevent="emit('submit', { ...f })">
    <Field><FieldLabel>Subject</FieldLabel><Input v-model="f.subject" required maxlength="200" /></Field>
    <Field><FieldLabel>Preheader</FieldLabel><Input v-model="f.preheader" maxlength="200" /><FieldDescription>The preview text inboxes show after the subject.</FieldDescription></Field>
    <Field>
      <FieldLabel>Body (Markdown)</FieldLabel>
      <Textarea v-model="f.markdown" class="pf-editor" required />
      <FieldDescription>Images: <code>![alt](https://…)</code>. Raw HTML is allowed.</FieldDescription>
    </Field>
    <div class="pf-two">
      <Field><FieldLabel>Archive slug</FieldLabel><Input v-model="f.slug" /><FieldDescription>Optional</FieldDescription></Field>
      <Field><FieldLabel>Only send to tags</FieldLabel><Input v-model="f.tags" /><FieldDescription>Optional, comma-separated. Empty means every active subscriber.</FieldDescription></Field>
    </div>
    <div><Button type="submit" data-variant="solid" :disabled="busy">{{ submitLabel ?? "Save draft" }}</Button></div>
  </form>
</template>
