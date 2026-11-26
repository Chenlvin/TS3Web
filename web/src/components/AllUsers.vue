<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { MemberInfo } from "../../../shared/protocol";
import { useSessionStore } from "../stores/session";
import { beginSliderDrag, endSliderDrag, updateSliderValue } from "../drag-value";
import { channelDisplayName } from "../channel-name";
import Icon from "./Icon.vue";
import MemberAvatar from "./MemberAvatar.vue";
import PokeDialog from "./PokeDialog.vue";

const MOBILE_QUERY = "(max-width: 960px)";

const store = useSessionStore();

// 手机上默认折叠成员列表，为频道树留出空间。
// 用户手动展开或折叠后，视口变化不覆盖该选择。
const collapsed = ref(typeof window !== "undefined" && window.matchMedia(MOBILE_QUERY).matches);
const manual = ref(false);
const expanded = ref<number | null>(null);
const pokeTarget = ref<MemberInfo | null>(null);

const media = typeof window !== "undefined" ? window.matchMedia(MOBILE_QUERY) : null;
function onViewportChange(event: MediaQueryListEvent): void {
  if (manual.value) return;
  collapsed.value = event.matches;
}

onMounted(() => media?.addEventListener("change", onViewportChange));
onBeforeUnmount(() => media?.removeEventListener("change", onViewportChange));

function toggleCollapsed(): void {
  manual.value = true;
  collapsed.value = !collapsed.value;
}

const channelNames = computed(() => {
  const map = new Map<number, string>();
  for (const channel of store.channels) map.set(channel.id, channelDisplayName(channel.name));
  return map;
});

const users = computed(() => {
  const list = [...store.members];
  list.sort((left, right) => {
    if (left.id === store.selfId) return -1;
    if (right.id === store.selfId) return 1;
    if (left.channelId !== right.channelId) return left.channelId - right.channelId;
    return left.nickname.localeCompare(right.nickname, "zh-Hans-CN");
  });
  return list;
});

const speaking = computed(() => new Set(store.speakingIds));

function toggle(member: MemberInfo): void {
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
</script>

<template>
  <section class="users">
    <button type="button" class="users-head" @click="toggleCollapsed">
      <span class="title">成员</span>
      <span class="tools">
        <span class="count">{{ users.length }}</span>
        <Icon name="chevron" :size="14" class="chevron" :class="{ folded: collapsed }" />
      </span>
    </button>

    <div v-show="!collapsed" class="list">
      <div v-for="member in users" :key="member.id" class="entry">
        <button
          type="button"
          class="user"
          :class="{ self: member.id === store.selfId, active: expanded === member.id }"
          @click="toggle(member)"
        >
          <MemberAvatar
            :member="member"
            :size="32"
            :speaking="speaking.has(member.id) || (member.id === store.selfId && store.selfSpeaking)"
          />
          <span class="text">
            <span class="name" :title="member.nickname">
              {{ member.nickname }}
              <em v-if="member.id === store.selfId">（你）</em>
            </span>
            <span class="place" :title="channelNames.get(member.channelId) ?? '未知频道'">
              {{ channelNames.get(member.channelId) ?? "未知频道" }}
            </span>
          </span>
          <Icon v-if="member.inputMuted" name="mic-off" :size="14" class="muted-icon" />
          <Icon v-if="member.outputMuted" name="headphones-off" :size="14" class="muted-icon" />
        </button>

                  <div v-if="expanded === member.id" class="drawer">
            <div class="drawer-body">
              <label class="volume">
                <Icon name="volume" :size="14" />
                <input
                  type="range"
                  min="0"
                  max="2"
                  step="0.05"
                  :value="store.volumeFor(member)"
                  @input="onVolume(member, $event)"
                  @pointerdown="onVolumeStart"
                  @pointerup="endSliderDrag"
                  @pointercancel="endSliderDrag"
                  @change="endSliderDrag"
                />
                <span class="pct">{{ Math.round(store.volumeFor(member) * 100) }}%</span>
              </label>
              <div v-if="member.id !== store.selfId" class="member-actions">
                <button type="button" class="dm" title="私聊" @click="store.openPrivateChat(member.id)">
                  <Icon name="chat" :size="13" />
                  私聊
                  <span v-if="store.unreadDms[member.id]" class="dm-dot" />
                </button>
                <button type="button" class="poke" title="戳一戳" @click="pokeTarget = member">
                  <Icon name="poke" :size="13" />
                  戳一戳
                </button>
              </div>
            </div>
          </div>
      </div>

      <p v-if="users.length === 0" class="empty">服务器上暂时没有其他在线用户</p>
    </div>

    <PokeDialog :member="pokeTarget" @close="pokeTarget = null" />
  </section>
</template>

<style scoped>
.users {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-soft);
}

.users-head {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 40px;
  padding: 16px 14px 4px;
  color: var(--muted-3);
  flex: none;
}

.users-head:hover {
  color: var(--muted-2);
}

.title {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}

.tools {
  display: flex;
  align-items: center;
  gap: 6px;
}

.count {
  font-size: 11px;
  font-weight: 700;
}

.chevron {
  transition: transform 0.15s ease;
}

.chevron.folded {
  transform: rotate(-90deg);
}

.list {
  overflow-y: auto;
  padding: 4px 8px 10px;
  flex: 1;
  min-height: 0;
}

.entry {
  margin: 1px 0;
}

.user {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 5px 8px;
  border-radius: var(--radius-sm);
  text-align: left;
  color: var(--muted);
  transition: background 0.1s ease, color 0.1s ease;
}

.user:hover {
  background: var(--bg-hover);
  color: var(--text-normal);
}

.user.self {
  color: var(--text-normal);
}

.user.active {
  background: var(--bg-hover);
}

.text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 500;
}

.name em {
  font-style: normal;
  font-size: 12px;
  color: var(--muted-3);
}

.place {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  color: var(--muted-3);
}

.muted-icon {
  color: var(--danger);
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
  padding: 5px 10px 9px 50px;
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

.empty {
  margin: 12px 6px;
  font-size: 12.5px;
  color: var(--muted-3);
  line-height: 1.6;
}
</style>
