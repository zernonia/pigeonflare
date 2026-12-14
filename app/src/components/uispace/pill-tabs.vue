<script setup lang="ts">
// Generated from registry/pill-tabs/pill-tabs.spec.mjs: edit the spec, then run `pnpm generate`.
// Tabs with a raised pill that springs to the chosen one, and a faint pill that follows the pointer.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { createPillTabs, type PillTab } from '@uispace/core/pill-tabs'

const props = defineProps<{ items: PillTab[]; value?: string }>()
const emit = defineEmits<{ change: [event: { item: PillTab }] }>()

const controller = createPillTabs({
  items: props.items,
  value: props.value,
  onChange: (event) => emit('change', event),
})
const state = shallowRef(controller.getState())
const unsubscribe = controller.subscribe(() => (state.value = controller.getState()))
const root = useTemplateRef<HTMLElement>('root')

watch(() => props.items, (value) => controller.setItems(value))
watch(() => props.value, (value) => controller.setValue(value))
onMounted(() => controller.mount(root.value!))
onBeforeUnmount(() => {
  unsubscribe()
  controller.destroy()
})
</script>

<template>
  <div data-slot="pill-tabs" role="tablist" ref="root">
    <span data-slot="pill-tabs-hover" aria-hidden="true"></span>
    <span data-slot="pill-tabs-pill" aria-hidden="true"></span>
    <button v-for="item in state.items" :key="item.id" type="button" role="tab" data-slot="pill-tabs-tab" :data-id="item.id" :aria-selected="state.value === item.id ? 'true' : 'false'" @click="controller.select(item.id)">{{ item.label }}</button>
  </div>
</template>
