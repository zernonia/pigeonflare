<script setup lang="ts">
import { ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { MailIcon } from "@lucide/vue";
import { Button } from "@ui-sdk/vue/button";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/vue/field";
import { Input } from "@ui-sdk/vue/input";
import Card from "../components/uispace/card.vue";
import Alert from "../components/uispace/alert.vue";
import { post } from "../lib/api";
import { loadSession, session } from "../lib/session";
import mascot from "../assets/mascot.png";

const route = useRoute();
const router = useRouter();
const email = ref("");
const code = ref("");
const sent = ref(false);
const busy = ref(false);
const error = ref("");
loadSession().then((signedIn) => signedIn && go()).catch(() => {});

async function go() {
  if (!session.ready) await loadSession();
  const next = String(route.query.next ?? "/");
  router.replace(next.startsWith("/login") ? "/" : next);
}
async function sendCode() {
  busy.value = true; error.value = "";
  try { await post("/login", { email: email.value }); sent.value = true; }
  catch (e) { error.value = (e as Error).message; }
  finally { busy.value = false; }
}
async function verify() {
  busy.value = true; error.value = "";
  try { await post("/login/verify", { email: email.value, code: code.value }); session.ready = false; await go(); }
  catch (e) { error.value = (e as Error).message; }
  finally { busy.value = false; }
}
</script>

<template>
  <main class="pf-center">
    <Card>
      <template #title><span class="pf-brand"><img :src="mascot" class="pf-mascot" alt="" />Pigeonflare</span></template>
      <template #description>{{ sent ? `If ${email} is an admin address, a 6-digit code is on its way.` : "Sign in with an emailed code. There are no passwords." }}</template>
      <div class="pf-stack">
        <Alert v-if="error" variant="destructive"><template #title>{{ error }}</template></Alert>
        <form v-if="!sent" class="pf-form" @submit.prevent="sendCode">
          <Field>
            <FieldLabel>Email</FieldLabel>
            <Input v-model="email" type="email" name="email" autocomplete="email" required autofocus />
          </Field>
          <Button type="submit" data-variant="solid" :disabled="busy"><MailIcon aria-hidden="true" />Email me a code</Button>
        </form>
        <form v-else class="pf-form" @submit.prevent="verify">
          <Field>
            <FieldLabel>Code</FieldLabel>
            <Input v-model="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" required autofocus />
            <FieldDescription>It expires in 10 minutes.</FieldDescription>
          </Field>
          <Button type="submit" data-variant="solid" :disabled="busy">Sign in</Button>
          <Button type="button" data-variant="link" @click="sent = false; code = ''">Use another address</Button>
        </form>
      </div>
    </Card>
  </main>
</template>
