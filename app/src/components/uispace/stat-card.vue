<script setup lang="ts">
// Generated from registry/stat-card/stat-card.spec.mjs: edit the spec, then run `pnpm generate`.
// A stat card: a figure, its change against the last period coloured by whether up is good, and a sparkline that draws itself in.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { createStatCard } from '@uispace/core/stat-card'

const props = defineProps<{ label: string; value: number; previous?: number; format?: 'number' | 'currency' | 'percent'; currency?: string; points?: number[]; better?: 'up' | 'down'; period?: string }>()

const controller = createStatCard({
  label: props.label,
  value: props.value,
  previous: props.previous,
  format: props.format,
  currency: props.currency,
  points: props.points,
  better: props.better,
  period: props.period,
})
const state = shallowRef(controller.getState())
const unsubscribe = controller.subscribe(() => (state.value = controller.getState()))
const root = useTemplateRef<HTMLElement>('root')

watch(() => props.label, (value) => controller.setLabel(value))
watch(() => props.value, (value) => controller.setValue(value))
watch(() => props.previous, (value) => controller.setPrevious(value))
watch(() => props.format, (value) => controller.setFormat(value))
watch(() => props.currency, (value) => controller.setCurrency(value))
watch(() => props.points, (value) => controller.setPoints(value))
watch(() => props.better, (value) => controller.setBetter(value))
watch(() => props.period, (value) => controller.setPeriod(value))
onMounted(() => controller.mount(root.value!))
onBeforeUnmount(() => {
  unsubscribe()
  controller.destroy()
})
</script>

<template>
  <article data-slot="stat-card" ref="root" :data-visible="state.visible ? '' : undefined" :data-tone="state.tone">
    <p data-slot="stat-card-label">{{ state.label }}</p>
    <p data-slot="stat-card-value">{{ state.display }}</p>
    <p data-slot="stat-card-delta" :data-dir="state.dir">
      <b aria-hidden="true">{{ state.delta }}</b>
      <span aria-hidden="true">{{ state.period }}</span>
      <span data-slot="sr-only">{{ state.deltaText }}</span>
    </p>
    <svg data-slot="stat-card-spark" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">
      <path data-slot="stat-card-area" :d="state.area"></path>
      <path data-slot="stat-card-line" pathLength="1" :d="state.line"></path>
    </svg>
  </article>
</template>
