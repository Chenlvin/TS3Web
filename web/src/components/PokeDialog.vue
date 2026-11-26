<script setup lang="ts">
import { ref, watch } from "vue";
import type { MemberInfo } from "../../../shared/protocol";
import { useSessionStore } from "../stores/session";
import Icon from "./Icon.vue";

const props = defineProps<{ member: MemberInfo | null }>();
const emit = defineEmits<{ close: [] }>();

const store = useSessionStore();
const draft = ref("");

watch(
  () => props.member,
  () => {
    draft.value = "";
  },
);

function send(): void {
  const member = props.member;
  if (!member) return;
  store.poke(member.id, draft.value.trim() || "来自网页客户端的问候");
  store.showToast(`已戳「${member.nickname}」一下`);
  emit("close");
}
</script>

<template>
  <Teleport to="body">
    <div v-if="member" class="overlay" @click.self="emit('close')">
      <form class="dialog card" role="dialog" aria-modal="true" aria-label="戳一戳" @submit.prevent="send">
        <header>
          <h2>戳一戳</h2>
          <button type="button" class="close" aria-label="关闭" @click="emit('close')">
            <Icon name="close" :size="16" />
          </button>
        </header>

        <p class="to">
          戳 <strong>{{ member.nickname }}</strong> 一下，对方会在 TeamSpeak 里收到提示。
        </p>

        <label class="field">
          <span>附带留言</span>
          <input
            v-model="draft"
            maxlength="100"
            autofocus
            placeholder="来自网页客户端的问候（可自定义）"
            @keyup.enter.prevent="send"
          />
        </label>

        <div class="actions">
          <button type="button" class="btn btn-ghost" @click="emit('close')">取消</button>
          <button type="submit" class="btn btn-primary">
            <Icon name="poke" :size="15" />
            戳一下
          </button>
        </div>
      </form>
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
  z-index: 86;
  padding: 20px;
}

.dialog {
  width: min(420px, 100%);
  padding: 22px;
  display: flex;
  flex-direction: column;
  gap: 16px;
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

.to {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--muted-2);
}

.to strong {
  color: var(--text);
  font-weight: 600;
}

.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
