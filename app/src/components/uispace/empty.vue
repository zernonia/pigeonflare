<script setup lang="ts">
// Generated from registry/empty/empty.spec.mjs: edit the spec, then run `pnpm generate`.
// The state shown when there is nothing yet: an icon, a title, a line and actions.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef } from 'vue'
import { createEmpty } from '@uispace/core/empty'

const props = defineProps<{  }>()
defineSlots<{ icon?(props: {  }): unknown; title?(props: {  }): unknown; default?(props: {  }): unknown; actions?(props: {  }): unknown }>()

const controller = createEmpty({
})
const state = shallowRef(controller.getState())
const unsubscribe = controller.subscribe(() => (state.value = controller.getState()))
const root = useTemplateRef<HTMLElement>('root')

onMounted(() => controller.mount(root.value!))
onBeforeUnmount(() => {
  unsubscribe()
  controller.destroy()
})
</script>

<template>
  <div data-slot="empty" ref="root">
    <div data-slot="empty-media" aria-hidden="true">
      <slot name="icon">

      </slot>
    </div>
    <div data-slot="empty-title">
      <slot name="title">

      </slot>
    </div>
    <div data-slot="empty-description">
      <slot>

      </slot>
    </div>
    <div data-slot="empty-actions">
      <slot name="actions">

      </slot>
    </div>
  </div>
</template>
