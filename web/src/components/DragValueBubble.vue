<script setup lang="ts">
import { dragValue } from "../drag-value";
</script>

<template>
  <div
    v-if="dragValue"
    class="drag-bubble"
    :style="{ left: `${dragValue.x}px`, top: `${dragValue.y}px` }"
  >
    {{ dragValue.text }}
  </div>
</template>

<style scoped>
.drag-bubble {
  position: fixed;
  transform: translate(-50%, -100%);
  padding: 4px 9px;
  border-radius: 6px;
  background: #111214;
  border: 1px solid rgba(88, 101, 242, 0.55);
  color: var(--text);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
  z-index: 95;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
}
</style>
