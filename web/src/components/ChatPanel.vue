<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import type { ChatMode, MemberInfo } from "../../../shared/protocol";
import { useSessionStore } from "../stores/session";
import Icon from "./Icon.vue";
import MemberAvatar from "./MemberAvatar.vue";

const store = useSessionStore();
// 当前聊天类型保存在状态仓库中，默认显示服务器聊天。
// 组件从仓库读取对应的标签。
const mode = computed<ChatMode>({
  get: () => store.chatMode,
  set: (value) => {
    store.chatMode = value;
    store.markChatRead(value, store.dmPeer);
  },
});
const draft = ref("");
const scroller = ref<HTMLElement | null>(null);

/** 仅列出已有消息或用户主动打开的私聊。 */
const dmPeers = computed<MemberInfo[]>(() => {
  const known = new Map<number, MemberInfo>();
  for (const member of Object.values(store.dmContacts)) {
    if (member.id !== store.selfId) known.set(member.id, member);
  }
  for (const line of store.chat) {
    if (line.mode !== "private" || line.peerId == null || known.has(line.peerId)) continue;
    const member = store.members.find((entry) => entry.id === line.peerId);
    if (member) continue;
    known.set(line.peerId, {
      id: line.peerId,
      nickname: line.fromId === line.peerId ? line.from : `用户 ${line.peerId}`,
      channelId: 0,
      inputMuted: false,
      outputMuted: false,
      isPrioritySpeaker: false,
      talkPower: 0,
    } as MemberInfo);
  }
  return [...known.values()];
});

const dmPeerMember = computed(
  () => dmPeers.value.find((member) => member.id === store.dmPeer) ?? null,
);
const dmPeerName = computed(() => dmPeerMember.value?.nickname ?? "对方");
const dmUnread = computed(() => Object.values(store.unreadDms).reduce((sum, n) => sum + n, 0));

const visible = computed(() => {
  if (mode.value === "private") {
    if (store.dmPeer == null) return [];
    return store.chat.filter((line) => line.mode === "private" && line.peerId === store.dmPeer);
  }
  return store.chat.filter((line) => line.mode === mode.value);
});

onMounted(() => {
  if (store.chatVisible) store.markChatRead(mode.value, store.dmPeer);
  scrollToEnd();
});

watch(
  [() => visible.value.length, mode, () => store.dmPeer],
  () => {
    if (store.chatVisible) store.markChatRead(mode.value, store.dmPeer);
    void nextTick(scrollToEnd);
  },
);

/** 手机上的聊天面板隐藏时保留未读提示，直到面板可见。 */
watch(
  () => store.chatVisible,
  (visibleNow) => {
    if (visibleNow) store.markChatRead(mode.value, store.dmPeer);
  },
);

function scrollToEnd(): void {
  const element = scroller.value;
  if (element) element.scrollTop = element.scrollHeight;
}

function selectPeer(clientId: number): void {
  store.dmPeer = clientId;
  store.markChatRead("private", clientId);
  void nextTick(scrollToEnd);
}

function send(): void {
  const text = draft.value.trim();
  if (text.length === 0) return;
  if (mode.value === "private" && store.dmPeer == null) return;
  store.sendChat(text, mode.value, store.dmPeer ?? undefined);
  draft.value = "";
  store.markChatRead(mode.value, store.dmPeer);
}

function authorOf(line: { fromId: number; from: string }) {
  return (
    store.members.find((member) => member.id === line.fromId) ?? {
      id: line.fromId,
      nickname: line.from,
      channelId: 0,
    }
  );
}

function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
}
</script>

<template>
  <section class="chat">
    <header class="head">
      <div class="tabs">
        <button type="button" class="tab" :class="{ active: mode === 'server' }" @click="mode = 'server'">
          服务器
          <span v-if="store.unreadByMode.server > 0" class="dot" title="有未读消息" />
        </button>
        <button type="button" class="tab" :class="{ active: mode === 'channel' }" @click="mode = 'channel'">
          频道
          <span v-if="store.unreadByMode.channel > 0" class="dot" title="有未读消息" />
        </button>
        <button type="button" class="tab" :class="{ active: mode === 'private' }" @click="mode = 'private'">
          私聊
          <span v-if="dmUnread > 0" class="dot" title="有未读私聊" />
        </button>
      </div>
      <span class="count">{{ mode === "private" && store.dmPeer != null ? dmPeerName : `${visible.length} 条` }}</span>
    </header>

    <div v-if="mode === 'private'" class="peers">
      <button
        v-for="peer in dmPeers"
        :key="peer.id"
        type="button"
        class="peer"
        :class="{ active: peer.id === store.dmPeer }"
        :title="`与 ${peer.nickname} 私聊`"
        @click="selectPeer(peer.id)"
      >
        <MemberAvatar :member="peer" :size="20" />
        <span class="peer-name">{{ peer.nickname }}</span>
        <span v-if="store.unreadDms[peer.id]" class="dot" :aria-label="`${peer.nickname} 有未读私聊`" />
      </button>
      <span v-if="dmPeers.length === 0" class="peers-empty">暂无私聊，可从成员列表发起</span>
    </div>

    <div ref="scroller" class="log">
      <p v-if="mode === 'private' && store.dmPeer == null" class="empty">
        <span class="empty-title">选择一位用户开始私聊</span>
        <span class="empty-hint">点上方头像即可；对方在原生 TeamSpeak 客户端里也能收到。</span>
      </p>
      <p v-else-if="visible.length === 0" class="empty">
        <span class="empty-title">{{
          mode === "server" ? "这里还没有消息" : mode === "channel" ? "这个频道还没有消息" : `和 ${dmPeerName} 还没有消息`
        }}</span>
        <span class="empty-hint">{{
          mode === "server"
            ? "发一条试试，服务器里所有频道都能看到。"
            : mode === "channel"
              ? "发一条试试，原生 TeamSpeak 客户端也能看到。"
              : "发一条试试，只有你们两个人能看到。"
        }}</span>
      </p>

      <template v-for="(line, index) in visible" :key="`${line.ts}-${index}`">
        <div v-if="line.divider" class="divider">
          <span class="divider-line" />
          <span class="divider-text">{{ line.message }}</span>
          <span class="divider-line" />
        </div>

        <div v-else-if="line.event" class="event" :class="line.event">
          <span class="event-dot" />
          <span class="event-text">{{ line.message }}</span>
          <span class="event-time">{{ clock(line.ts) }}</span>
        </div>

        <div v-else-if="line.system" class="notice">
          <span class="notice-tag">服务器通知</span>
          <p class="notice-text">{{ line.message }}</p>
        </div>

        <div v-else class="message" :class="{ self: line.fromId === store.selfId }">
          <MemberAvatar :member="authorOf(line)" :size="32" />
          <div class="bubble">
            <div class="meta">
              <span class="from">{{ line.from }}</span>
              <span class="time">{{ clock(line.ts) }}</span>
            </div>
            <p class="text">{{ line.message }}</p>
          </div>
        </div>
      </template>
    </div>

    <form class="composer" @submit.prevent="send">
      <div class="composer-box">
        <input
          v-model="draft"
          :placeholder="
            mode === 'server'
              ? '发送到整个服务器…'
              : mode === 'channel'
                ? '发送到当前频道…'
                : store.dmPeer == null
                  ? '先选择一位用户…'
                  : `发送给 ${dmPeerName}…`
          "
          :disabled="mode === 'private' && store.dmPeer == null"
          maxlength="400"
          autocomplete="off"
        />
        <button
          type="submit"
          class="send"
          :disabled="draft.trim().length === 0 || (mode === 'private' && store.dmPeer == null)"
          title="发送"
        >
          <Icon name="send" :size="18" />
        </button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.chat {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-elev);
}

.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 16px;
  border-bottom: 1px solid var(--border);
  flex: none;
}

.tabs {
  display: flex;
  align-items: stretch;
  gap: 16px;
  height: 100%;
}

.tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--muted-2);
  font-size: 14px;
  font-weight: 500;
  transition: color 0.15s ease;
}

.tab:hover {
  color: var(--text-normal);
}

.tab.active {
  color: var(--text);
}

.tab.active::after {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 2px;
  border-radius: 2px 2px 0 0;
  background: var(--accent);
}

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--danger);
  flex: none;
  box-shadow: 0 0 0 2px var(--bg-elev);
  animation: dot-in 0.22s ease;
}

.count {
  font-size: 11.5px;
  color: var(--muted-3);
  max-width: 40%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.peers {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border);
  overflow-x: auto;
  flex: none;
  scrollbar-width: none;
}

.peers::-webkit-scrollbar {
  display: none;
}

.peer {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 9px 0 5px;
  border-radius: 999px;
  background: var(--bg-elev-2);
  color: var(--muted-2);
  font-size: 12.5px;
  flex: none;
}

.peer:hover {
  background: var(--bg-elev-3);
  color: var(--text-normal);
}

.peer.active {
  background: rgba(88, 101, 242, 0.28);
  color: var(--text);
}

.peer-name {
  max-width: 96px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.peers-empty {
  font-size: 12px;
  color: var(--muted-3);
}

.log {
  flex: 1;
  overflow-y: auto;
  padding: 16px 0 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-height: 0;
}

.empty {
  margin: auto;
  padding: 0 24px;
  text-align: left;
  max-width: 420px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.empty-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--text);
}

.empty-hint {
  font-size: 14px;
  color: var(--muted-2);
}

.message {
  display: flex;
  align-items: flex-end;
  gap: 10px;
  padding: 4px 16px;
  animation: bubble-in 0.18s ease both;
}

@keyframes bubble-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@keyframes dot-in {
  from {
    opacity: 0;
    transform: scale(0.4);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.message.self {
  flex-direction: row-reverse;
}

.bubble {
  max-width: min(72%, 620px);
  padding: 8px 12px 9px;
  border-radius: 14px 14px 14px 4px;
  background: var(--bg-elev-2);
  border: 1px solid rgba(255, 255, 255, 0.04);
  min-width: 0;
}

.message.self .bubble {
  border-radius: 14px 14px 4px 14px;
  background: rgba(88, 101, 242, 0.22);
  border-color: rgba(88, 101, 242, 0.35);
}

.message.self .from {
  color: var(--accent-2);
}

.meta {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.from {
  font-size: 15px;
  font-weight: 500;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.time {
  font-size: 12px;
  color: var(--muted-3);
  flex: none;
}

.text {
  margin: 0;
  font-size: 15px;
  line-height: 1.375;
  color: var(--text-normal);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.divider {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 16px;
  animation: bubble-in 0.18s ease both;
}

.divider-line {
  flex: 1;
  height: 1px;
  background: var(--border);
}

.divider-text {
  flex: none;
  font-size: 11.5px;
  color: var(--muted-3);
  white-space: nowrap;
}

.event {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 18px;
  animation: bubble-in 0.18s ease both;
}

.event-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  background: var(--muted-3);
}

.event.join .event-dot {
  background: var(--speaking);
}

.event-text {
  font-size: 12.5px;
  color: var(--muted-2);
  overflow-wrap: anywhere;
}

.event-time {
  font-size: 11.5px;
  color: var(--muted-3);
  flex: none;
}

.notice {
  margin: 10px 16px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border-left: 3px solid var(--accent);
  background: rgba(88, 101, 242, 0.08);
}

.notice-tag {
  display: block;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: var(--accent-2);
  margin-bottom: 3px;
}

.notice-text {
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
  color: var(--text-normal);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.composer {
  padding: 0 16px 16px;
  flex: none;
}

.composer-box {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 44px;
  padding: 0 8px 0 14px;
  border-radius: var(--radius);
  background: var(--bg-elev-2);
}

.composer input {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: none;
  border-radius: 0;
  background: transparent;
  font-size: 15px;
  color: var(--text);
  outline: none;
}

.composer input::placeholder {
  color: var(--muted-3);
}

.send {
  width: 32px;
  height: 32px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: var(--muted-2);
  flex: none;
  transition: background 0.15s ease, color 0.15s ease;
}

.send:hover:not(:disabled) {
  background: var(--bg-elev-3);
  color: var(--accent-2);
}

.send:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
</style>
