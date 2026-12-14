<script setup lang="ts">
// Generated from registry/toaster/toaster.spec.mjs: edit the spec, then run `pnpm generate`.
// Stacked toasts: older ones tuck behind the newest, hovering fans them out and pauses their timers, and each swipes away sideways. Call toast({ title }) from anywhere.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { createToaster, type ToastStore } from '@uispace/core/toaster'

const props = defineProps<{ store?: ToastStore }>()

const controller = createToaster({
  store: props.store,
})
const state = shallowRef(controller.getState())
const unsubscribe = controller.subscribe(() => (state.value = controller.getState()))
const root = useTemplateRef<HTMLElement>('root')

watch(() => props.store, (value) => controller.setStore(value))
onMounted(() => controller.mount(root.value!))
onBeforeUnmount(() => {
  unsubscribe()
  controller.destroy()
})
</script>

<template>
  <section data-slot="toaster" aria-label="Notifications" aria-live="polite" ref="root" :data-expanded="state.expanded ? '' : undefined">
    <div v-for="item in state.toasts" :key="item.id" data-slot="toaster-toast" role="status" :data-toast-id="item.id" :data-leaving="item.leaving ? '' : undefined">
      <div data-slot="toaster-toast-title">{{ item.title }}</div>
      <div v-if="item.description" data-slot="toaster-toast-description">{{ item.description }}</div>
      <button type="button" data-slot="toaster-toast-close" aria-label="Dismiss" @click="controller.dismiss(item.id)">×</button>
    </div>
  </section>
</template>
