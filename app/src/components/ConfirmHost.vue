<script setup lang="ts">
import { AlertDialog, AlertDialogBackdrop, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from "@ui-sdk/vue/alert-dialog";
import { confirmer, type ConfirmPayload } from "../lib/confirm";
const Content = AlertDialogContent<ConfirmPayload>;
</script>

<template>
  <AlertDialog :controller="confirmer.controller">
    <AlertDialogBackdrop />
    <Content v-slot="{ state }">
      <div data-slot="stack">
        <AlertDialogTitle>{{ state.payload?.title }}</AlertDialogTitle>
        <AlertDialogDescription v-if="state.payload?.description">{{ state.payload.description }}</AlertDialogDescription>
      </div>
      <div data-slot="row">
        <AlertDialogClose>Cancel</AlertDialogClose>
        <AlertDialogClose :data-variant="state.payload?.destructive ? 'destructive' : 'solid'" value="confirm">{{ state.payload?.action ?? "Continue" }}</AlertDialogClose>
      </div>
    </Content>
  </AlertDialog>
</template>
