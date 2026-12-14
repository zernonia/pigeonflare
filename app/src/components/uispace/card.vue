<script setup lang="ts">
// Generated from registry/card/card.spec.mjs: edit the spec, then run `pnpm generate`.
// A surface with a header (title, description, action), content and a footer.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef } from 'vue'
import { createCard } from '@uispace/core/card'

const props = defineProps<{  }>()
defineSlots<{ title?(props: {  }): unknown; description?(props: {  }): unknown; action?(props: {  }): unknown; default?(props: {  }): unknown; footer?(props: {  }): unknown }>()

const controller = createCard({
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
  <div data-slot="card" ref="root">
    <div data-slot="card-header">
      <div data-slot="card-title">
        <slot name="title">

        </slot>
      </div>
      <div data-slot="card-description">
        <slot name="description">

        </slot>
      </div>
      <div data-slot="card-action">
        <slot name="action">

        </slot>
      </div>
    </div>
    <div data-slot="card-content">
      <slot>

      </slot>
    </div>
    <div data-slot="card-footer">
      <slot name="footer">

      </slot>
    </div>
  </div>
</template>
