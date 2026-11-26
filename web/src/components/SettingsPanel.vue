<script setup lang="ts">
import { onMounted } from "vue";
import { beginSliderDrag, endSliderDrag, updateSliderValue } from "../drag-value";
import { useSessionStore } from "../stores/session";
import Icon from "./Icon.vue";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();
const store = useSessionStore();

onMounted(() => {
  void store.refreshDevices();
});

function close(): void {
  emit("close");
}

async function onMicDevice(event: Event): Promise<void> {
  await store.selectMicDevice((event.target as HTMLSelectElement).value);
}

async function onOutputDevice(event: Event): Promise<void> {
  await store.selectOutputDevice((event.target as HTMLSelectElement).value);
}

function onMasterVolume(event: Event): void {
  const input = event.target as HTMLInputElement;
  const value = Number(input.value);
  store.setMasterVolume(value);
  updateSliderValue(input, value);
}

function onSliderStart(event: PointerEvent): void {
  const input = event.target as HTMLInputElement;
  beginSliderDrag(input);
}

async function onDenoise(event: Event): Promise<void> {
  await store.setDenoise((event.target as HTMLInputElement).checked);
}
</script>

<template>
  <Teleport to="body">
    <div v-if="props.open" class="overlay" @click.self="close">
      <section class="dialog card" role="dialog" aria-modal="true" aria-label="音频设置">
        <header>
          <h2>音频设置</h2>
          <button type="button" class="close" aria-label="关闭" @click="close">
            <Icon name="close" :size="16" />
          </button>
        </header>

        <label class="field">
          <span>麦克风</span>
          <select :value="store.micDeviceId" @change="onMicDevice">
            <option value="">系统默认</option>
            <option v-for="device in store.inputDevices" :key="device.deviceId" :value="device.deviceId">
              {{ device.label || `麦克风 ${device.deviceId.slice(0, 6)}` }}
            </option>
          </select>
        </label>

        <label class="field">
          <span>扬声器 / 耳机</span>
          <select :value="store.outputDeviceId" @change="onOutputDevice">
            <option value="">系统默认</option>
            <option v-for="device in store.outputDevices" :key="device.deviceId" :value="device.deviceId">
              {{ device.label || `输出设备 ${device.deviceId.slice(0, 6)}` }}
            </option>
          </select>
        </label>

        <label class="field">
          <span>总音量 · {{ Math.round(store.masterVolume * 100) }}%</span>
          <input
            type="range"
            min="0"
            max="2"
            step="0.05"
            :value="store.masterVolume"
            @input="onMasterVolume"
            @pointerdown="onSliderStart"
            @pointerup="endSliderDrag"
            @pointercancel="endSliderDrag"
            @change="endSliderDrag"
          />
        </label>

        <label class="switch">
          <span class="switch-text">
            <span class="switch-title">AI 降噪（RNNoise）</span>
            <span class="switch-hint">抑制键盘、风扇、空调等背景噪声；关闭则用浏览器自带降噪。</span>
          </span>
          <input type="checkbox" :checked="store.denoise" aria-label="AI 降噪" @change="onDenoise" />
        </label>

        <div class="row">
          <button type="button" class="btn btn-ghost" @click="store.refreshDevices()">刷新设备列表</button>
          <button type="button" class="btn btn-primary" @click="close">完成</button>
        </div>

        <p class="note">
          设备名称需要在浏览器授权麦克风后才会显示。切换输出设备依赖浏览器的 <code>setSinkId</code> 支持（Chrome /
          Edge 可用）。
        </p>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.7);
  display: grid;
  place-items: center;
  z-index: 85;
  padding: 20px;
}

.dialog {
  width: min(460px, 100%);
  max-height: min(86vh, 720px);
  overflow-y: auto;
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  border-radius: var(--radius);
  background: var(--bg-elev);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
}

header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  color: var(--text);
}

.close {
  width: 28px;
  height: 28px;
  border-radius: var(--radius-sm);
  display: grid;
  place-items: center;
  color: var(--muted-2);
}

.close:hover {
  background: var(--bg-elev-2);
  color: var(--text);
}

input[type="range"] {
  accent-color: var(--accent);
  height: 24px;
}

.row {
  display: flex;
  justify-content: space-between;
  gap: 10px;
}

.switch {
  display: flex;
  align-items: flex-start;
  gap: 14px;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  background: var(--bg);
  cursor: pointer;
}

.switch-text {
  display: flex;
  flex-direction: column;
  gap: 3px;
  flex: 1;
}

.switch-title {
  font-size: 14px;
  font-weight: 500;
  color: var(--text);
}

.switch-hint {
  font-size: 12px;
  line-height: 1.5;
  color: var(--muted-2);
}

.switch input {
  width: 18px;
  height: 18px;
  margin-top: 2px;
  accent-color: var(--accent);
  flex: none;
}

.note {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--muted-3);
}

.note code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  color: var(--accent-2);
}
</style>
