<script setup lang="ts">
// Generated from registry/native-select/native-select.spec.mjs: edit the spec, then run `pnpm generate`.
// The platform's own select, styled to match: best for forms and phones.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { createNativeSelect, type SelectOption } from '@uispace/core/native-select'

const props = defineProps<{ options: SelectOption[]; value?: string; placeholder?: string }>()
const emit = defineEmits<{ valueChange: [event: { value: string }] }>()

const controller = createNativeSelect({
  options: props.options,
  value: props.value,
  placeholder: props.placeholder,
  onChange: (event) => emit('valueChange', event),
})
const state = shallowRef(controller.getState())
const unsubscribe = controller.subscribe(() => (state.value = controller.getState()))
const root = useTemplateRef<HTMLElement>('root')

watch(() => props.options, (value) => controller.setItems(value))
watch(() => props.value, (value) => controller.setValue(value))
watch(() => props.placeholder, (value) => controller.setPlaceholder(value))
onMounted(() => controller.mount(root.value!))
onBeforeUnmount(() => {
  unsubscribe()
  controller.destroy()
})
</script>

<template>
  <div data-slot="native-select" ref="root">
    <select data-slot="native-select-field" :aria-label="state.placeholder ?? 'Choose'">
      <option v-if="state.placeholder" value="" disabled>{{ state.placeholder }}</option>
      <option v-for="option in state.options" :key="option.value" :value="option.value" :disabled="option.disabled">{{ option.label }}</option>
    </select>
  </div>
</template>
