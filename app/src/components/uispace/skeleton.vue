<script setup lang="ts">
// Generated from registry/skeleton/skeleton.spec.mjs: edit the spec, then run `pnpm generate`.
// A shimmering placeholder shaped like what is loading; the real content fades in when it arrives.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { createSkeleton } from '@uispace/core/skeleton'

// Vue turns a missing boolean into false; undefined keeps the controller's default.
const props = withDefaults(defineProps<{ loading?: boolean; lines?: number; avatar?: boolean }>(), { loading: undefined, avatar: undefined })
defineSlots<{ default?(props: {  }): unknown }>()

const controller = createSkeleton({
  loading: props.loading,
  lines: props.lines,
  avatar: props.avatar,
})
const state = shallowRef(controller.getState())
const unsubscribe = controller.subscribe(() => (state.value = controller.getState()))
const root = useTemplateRef<HTMLElement>('root')

watch(() => props.loading, (value) => controller.setLoading(value))
watch(() => props.lines, (value) => controller.setLines(value))
watch(() => props.avatar, (value) => controller.setAvatar(value))
onMounted(() => controller.mount(root.value!))
onBeforeUnmount(() => {
  unsubscribe()
  controller.destroy()
})
</script>

<template>
  <div data-slot="skeleton-block" ref="root" :aria-busy="state.loading ? 'true' : 'false'">
    <template v-if="state.loading">
      <div data-slot="skeleton-placeholder" aria-hidden="true">
        <span v-if="state.avatar" data-slot="skeleton" data-shape="circle"></span>
        <div data-slot="skeleton-lines">
          <span v-for="bar in state.bars" :key="bar.id" data-slot="skeleton" :style="{ '--skeleton-width': bar.width }"></span>
        </div>
      </div>
    </template>
    <template v-else>
      <div data-slot="skeleton-content">
        <slot>

        </slot>
      </div>
    </template>
  </div>
</template>
