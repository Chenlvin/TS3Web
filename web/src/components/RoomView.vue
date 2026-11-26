<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useSessionStore } from "../stores/session";
import { hideDragValue, showDragValue } from "../drag-value";
import { channelDisplayName } from "../channel-name";
import AllUsers from "./AllUsers.vue";
import ChannelTree from "./ChannelTree.vue";
import ChatPanel from "./ChatPanel.vue";
import ControlBar from "./ControlBar.vue";
import SettingsPanel from "./SettingsPanel.vue";
import WelcomeDialog from "./WelcomeDialog.vue";

const store = useSessionStore();
const settingsOpen = ref(false);
const chatOpen = ref(true);
const bannerFailed = ref(false);
const serverIconFailed = ref(false);

const channelLabel = computed(() =>
  store.currentChannel ? channelDisplayName(store.currentChannel.name) : "未加入频道",
);
const bannerUrl = computed(() => store.serverPresentation.bannerUrl ?? "");

const CHANNELS_WIDTH_KEY = "ts3web.ui.channelsWidth";
const MEMBERS_WIDTH_KEY = "ts3web.ui.membersWidth";

function clampWidth(value: number, min: number, max: number): number {
  return Math.min(Math.max(min, value), Math.max(min, max));
}

function readWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const stored = Number(localStorage.getItem(key));
    return clampWidth(Number.isFinite(stored) && stored > 0 ? stored : fallback, min, max);
  } catch {
    return fallback;
  }
}

const channelsWidth = ref(readWidth(CHANNELS_WIDTH_KEY, 300, 220, 560));
const membersWidth = ref(readWidth(MEMBERS_WIDTH_KEY, 240, 180, 400));
const resizing = ref<"channels" | "members" | null>(null);

/** 可拖动面板分隔线，宽度按浏览器保存。 */
let lastTapAt = 0;
let lastTapX = 0;

function beginResize(kind: "channels" | "members", event: PointerEvent): void {
  if (event.button !== 0) return;
  // 双击或连续轻触两次可重置宽度。
  // 拖动后浏览器未必触发 dblclick，因此自行检测。
  const now = performance.now();
  if (now - lastTapAt < 350 && Math.abs(event.clientX - lastTapX) < 8) {
    lastTapAt = 0;
    resetWidths();
    return;
  }
  lastTapAt = now;
  lastTapX = event.clientX;
  resizing.value = kind;
  const startX = event.clientX;
  const startChannels = channelsWidth.value;
  const startMembers = membersWidth.value;
  const room = window.innerWidth;

  const widthPercent = (width: number): string => `${Math.round((width / room) * 100)}%`;
  showDragValue(
    widthPercent(kind === "channels" ? startChannels : startMembers),
    event.clientX,
    event.clientY - 14,
  );

  const move = (moveEvent: PointerEvent): void => {
    const delta = moveEvent.clientX - startX;
    if (kind === "channels") {
      channelsWidth.value = clampWidth(startChannels + delta, 220, Math.min(560, room - membersWidth.value - 420));
      showDragValue(widthPercent(channelsWidth.value), moveEvent.clientX, moveEvent.clientY - 14);
    } else {
      membersWidth.value = clampWidth(startMembers - delta, 180, Math.min(400, room - channelsWidth.value - 420));
      showDragValue(widthPercent(membersWidth.value), moveEvent.clientX, moveEvent.clientY - 14);
    }
  };

  const finish = (): void => {
    resizing.value = null;
    hideDragValue();
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    try {
      localStorage.setItem(
        kind === "channels" ? CHANNELS_WIDTH_KEY : MEMBERS_WIDTH_KEY,
        String(kind === "channels" ? channelsWidth.value : membersWidth.value),
      );
    } catch {
      // 隐私模式下无法保存宽度。
    }
  };

  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", finish);
  window.addEventListener("pointercancel", finish);
}

function resetWidths(): void {
  channelsWidth.value = 300;
  membersWidth.value = 240;
  try {
    localStorage.removeItem(CHANNELS_WIDTH_KEY);
    localStorage.removeItem(MEMBERS_WIDTH_KEY);
  } catch {
    // 保存失败时仍使用默认值。
  }
}

watch(bannerUrl, () => {
  bannerFailed.value = false;
});
watch(
  () => store.serverIconUrl,
  () => {
    serverIconFailed.value = false;
  },
);

function toggleChat(): void {
  chatOpen.value = !chatOpen.value;
  store.setChatVisible(chatOpen.value);
}

// 手机上在频道成员列表和聊天之间切换显示。
// 首次进入时先显示频道树。
const isMobile = ref(false);
function syncViewport(): void {
  const mobile = window.innerWidth <= 960;
  if (mobile === isMobile.value) return;
  isMobile.value = mobile;
  chatOpen.value = !mobile;
  store.setChatVisible(chatOpen.value);
}

// 手机上从成员列表发起私聊时自动打开聊天面板。
watch(
  () => store.dmRequest,
  () => {
    chatOpen.value = true;
    store.setChatVisible(true);
  },
);

onMounted(() => {
  isMobile.value = window.innerWidth <= 960;
  chatOpen.value = !isMobile.value;
  store.setChatVisible(chatOpen.value);
  window.addEventListener("resize", syncViewport);
});

onBeforeUnmount(() => window.removeEventListener("resize", syncViewport));
</script>

<template>
  <div class="room" :class="{ 'chat-open': chatOpen }">
    <div class="head-area">
      <header class="topbar">
        <div class="brand">
          <img
            v-if="store.serverIconUrl && !serverIconFailed"
            class="server-icon"
            :src="store.serverIconUrl"
            alt=""
            @error="serverIconFailed = true"
          />
          <div class="titles">
            <span class="product">TeamSpeak Web</span>
            <span class="context">
              <span class="label">当前频道</span>
              <span class="channel">{{ channelLabel }}</span>
            </span>
          </div>
        </div>

        <div class="right">
          <span class="self">{{ store.nickname }}</span>
          <span v-if="store.pingMs !== null" class="badge" :class="{ warn: store.pingMs > 250 }">
            {{ store.pingMs }} ms
          </span>
        </div>
      </header>

      <div v-if="bannerUrl && !bannerFailed" class="banner">
        <img :src="bannerUrl" alt="" @error="bannerFailed = true" />
      </div>
    </div>

    <div
      class="body"
      :class="{ resizing: resizing !== null }"
      :style="{ '--channels-w': `${channelsWidth}px`, '--members-w': `${membersWidth}px` }"
    >
      <aside class="channels">
        <ChannelTree />
      </aside>

      <div
        class="splitter"
        :class="{ active: resizing === 'channels' }"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整频道列表宽度"
        tabindex="0"
        @pointerdown="beginResize('channels', $event)"
        @dblclick="resetWidths"
        @keydown.left.prevent="channelsWidth = clampWidth(channelsWidth - 16, 220, 560)"
        @keydown.right.prevent="channelsWidth = clampWidth(channelsWidth + 16, 220, 560)"
      />

      <ChatPanel class="chat-pane" />

      <div
        class="splitter"
        :class="{ active: resizing === 'members' }"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整成员列表宽度"
        tabindex="0"
        @pointerdown="beginResize('members', $event)"
        @dblclick="resetWidths"
        @keydown.left.prevent="membersWidth = clampWidth(membersWidth + 16, 180, 400)"
        @keydown.right.prevent="membersWidth = clampWidth(membersWidth - 16, 180, 400)"
      />

      <aside class="members">
        <AllUsers />
      </aside>
    </div>

    <ControlBar @settings="settingsOpen = true" @chat="toggleChat" />
    <SettingsPanel :open="settingsOpen" @close="settingsOpen = false" />
    <WelcomeDialog />
  </div>
</template>

<style scoped>
.room {
  height: 100%;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr) auto;
  background: var(--bg-elev);
  overflow: hidden;
}

/* 顶栏 */

.head-area {
  background: var(--bg-elev);
  border-bottom: 1px solid var(--border);
}

.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 7px 16px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.titles {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.server-icon {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  object-fit: cover;
  flex: none;
}

.product {
  font-size: 15px;
  line-height: 1.3;
  font-weight: 600;
  color: var(--text);
  white-space: nowrap;
}

.context {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  font-size: 12px;
  line-height: 1.3;
  color: var(--muted-2);
}

.label {
  white-space: nowrap;
  color: var(--muted-3);
}

.channel {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-weight: 500;
}

.right {
  display: flex;
  align-items: center;
  gap: 10px;
}

.self {
  font-size: 13px;
  color: var(--muted-2);
}

.badge {
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: var(--speaking);
  background: rgba(35, 165, 90, 0.12);
  border-radius: var(--radius-sm);
  padding: 3px 7px;
}

.badge.warn {
  color: #f0b232;
  background: rgba(240, 178, 50, 0.12);
}

.banner {
  margin: 0 16px 12px;
  border-radius: var(--radius);
  overflow: hidden;
  max-height: 120px;
  background: var(--bg-soft);
}

.banner img {
  display: block;
  width: 100%;
  height: 120px;
  object-fit: cover;
}

/* 主体 */

.body {
  display: grid;
  grid-template-columns: var(--channels-w, 300px) 6px minmax(0, 1fr) 6px var(--members-w, 240px);
  min-height: 0;
}

.splitter {
  position: relative;
  cursor: col-resize;
  background: transparent;
  touch-action: none;
}

.splitter::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 2px;
  width: 2px;
  border-radius: 1px;
  background: transparent;
  transition: background 0.12s ease;
}

.splitter:hover::after,
.splitter:focus-visible::after,
.splitter.active::after {
  background: var(--accent);
}

.body.resizing {
  user-select: none;
  cursor: col-resize;
}

.channels {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg-soft);
  border-right: 1px solid var(--border);
}

.chat-pane {
  min-height: 0;
  background: var(--bg-elev);
}

.members {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg-soft);
  border-left: 1px solid var(--border);
}

@media (max-width: 1180px) {
  .body {
    grid-template-columns:
      min(var(--channels-w, 300px), 252px) 6px minmax(0, 1fr) 6px min(var(--members-w, 240px), 210px);
  }
}

@media (max-width: 960px) {
  .body {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) auto;
  }

  .splitter {
    display: none;
  }

  .channels {
    border-right: none;
  }

  .members {
    border-left: none;
    border-top: 1px solid var(--border);
    max-height: 46vh;
  }

  .chat-pane {
    display: none;
    background: var(--bg-elev);
  }

  .chat-open .chat-pane {
    display: flex;
  }

  .chat-open .channels,
  .chat-open .members {
    display: none;
  }

  .chat-open .body {
    grid-template-rows: minmax(0, 1fr);
  }

  .right .self {
    display: none;
  }

  .banner {
    margin: 0 12px 10px;
  }

  .banner,
  .banner img {
    height: 88px;
    max-height: 88px;
  }
}
</style>
