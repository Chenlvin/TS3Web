<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useSessionStore } from "../stores/session";
import { beginSliderDrag, endSliderDrag, updateSliderValue } from "../drag-value";
import Icon from "./Icon.vue";

const store = useSessionStore();
const emit = defineEmits<{ settings: []; chat: [] }>();

const now = ref(Date.now());
const confirmingLeave = ref(false);
const confirmingShare = ref(false);
const screen = store.screens.state;
watch(() => screen.local, (current, previous) => {
  if (previous && !current) {
    confirmingShare.value = false;
    if (store.status === "connected") store.showToast("屏幕共享已结束");
  }
}, { flush: "sync" });

function requestLeave(): void {
  confirmingLeave.value = true;
}

function confirmLeave(): void {
  confirmingLeave.value = false;
  store.leave();
}
const ticker = window.setInterval(() => {
  now.value = Date.now();
}, 1_000);
onBeforeUnmount(() => window.clearInterval(ticker));

const elapsed = computed(() => {
  if (!store.joinedAt) return "00:00";
  const total = Math.max(0, Math.floor((now.value - store.joinedAt) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
});

const statusText = computed(() => {
  if (store.deafened) return "已闭麦";
  if (store.micMuted) return "麦克风已静音";
  return store.nativeTransport ? "语音已连接 · WebRTC" : "语音已连接 · 兼容语音";
});

/**
 * 采集端上报 RMS 能量，语音通常在 0.02 至 0.2 之间。
 * 使用分贝曲线映射电平，
 * 低于噪声阈值时保持空白，避免背景声引起抖动。
 */
const meterPercent = computed(() => {
  if (store.micMuted || store.deafened) return 0;
  const level = store.micLevel;
  if (!(level > 0)) return 0;
  const db = 20 * Math.log10(level);
  if (db <= -60) return 0;
  return Math.round(Math.min(100, ((db + 60) / 60) * 100));
});

function onVolume(event: Event): void {
  const input = event.target as HTMLInputElement;
  const value = Number(input.value);
  store.setMasterVolume(value);
  updateSliderValue(input, value);
}

function onMicGain(event: Event): void {
  const input = event.target as HTMLInputElement;
  const value = Number(input.value);
  store.setMicGain(value);
  updateSliderValue(input, value);
}

function onSliderStart(event: PointerEvent): void {
  const input = event.target as HTMLInputElement;
  beginSliderDrag(input);
}
</script>

<template>
  <footer class="bar card">
    <!-- 第一行左侧是输出音量，右侧是设置。 -->
    <div class="bar-row">
      <div class="side">
        <button
          type="button"
          class="round"
          :class="{ danger: store.deafened }"
          :title="store.deafened ? '取消闭麦' : '闭麦（同时静音耳机）'"
          @click="store.toggleDeafen()"
        >
          <Icon :name="store.deafened ? 'headphones-off' : 'headphones'" :size="18" />
        </button>
        <label class="volume" title="耳机音量（0–200%）">
          <input
            type="range"
            min="0"
            max="2"
            step="0.05"
            :value="store.masterVolume"
            aria-label="耳机音量"
            @input="onVolume" @pointerdown="onSliderStart" @pointerup="endSliderDrag" @pointercancel="endSliderDrag" @change="endSliderDrag"
          />
        </label>
        <span class="status">
          <span class="dot" :class="{ off: store.micMuted || store.deafened }" />
          <span class="state">{{ statusText }}</span>
          <span class="sep">·</span>
          <span class="time">{{ elapsed }}</span>
        </span>
      </div>
      <div class="side right">
        <button type="button" class="round ghost chat-toggle" title="文字消息" @click="emit('chat')">
          <Icon name="chat" :size="18" />
          <span v-if="store.unread > 0" class="unread" aria-label="有未读消息" />
        </button>
        <button
          type="button"
          class="settings stream-toggle"
          title="屏幕共享"
          @click="confirmingShare = true"
        >
          <Icon name="screen" :size="16" />
          <span class="settings-text">{{ screen.local ? '共享中 · '+screen.viewers : screen.watching ? '观看中' : screen.items.length ? '观看共享 · '+screen.items.length : '共享屏幕' }}</span>
        </button>
        <button type="button" class="settings side-btn" title="音频设置" @click="emit('settings')">
          <Icon name="settings" :size="16" />
          <span class="settings-text">设置</span>
        </button>
      </div>
    </div>

    <!-- 第二行左侧是麦克风音量，右侧是离开按钮。 -->
    <div class="bar-row">
      <div class="side">
        <button
          type="button"
          class="round"
          :class="{ danger: store.micMuted }"
          :title="store.micMuted ? '取消静音' : '静音麦克风'"
          @click="store.toggleMic()"
        >
          <Icon :name="store.micMuted ? 'mic-off' : 'mic'" :size="18" />
        </button>
        <label class="mic-volume" title="麦克风音量（0–200%）">
          <input
            type="range"
            min="0"
            max="2"
            step="0.05"
            :value="store.micGain"
            aria-label="麦克风音量"
            @input="onMicGain" @pointerdown="onSliderStart" @pointerup="endSliderDrag" @pointercancel="endSliderDrag" @change="endSliderDrag"
          />
        </label>
        <span
          v-if="store.speakBlocked"
          class="no-talk"
          role="status"
          :title="`当前频道需要 ${store.neededTalkPowerLabel} 点发言权限（Talk Power），你当前是 ${store.talkPowerLabel}`"
        >
          <span class="no-talk-text">无发言权限</span>
        </span>
        <span
          v-else
          class="mic-meter"
          :class="{ off: store.micMuted || store.deafened }"
          :title="`麦克风电平 ${meterPercent}%`"
          role="meter"
          aria-label="麦克风电平"
          :aria-valuenow="meterPercent"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <span class="mic-meter-fill" :style="{ width: `${meterPercent}%` }" />
        </span>

      </div>
      <div class="side right">
        <button type="button" class="leave side-btn" @click="requestLeave">
          <Icon name="logout" :size="15" />
          <span class="leave-text">离开</span>
        </button>
      </div>
    </div>
  </footer>

  <Teleport to="body">
    <div v-if="confirmingShare" class="overlay" @click.self="confirmingShare = false" @keydown.esc="confirmingShare = false">
      <section class="dialog card share-dialog" :class="{ viewing: screen.video || screen.local }" role="dialog" aria-modal="true" aria-label="共享屏幕确认">
        <h2 class="share-title">共享屏幕 <span>连接模式 · P2P</span></h2>
        <p v-if="!screen.supported" class="hint">当前服务器未启用 TS6 点对点共享</p>
        <template v-else>
          <p class="hint">同频道成员可直接观看，切换频道会停止共享。</p>
          <p v-if="screen.video" class="hint">默认静音，可在播放器中开启声音。</p>
          <video v-if="screen.video" :srcObject="screen.video" autoplay muted playsinline controls style="width:100%;max-height:55vh;background:black" />
          <video v-else-if="screen.local" :srcObject="screen.local" autoplay muted playsinline style="width:100%;max-height:35vh" />
          <button v-if="screen.watching" class="btn-danger" @click="store.screens.close('watch',true)">{{ screen.video ? '停止观看' : '等待连接 · 取消观看' }}</button>
          <section v-else-if="screen.items.length" class="streams">
            <h3>频道内正在共享 <span>{{ screen.items.length }}</span></h3>
            <button v-for="item in screen.items" :key="item.id" class="stream-row" type="button"
              :aria-label="'观看 ' + item.name + ' 的共享'" @click="store.screens.watchStream(item.id)">
              <span class="stream-symbol"><Icon name="screen" :size="21" /></span>
              <strong :title="item.name">{{ item.name }}</strong>
              <span class="watch-action">观看</span>
            </button>
          </section>
          <fieldset v-if="!screen.local" class="share-options" :disabled="screen.picking">
            <label>观众人数限制（0 不限制）
              <input v-model.number="screen.viewerLimit" type="number" min="0" max="65535" step="1" required />
            </label>
            <label>清晰度
              <select v-model="screen.height">
                <option v-for="h in [720,1080]" :key="h" :value="h">{{ h }}p</option>
              </select>
            </label>
            <label>音频比特率
              <select v-model="screen.audioKbps">
                <option v-for="rate in [96,128,192,256]" :key="rate" :value="rate">{{ rate }} kbps</option>
              </select>
            </label>
            <label>帧率
              <select v-model="screen.fps">
                <option v-for="fps in [30,60]" :key="fps" :value="fps">{{ fps }} FPS</option>
              </select>
            </label>
          </fieldset>
        </template>
        <div class="dialog-actions">
          <button type="button" class="btn-ghost" @click="confirmingShare = false">收起</button>
          <button v-if="screen.local" class="btn-danger" @click="store.screens.close('publish',true)">停止共享 · {{ screen.live ? screen.viewers+' 人观看' : '发布中' }}</button>
          <button v-else-if="screen.supported" class="btn btn-primary" :disabled="screen.picking" @click="store.screens.start()">发起共享</button>
        </div>
      </section>
    </div>
    <div v-if="confirmingLeave" class="overlay" @click.self="confirmingLeave = false">
      <section class="dialog card" role="dialog" aria-modal="true" aria-label="确认离开服务器">
        <h2>离开服务器？</h2>
        <p class="hint">离开后会断开语音。</p>
        <div class="dialog-actions">
          <button type="button" class="btn-ghost" @click="confirmingLeave = false">取消</button>
          <button type="button" class="btn-danger" @click="confirmLeave">离开</button>
        </div>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.bar {
  display: flex;
  flex-direction: column;  gap: 2px;
  padding: 6px 20px 6px 12px;
  background: #232428;
  border-top: 1px solid var(--border);
}

.bar-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 36px;
}

.side {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.side.right {
  flex: none;
}

.round {
  position: relative;
  width: 34px;
  height: 34px;
  border-radius: var(--radius-sm);
  display: grid;
  place-items: center;
  background: transparent;
  color: var(--muted);
  flex: none;
  transition: background 0.15s ease, color 0.15s ease;
}

.round:hover {
  background: var(--bg-hover);
  color: var(--text-normal);
}

.round.danger {
  background: rgba(218, 55, 60, 0.12);
  color: #f23f43;
}

.round.danger:hover {
  background: rgba(218, 55, 60, 0.2);
}

.round.ghost {
  background: transparent;
}

/* 按钮沿用离开按钮的实底样式，使用中性色。 */
.settings {
  position: relative;
  height: 30px;
  padding: 0 11px;
  border-radius: var(--radius-sm);
  background: #4e5058;
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  transition: background 0.15s ease;
}

/* 设置和离开按钮占用相同宽度，使两行右边缘对齐。 */
.side-btn {
  min-width: 84px;
  justify-content: center;
}

.settings:hover {
  background: #5d6069;
}

.settings:active {
  background: #42454c;
}

.unread {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--danger);
  box-shadow: 0 0 0 2px var(--bg-elev-3);
}

/* 两个滑块等长，使两行垂直对齐。 */
.volume,
.mic-volume {
  display: flex;
  align-items: center;
  width: min(27vw, 195px);
  flex: 0 1 auto;
  min-width: 0;
}

.mic-meter {
  position: relative;
  width: 96px;
  height: 6px;
  border-radius: 999px;
  background: var(--bg-elev-3);
  overflow: hidden;
  flex: none;
}

.mic-meter-fill {
  position: absolute;
  inset: 0 auto 0 0;
  border-radius: inherit;
  background: linear-gradient(90deg, var(--speaking), #f0b232);
  transition: width 80ms linear;
}

.mic-meter.off .mic-meter-fill {
  background: var(--muted-3);
}

.volume input,
.mic-volume input {
  width: 100%;
  min-width: 80px;
  accent-color: var(--accent);
}

.no-talk {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  height: 26px;
  padding: 0 9px;
  border-radius: var(--radius-sm);
  background: rgba(240, 178, 50, 0.14);
  color: #f0b232;
  font-size: 11.5px;
  font-weight: 600;
  white-space: nowrap;
  flex: none;
}

.status {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  color: var(--muted-2);
  min-width: 0;
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--speaking);
  flex: none;
}

.dot.off {
  background: #f0b232;
}

.state {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sep {
  color: var(--muted-3);
}

.time {
  font-variant-numeric: tabular-nums;
  color: var(--muted-3);
}

.leave {
  height: 30px;
  padding: 0 12px;
  border-radius: var(--radius-sm);
  background: var(--danger);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  transition: background 0.15s ease;
}

.leave:hover {
  background: #c62f33;
}

.leave:active {
  background: #b02a2e;
}

/* 在聊天独立显示的移动布局下才需要切换按钮。 */
@media (min-width: 961px) {
  .chat-toggle {
    display: none;
  }
}

@media (max-width: 700px) {
  .status .state,
  .status .sep,
  .status .time {
    display: none;
  }

  .volume,
  .mic-volume {
    width: min(30vw, 195px);
  }

  .mic-meter {
    width: 72px;
  }
}

@media (max-width: 520px) {
  .leave-text {
    display: none;
  }

  .leave {
    padding: 0 8px;
  }

  .settings-text {
    display: none;
  }

  .settings {
    padding: 0 8px;
  }

  /* 视口窄于 520 像素时只显示图标，两端按钮等宽。 */
  .side-btn {
    min-width: 34px;
    padding: 0;
    justify-content: center;
  }

  .volume,
  .mic-volume {
    width: min(34vw, 195px);
  }

  .mic-meter {
    width: 60px;
  }

  .no-talk {
    display: inline-flex;
  }
}

/* 离开确认 */

.overlay {
  position: fixed;
  inset: 0;
  z-index: 86;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(0, 0, 0, 0.7);
}

.dialog {
  width: min(360px, 100%);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  border-radius: var(--radius);
  box-shadow: var(--shadow);
}

.share-dialog {
  width: min(480px, 94vw);
  max-height: 90dvh;
  overflow: auto;
}
.share-title { display:flex; align-items:center; justify-content:space-between; }
.share-title span { font-size:12px; font-weight:500; color:#65e0af; }
.share-options {
  display:grid;
  grid-template-columns:repeat(2,minmax(0,1fr));
  gap:14px;
  margin:0;
  padding:14px 0 0;
  min-width:0;
  border:0;
  border-top:1px solid var(--bg-elev-3);
}
.share-options label { display:grid; gap:6px; align-content:end; color:var(--text-normal); font-size:13px; }
.share-options input, .share-options select {
  width:100%;
  min-width:0;
  height:36px;
  padding:0 10px;
  border:1px solid var(--bg-elev-3);
  border-radius:6px;
  background:var(--bg);
  color:var(--text);
  font-size:14px;
}
.share-options input:invalid { border-color:var(--danger); }
.share-dialog.viewing { width: min(760px, 94vw); }
.share-dialog .dialog-actions > button {
  flex: 1 1 0;
  min-width: 0;
  height: 38px;
  padding: 0 6px;
  font-size: 14px;
  font-weight: 600;
  border-radius: 6px;
}
.streams { display: grid; gap: 8px; min-width: 0; }
.streams h3 { margin: 4px 0; font-size: 14px; }
.streams h3 span { color: #65e0af; margin-left: 4px; }
.stream-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-width: 0;
  padding: 12px;
  border: 1px solid #478474;
  border-radius: 9px;
  background: #263d39;
  color: var(--text);
}
.stream-row:hover, .stream-row:focus-visible { background: #30504a; border-color: #65e0af; }
.stream-symbol { display: inline-flex; color: #65e0af; flex: none; }
.stream-row strong { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font-size: 15px; }
.watch-action {
  flex: none;
  margin-left: auto;
  padding: 6px 16px;
  background: #65e0af;
  color: #12352c;
  font-weight: 700;
  border-radius: 6px;
}
.dialog h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
}

.dialog .hint {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--muted-2);
}

.dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 4px;
}

.btn-ghost,
.btn-danger {
  height: 32px;
  min-width: 76px;
  padding: 0 14px;
  border-radius: var(--radius-sm);
  font-size: 13px;
  font-weight: 600;
}

.btn-ghost {
  background: var(--bg-elev-3);
  color: var(--text-normal);
}

.btn-ghost:hover {
  background: var(--bg-elev-2);
}

.btn-danger {
  background: var(--danger);
  color: #fff;
}

.btn-danger:hover {
  background: #c62f33;
}
</style>
