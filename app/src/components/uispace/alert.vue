<script setup lang="ts">
// Generated from registry/alert/alert.spec.mjs: edit the spec, then run `pnpm generate`.
// A callout with an optional icon, a title and a description, in five tones.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { createAlert, type AlertVariant } from '@uispace/core/alert'

const props = defineProps<{ variant?: AlertVariant }>()
defineSlots<{ icon?(props: {  }): unknown; title?(props: {  }): unknown; default?(props: {  }): unknown }>()

const controller = createAlert({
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
  <div role="alert" data-slot="alert" ref="root" :data-variant="state.variant ?? 'default'">
    <span data-slot="alert-icon" aria-hidden="true">
      <slot name="icon">

      </slot>
    </span>
    <div data-slot="alert-title">
      <slot name="title">

      </slot>
    </div>
    <div data-slot="alert-description">
      <slot>

      </slot>
    </div>
  </div>
</template>
