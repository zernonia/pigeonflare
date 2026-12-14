<script setup lang="ts">
// A table-shaped loading state: the theme's table with uispace skeleton bars in each cell.
withDefaults(defineProps<{ columns: string[]; rows?: number; widths?: string[] }>(), { rows: 6 });
</script>

<template>
  <div class="pf-table" aria-busy="true">
    <table data-slot="table">
      <thead><tr><th v-for="c in columns" :key="c" scope="col">{{ c }}</th></tr></thead>
      <tbody>
        <tr v-for="r in rows" :key="r">
          <td v-for="(c, i) in columns" :key="c"><span data-slot="skeleton" class="pf-bar" :style="{ width: widths?.[i] ?? `${55 + ((r * 7 + i * 13) % 40)}%` }"></span></td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
