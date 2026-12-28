<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { ChannelInfo, MemberInfo } from "../../../shared/protocol";
import { useSessionStore } from "../stores/session";
import { beginSliderDrag, endSliderDrag, updateSliderValue } from "../drag-value";
import { channelDisplayName, isPureSeparatorName } from "../channel-name";
import Icon from "./Icon.vue";
import MemberAvatar from "./MemberAvatar.vue";
import PokeDialog from "./PokeDialog.vue";

interface ChannelRow {
  kind: "channel";
  key: string;
  channel: ChannelInfo;
  depth: number;
}

interface MemberRow {
  kind: "member";
  key: string;
  member: MemberInfo;
  depth: number;
}

type Row = ChannelRow | MemberRow;

const store = useSessionStore();

const passwordChannel = ref<ChannelInfo | null>(null);
const passwordInput = ref("");
const passwordError = ref("");
let passwordAttemptedFor: number | null = null;
const expanded = ref<number | null>(null);
const pokeTarget = ref<MemberInfo | null>(null);

const counts = computed(() => {
  const map = new Map<number, number>();
  for (const member of store.members) map.set(member.channelId, (map.get(member.channelId) ?? 0) + 1);
  return map;
});

// 隐藏只含装饰线的分隔项。
// 使用分隔标记但有成员的频道仍应显示。
const visibleChannels = computed(() =>
  store.channels.filter(
    (channel) => !isPureSeparatorName(channel.name) || (counts.value.get(channel.id) ?? 0) > 0,
  ),
);

const membersByChannel = computed(() => {
  const map = new Map<number, MemberInfo[]>();
  for (const member of store.members) {
    const list = map.get(member.channelId) ?? [];
    list.push(member);
    map.set(member.channelId, list);
  }
  for (const list of map.values()) {
    list.sort((left, right) => {
      if (left.id === store.selfId) return -1;
      if (right.id === store.selfId) return 1;
      return left.nickname.localeCompare(right.nickname, "zh-Hans-CN");
    });
  }
  return map;
});

const rows = computed<Row[]>(() => {
  const byId = new Map(store.channels.map((channel) => [channel.id, channel]));
  const ids = new Set(store.channels.map((channel) => channel.id));
  const visibleIds = new Set(visibleChannels.value.map((channel) => channel.id));

  const effectiveParent = (channel: ChannelInfo): number => {
    let parent = channel.parentId;
    for (let guard = 0; guard < 16; guard += 1) {
      const parentChannel = byId.get(parent);
      if (!parentChannel) return 0;
      if (visibleIds.has(parent)) return parent;
      parent = parentChannel.parentId;
    }
    return 0;
  };

  const byParent = new Map<number, ChannelInfo[]>();
  for (const channel of visibleChannels.value) {
    const parent = effectiveParent(channel);
    const list = byParent.get(parent) ?? [];
    list.push(channel);
    byParent.set(parent, list);
  }
  for (const list of byParent.values()) {
    list.sort((left, right) => left.order - right.order || left.id - right.id);
  }

  const ordered: Array<{ channel: ChannelInfo; depth: number }> = [];
  const visited = new Set<number>();
  const walk = (parent: number, depth: number): void => {
    for (const channel of byParent.get(parent) ?? []) {
      if (visited.has(channel.id)) continue;
      visited.add(channel.id);
      ordered.push({ channel, depth });
      walk(channel.id, depth + 1);
    }
  };
  walk(0, 0);
  // 频道层级异常时，把遗漏的频道追加到列表。
  for (const channel of visibleChannels.value) {
    if (!visited.has(channel.id)) ordered.push({ channel, depth: 0 });
  }

  const output: Row[] = [];
  const placed = new Set<number>();
  for (const entry of ordered) {
    output.push({ kind: "channel", key: `c-${entry.channel.id}`, channel: entry.channel, depth: entry.depth });
    for (const member of membersByChannel.value.get(entry.channel.id) ?? []) {
      placed.add(member.id);
      output.push({ kind: "member", key: `m-${member.id}`, member, depth: entry.depth + 1 });
    }
  }
  // 频道未知的成员也应显示。
  for (const member of store.members) {
    if (placed.has(member.id)) continue;
    output.push({ kind: "member", key: `m-${member.id}`, member, depth: 0 });
  }
  return output;
});

const speaking = computed(() => new Set(store.speakingIds));

// 双击频道名才执行切换，
// 避免滚动或点击成员时误切换。
const pendingChannelId = ref(0);
let pendingTimer: number | null = null;
let lastClickAt = 0;
let hintShown = false;

function clearPending(): void {
  pendingChannelId.value = 0;
  if (pendingTimer !== null) {
    window.clearTimeout(pendingTimer);
    pendingTimer = null;
  }
}

function onChannelClick(channel: ChannelInfo): void {
  if (channel.id === store.selfMember?.channelId) return;
  const now = Date.now();
  if (pendingChannelId.value === channel.id && now - lastClickAt <= 400) {
    clearPending();
    join(channel);
    return;
  }
  pendingChannelId.value = channel.id;
  lastClickAt = now;
  if (pendingTimer !== null) window.clearTimeout(pendingTimer);
  pendingTimer = window.setTimeout(clearPending, 400);
  if (!hintShown) {
    hintShown = true;
    store.showToast("双击频道名称即可进入频道");
  }
}

function join(channel: ChannelInfo): void {
  if (channel.id === store.selfMember?.channelId) return;
  // 先尝试加入频道，由服务器决定是否需要密码。
  // 管理员和拥有 b_channel_join_ignore_password 的成员可直接加入，
  // 其他成员仅在服务器返回错误 781 时看到密码提示。
  store.move(channel.id);
}

function confirmPassword(): void {
  const channel = passwordChannel.value;
  if (!channel) return;
  passwordAttemptedFor = channel.id;
  store.move(channel.id, passwordInput.value);
  passwordChannel.value = null;
  passwordInput.value = "";
}

function cancelPassword(): void {
  passwordChannel.value = null;
  passwordInput.value = "";
  passwordError.value = "";
  passwordAttemptedFor = null;
}

watch(
  () => store.passwordPromptChannelId,
  (channelId) => {
    if (channelId === null) return;
    store.passwordPromptChannelId = null;
    const channel = store.channels.find((entry) => entry.id === channelId);
    if (!channel) return;
    passwordError.value = passwordAttemptedFor === channelId ? "频道密码不正确，请重试" : "";
    passwordAttemptedFor = null;
    passwordChannel.value = channel;
    passwordInput.value = "";
  },
);

function toggleMember(member: MemberInfo): void {
  expanded.value = expanded.value === member.id ? null : member.id;
}

function onVolume(member: MemberInfo, event: Event): void {
  const input = event.target as HTMLInputElement;
  const value = Number(input.value);
  store.setMemberVolume(member, value);
  updateSliderValue(input, value);
}

function onVolumeStart(event: PointerEvent): void {
  const input = event.target as HTMLInputElement;
  beginSliderDrag(input);
}

onBeforeUnmount(clearPending);
</script>

<template>
  <aside class="tree">
    <header class="list-head">
      <span class="list-title">频道列表</span>
      <span class="count">{{ visibleChannels.length }}</span>
    </header>

    <ul class="list">
      <li v-for="row in rows" :key="row.key" class="row">
        <button
          v-if="row.kind === 'channel'"
          class="channel"
          :class="{ active: row.channel.id === store.selfMember?.channelId, pending: pendingChannelId === row.channel.id }"
          :style="{ paddingLeft: `${6 + row.depth * 12}px` }"
          type="button"
          :title="`双击进入「${channelDisplayName(row.channel.name)}」`"
          @click="onChannelClick(row.channel)"
        >
          <Icon name="volume" :size="18" class="chan-icon" />
          <span class="name" :title="channelDisplayName(row.channel.name)">{{ channelDisplayName(row.channel.name) }}</span>
          <Icon v-if="row.channel.hasPassword" name="lock" :size="12" class="lock" />
          <span v-if="(counts.get(row.channel.id) ?? 0) > 0" class="badge">
            {{ counts.get(row.channel.id) }}
          </span>
        </button>

        <template v-else>
          <button
            class="member"
            :class="{ self: row.member.id === store.selfId, active: expanded === row.member.id }"
            :style="{ paddingLeft: `${26 + row.depth * 12}px` }"
            type="button"
            @click="toggleMember(row.member)"
          >
            <MemberAvatar
              :member="row.member"
              :size="24"
              :speaking="speaking.has(row.member.id) || (row.member.id === store.selfId && store.selfSpeaking)"
            />
            <span class="member-name" :title="row.member.nickname">
              {{ row.member.nickname }}
              <em v-if="row.member.id === store.selfId">（你）</em>
            </span>
            <span
              v-if="row.member.id === store.selfId ? store.screens.state.live : row.member.isStreaming || store.screens.state.items.some(item => item.clientId === row.member.id)"
              class="streaming-icon" title="正在共享屏幕" role="img" aria-label="正在共享屏幕"
            ><Icon name="screen" :size="16" /></span>
            <Icon v-if="row.member.inputMuted" name="mic-off" :size="14" class="muted-icon" />
            <Icon v-if="row.member.outputMuted" name="headphones-off" :size="14" class="muted-icon" />
            <span v-if="row.member.away" class="away">离开</span>
          </button>

                      <div v-if="expanded === row.member.id" class="drawer">
              <div class="drawer-body" :style="{ paddingLeft: `${34 + row.depth * 12}px` }">
              <label class="volume">
                <Icon name="volume" :size="14" />
                <input
                  type="range"
                  min="0"
                  max="2"
                  step="0.05"
                  :value="store.volumeFor(row.member)"
                  @input="onVolume(row.member, $event)"
                  @pointerdown="onVolumeStart"
                  @pointerup="endSliderDrag"
                  @pointercancel="endSliderDrag"
                  @change="endSliderDrag"
                />
                <span class="pct">{{ Math.round(store.volumeFor(row.member) * 100) }}%</span>
              </label>
              <div v-if="row.member.id !== store.selfId" class="member-actions">
                <button type="button" class="dm" title="私聊" @click="store.openPrivateChat(row.member.id)">
                  <Icon name="chat" :size="13" />
                  私聊
                  <span v-if="store.unreadDms[row.member.id]" class="dm-dot" />
                </button>
                <button type="button" class="poke" title="戳一戳" @click="pokeTarget = row.member">
                  <Icon name="poke" :size="13" />
                  戳一戳
                </button>
              </div>
              </div>
            </div>
        </template>
      </li>
    </ul>

    <div v-if="passwordChannel" class="overlay" @click.self="cancelPassword">
      <form class="dialog card" @submit.prevent="confirmPassword">
        <h3>「{{ channelDisplayName(passwordChannel.name) }}」需要密码</h3>
        <label class="field">
          <span>频道密码</span>
          <input v-model="passwordInput" type="password" autofocus autocomplete="off" />
        </label>
        <p v-if="passwordError" class="password-error">{{ passwordError }}</p>
        <div class="actions">
          <button type="button" class="btn btn-ghost" @click="cancelPassword">取消</button>
          <button type="submit" class="btn btn-primary">进入频道</button>
        </div>
      </form>
    </div>
    <PokeDialog :member="pokeTarget" @close="pokeTarget = null" />
  </aside>
</template>

<style scoped>
.tree {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-soft);
}

.list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 48px;
  padding: 0 14px 0 18px;
  border-bottom: 1px solid var(--border);
  flex: none;
}

.list-title {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--muted);
}

.count {
  font-size: 11px;
  font-weight: 700;
  color: var(--muted-3);
}

.list {
  list-style: none;
  margin: 0;
  padding: 0 10px 12px 14px;
  overflow-y: auto;
  flex: 1;
  min-height: 0;
}

.row {
  margin: 4px 0;
}

.channel,
.member {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 38px;
  padding: 7px 10px;
  border-radius: var(--radius-sm);
  color: var(--muted-2);
  font-size: 14px;
  font-weight: 500;
  text-align: left;
  transition: background 0.1s ease, color 0.1s ease;
}

.channel:hover,
.member:hover {
  background: var(--bg-hover);
  color: var(--text-normal);
}

.channel.active {
  background: var(--bg-active);
  color: var(--text);
}

.chan-icon {
  color: var(--muted-3);
  flex: none;
}

.channel.active .chan-icon,
.channel:hover .chan-icon {
  color: var(--muted);
}

.name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lock {
  color: var(--muted-3);
  flex: none;
}

.badge {
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: var(--bg);
  color: var(--muted-2);
  font-size: 11px;
  font-weight: 600;
  display: grid;
  place-items: center;
  flex: none;
}

.member {
  min-height: 36px;
  margin-top: 2px;
  padding-top: 5px;
  padding-bottom: 5px;
  font-size: 14px;
  font-weight: 400;
  color: var(--muted);
}

.member.self {
  color: var(--text-normal);
}

.member.active {
  background: var(--bg-hover);
}

.member-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}




.member-name em {
  font-style: normal;
  color: var(--muted-3);
  font-size: 12px;
}

.streaming-icon {
  display: inline-flex;
  flex: none;
  color: #65e0af;
}

.muted-icon {
  color: var(--danger);
  flex: none;
}

.away {
  font-size: 10px;
  color: var(--muted-3);
  border: 1px solid var(--border);
  border-radius: 4px;
  padding: 0 4px;
  flex: none;
}

.drawer {
  overflow: hidden;
}

.drawer-body {
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 5px 10px 9px;
}


.volume {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  color: var(--muted-3);
}

.volume input[type="range"] {
  flex: 1;
  min-width: 0;
  height: 4px;
  accent-color: var(--accent);
}

.pct {
  flex: none;
  font-size: 10.5px;
  color: var(--muted-3);
  font-variant-numeric: tabular-nums;
}

.member-actions {
  display: flex;
  justify-content: flex-start;
  gap: 8px;
}

.dm {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-elev-2);
  color: var(--muted);
  font-size: 12px;
  flex: none;
}

.dm:hover {
  background: var(--accent);
  color: #fff;
}

.dm-dot {
  position: absolute;
  top: -2px;
  right: -2px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--danger);
  box-shadow: 0 0 0 2px var(--bg-elev);
}

.poke {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--radius-sm);
  background: var(--bg-elev-2);
  color: var(--muted);
  font-size: 12px;
  flex: none;
}

.poke:hover {
  background: var(--accent);
  color: #fff;
}

.overlay {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.7);
  display: grid;
  place-items: center;
  z-index: 80;
  padding: 20px;
}

.dialog {
  width: min(420px, 100%);
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.dialog h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--text);
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.password-error {
  margin: 0;
  font-size: 12.5px;
  color: #f23f43;
}
</style>
