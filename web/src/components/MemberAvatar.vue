<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { MemberInfo } from "../../../shared/protocol";
import { useSessionStore } from "../stores/session";

const props = withDefaults(defineProps<{ member: MemberInfo; size?: number; speaking?: boolean }>(), {
  size: 19,
  speaking: false,
});

const store = useSessionStore();
const failed = ref(false);

const url = computed(() => store.avatarUrl(props.member));
watch(url, () => {
  failed.value = false;
});

function hue(member: MemberInfo): number {
  const source = member.uid ?? String(member.id);
  let hash = 0;
  for (let index = 0; index < source.length; index += 1) hash = (hash * 31 + source.charCodeAt(index)) | 0;
  return Math.abs(hash) % 360;
}

const style = computed(() => ({
  "--hue": `${hue(props.member)}`,
  width: `${props.size}px`,
  height: `${props.size}px`,
  borderRadius: "50%",
  fontSize: `${Math.max(9, Math.round(props.size * 0.4))}px`,
}));
</script>

<template>
  <span class="member-avatar" :class="{ speaking }" :style="style">
    <img v-if="url && !failed" :src="url" alt="" loading="lazy" @error="failed = true" />
    <template v-else>{{ member.nickname.slice(0, 1).toUpperCase() }}</template>
  </span>
</template>

<style scoped>
.member-avatar {
  display: grid;
  place-items: center;
  flex: none;
  overflow: hidden;
  font-weight: 600;
  color: #fff;
  background: hsl(var(--hue) 55% 45%);
}

.member-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.member-avatar.speaking {
  box-shadow: 0 0 0 2px var(--speaking);
}
</style>
