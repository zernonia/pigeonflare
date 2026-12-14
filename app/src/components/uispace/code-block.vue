<script setup lang="ts">
// Generated from registry/code-block/code-block.spec.mjs: edit the spec, then run `pnpm generate`.
// Code with a file name, line numbers, highlighted lines and a copy button; long blocks fold with Show more.
import { onBeforeUnmount, onMounted, shallowRef, useTemplateRef, watch } from 'vue'
import { createCodeBlock } from '@uispace/core/code-block'

const props = defineProps<{ code: string; filename?: string; highlight?: string }>()
const emit = defineEmits<{ copied: [event: { code: string }] }>()

const controller = createCodeBlock({
  code: props.code,
  filename: props.filename,
  highlight: props.highlight,
  onCopy: (event) => emit('copied', event),
})
const state = shallowRef(controller.getState())
const unsubscribe = controller.subscribe(() => (state.value = controller.getState()))
const root = useTemplateRef<HTMLElement>('root')

watch(() => props.code, (value) => controller.setCode(value))
watch(() => props.filename, (value) => controller.setFilename(value))
watch(() => props.highlight, (value) => controller.setHighlight(value))
onMounted(() => controller.mount(root.value!))
onBeforeUnmount(() => {
  unsubscribe()
  controller.destroy()
})
</script>

<template>
  <figure data-slot="code-block" ref="root" :data-clipped="state.clipped ? '' : undefined">
    <figcaption data-slot="code-block-head">
      <span data-slot="code-block-name">{{ state.filename }}</span>
      <button type="button" data-slot="code-block-copy" :aria-label="state.copied ? 'Copied' : 'Copy code'" :data-copied="state.copied ? '' : undefined" @click="controller.copy()"><span data-slot="clipboard-icon" aria-hidden="true"></span></button>
    </figcaption>
    <pre data-slot="code-block-pre" tabindex="0">
      <code>
        <span v-for="line in state.lines" :key="line.n" data-slot="code-block-line" :data-marked="line.marked ? '' : undefined">
          <span data-slot="code-block-number" aria-hidden="true">{{ line.n }}</span>
          <span data-slot="code-block-text">{{ line.text }}</span>
        </span>
      </code>
    </pre>
    <button v-if="state.long" type="button" data-slot="code-block-more" @click="controller.toggleExpand()">{{ state.expanded ? 'Show less' : 'Show more' }}</button>
  </figure>
</template>
