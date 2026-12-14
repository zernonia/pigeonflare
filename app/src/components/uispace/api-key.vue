<script setup lang="ts">
// Generated from registry/api-key/api-key.spec.mjs: edit the spec, then run `pnpm generate`.
// An API key field: masked until revealed, copied with a tick, and rolled into a new key whose characters scramble into place.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { createApiKey } from '@uispace/core/api-key'

const props = defineProps<{ value: string; name?: string; created?: string; keyPrefix?: string }>()
const emit = defineEmits<{ rotate: [event: { value: string }]; copy: [event: { value: string }] }>()

const controller = createApiKey({
  value: props.value,
  name: props.name,
  created: props.created,
  keyPrefix: props.keyPrefix,
  onRotate: (event) => emit('rotate', event),
  onCopy: (event) => emit('copy', event),
})
const state = shallowRef(controller.getState())
const unsubscribe = controller.subscribe(() => (state.value = controller.getState()))
const root = useTemplateRef<HTMLElement>('root')

watch(() => props.value, (value) => controller.setValue(value))
watch(() => props.name, (value) => controller.setName(value))
watch(() => props.created, (value) => controller.setCreated(value))
watch(() => props.keyPrefix, (value) => controller.setKeyPrefix(value))
onMounted(() => controller.mount(root.value!))
onBeforeUnmount(() => {
  unsubscribe()
  controller.destroy()
})
</script>

<template>
  <div data-slot="api-key" ref="root" :data-rolling="state.rolling ? '' : undefined">
    <div data-slot="api-key-head">
      <b>{{ state.name }}</b>
      <small v-if="state.created">{{ state.created }}</small>
    </div>
    <div data-slot="api-key-field">
      <code data-slot="api-key-value" :data-shown="state.shown ? '' : undefined">{{ state.display }}</code>
      <button type="button" data-slot="api-key-reveal" :aria-label="state.toggle" :aria-pressed="state.shown ? 'true' : 'false'" @click="controller.reveal()"></button>
      <button type="button" data-slot="api-key-copy" :data-copied="state.copied ? '' : undefined" @click="controller.copy()"><span aria-live="polite">{{ state.copyLabel }}</span></button>
    </div>
    <button type="button" data-slot="api-key-rotate" @click="controller.rotate()">Roll a new key</button>
  </div>
</template>
