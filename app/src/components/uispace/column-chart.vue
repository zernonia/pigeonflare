<script setup lang="ts">
// Generated from registry/column-chart/column-chart.spec.mjs: edit the spec, then run `pnpm generate`.
// Columns for several series, grouped or stacked: they grow in turn, spring to new values, re-flow when a series is hidden, and show every value for the group under the pointer.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { createColumnChart, type ChartSeries, type ChartRow } from '@uispace/core/column-chart'

// Vue turns a missing boolean into false; undefined keeps the controller's default.
const props = withDefaults(defineProps<{ series: ChartSeries[]; data: ChartRow[]; stacked?: boolean; format?: Intl.NumberFormatOptions }>(), { stacked: undefined })

const controller = createColumnChart({
  series: props.series,
  data: props.data,
  stacked: props.stacked,
  format: props.format,
})
const state = shallowRef(controller.getState())
const unsubscribe = controller.subscribe(() => (state.value = controller.getState()))
const root = useTemplateRef<HTMLElement>('root')

watch(() => props.series, (value) => controller.setSeries(value))
watch(() => props.data, (value) => controller.setData(value))
watch(() => props.stacked, (value) => controller.setStacked(value))
watch(() => props.format, (value) => controller.setFormat(value))
onMounted(() => controller.mount(root.value!))
onBeforeUnmount(() => {
  unsubscribe()
  controller.destroy()
})
</script>

<template>
  <figure data-slot="column-chart" ref="root" :data-stacked="state.stacked ? '' : undefined">
    <div data-slot="column-chart-legend" role="group" aria-label="Series">
      <button v-for="l in state.legend" :key="l.id" type="button" data-slot="column-chart-legend-item" :aria-pressed="l.on ? 'true' : 'false'" @click="controller.toggle(l.id)" :style="{ '--c': l.color }">
        <span data-slot="column-chart-swatch" aria-hidden="true"></span>
        {{ l.label }}
      </button>
    </div>
    <div data-slot="column-chart-plot" tabindex="0" role="img" :aria-label="state.summary">
      <span v-for="tick in state.ticks" :key="tick.id" data-slot="column-chart-tick" aria-hidden="true" :style="{ '--y': tick.y + '%' }">{{ tick.label }}</span>
      <div data-slot="column-chart-groups" aria-hidden="true">
        <div v-for="g in state.groups" :key="g.id" data-slot="column-chart-group" :data-active="g.active ? '' : undefined" :data-dim="g.dim ? '' : undefined" :style="{ '--i': g.index }">
          <div data-slot="column-chart-bars">
            <span v-for="b in g.bars" :key="b.id" data-slot="column-chart-bar" :data-off="b.on ? undefined : ''" :style="{ '--c': b.color, '--h': b.h, '--b': b.b, '--j': b.index }"></span>
          </div>
          <span data-slot="column-chart-label">{{ g.label }}</span>
        </div>
      </div>
      <div v-if="state.tip" data-slot="column-chart-tip" aria-hidden="true" :data-side="state.tip?.side ?? 'right'" :style="{ '--x': (state.tip?.x ?? 0) + '%' }">
        <small>{{ state.tip?.label ?? '' }}</small>
        <p v-for="r in (state.tip?.rows ?? [])" :key="r.id" data-slot="column-chart-tip-row" :style="{ '--c': r.color }">
          <i aria-hidden="true"></i>
          <span>{{ r.label }}</span>
          <b>{{ r.value }}</b>
        </p>
      </div>
    </div>
  </figure>
</template>
