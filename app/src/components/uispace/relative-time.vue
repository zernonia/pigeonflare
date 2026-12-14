<script setup lang="ts">
// Generated from registry/relative-time/relative-time.spec.mjs: edit the spec, then run `pnpm generate`.
// "3 minutes ago" that stays true: it updates only when the wording changes, and the new words slide in.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { createRelativeTime } from '@uispace/core/relative-time'

const props = defineProps<{ date: string | number | Date; locale?: string }>()

const controller = createRelativeTime({
  date: props.date,
  locale: props.locale,
})
const state = shallowRef(controller.getState())
const unsubscribe = controller.subscribe(() => (state.value = controller.getState()))
const root = useTemplateRef<HTMLElement>('root')

watch(() => props.date, (value) => controller.setDate(value))
watch(() => props.locale, (value) => controller.setLocale(value))
onMounted(() => controller.mount(root.value!))
onBeforeUnmount(() => {
  unsubscribe()
  controller.destroy()
})
</script>

<template>
  <time data-slot="relative-time" ref="root" :datetime="state.iso" :title="state.title">{{ state.text }}</time>
</template>
