<script setup lang="ts">
// Generated from registry/badge/badge.spec.mjs: edit the spec, then run `pnpm generate`.
// A small label for status, counts and tags.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { createBadge, type BadgeVariant } from '@uispace/core/badge'

const props = defineProps<{ variant?: BadgeVariant }>()
defineSlots<{ default?(props: {  }): unknown }>()

const controller = createBadge({
  variant: props.variant,
})
const state = shallowRef(controller.getState())
const unsubscribe = controller.subscribe(() => (state.value = controller.getState()))
const root = useTemplateRef<HTMLElement>('root')

watch(() => props.variant, (value) => controller.setVariant(value))
onMounted(() => controller.mount(root.value!))
onBeforeUnmount(() => {
  unsubscribe()
  controller.destroy()
})
</script>

<template>
  <span data-slot="badge" ref="root" :data-variant="state.variant ?? 'default'">
    <slot>

    </slot>
  </span>
</template>
