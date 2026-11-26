<script setup lang="ts">
import { computed, ref } from "vue";
import { useSessionStore } from "../stores/session";
import { formatServerMessage } from "../teamspeak-text";

const store = useSessionStore();
const iconFailed = ref(false);

const welcome = computed(() => formatServerMessage(store.serverPresentation.welcomeMessage));
</script>

<template>
  <Teleport to="body">
    <div v-if="store.welcomeOpen" class="overlay" @click.self="store.dismissWelcome()">
      <section class="dialog card" role="dialog" aria-modal="true" aria-label="服务器欢迎消息">
        <header class="head">
          <img
            v-if="store.serverIconUrl && !iconFailed"
            class="server-icon"
            :src="store.serverIconUrl"
            alt=""
            @error="iconFailed = true"
          />
          <span v-else class="server-fallback">{{ store.serverName.slice(0, 1).toUpperCase() }}</span>
          <div class="titles">
            <h2>{{ store.serverName }}</h2>
            <span>服务器欢迎消息</span>
          </div>
        </header>

        <div class="body">
          <p class="message">{{ welcome }}</p>
        </div>

        <footer>
          <button type="button" class="btn btn-primary" @click="store.dismissWelcome()">进入语音</button>
        </footer>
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
  z-index: 86;
  padding: 20px;
}

.dialog {
  width: min(520px, 100%);
  max-height: min(82vh, 640px);
  padding: 24px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  border-radius: var(--radius);
  background: var(--bg-elev);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
}

.head {
  display: flex;
  align-items: center;
  gap: 12px;
}

.server-icon {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  object-fit: cover;
  flex: none;
}

.server-fallback {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  flex: none;
  background: var(--bg-elev-2);
  color: var(--text);
  font-size: 20px;
  font-weight: 600;
}

.titles h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  color: var(--text);
}

.titles span {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--muted-2);
}

.body {
  max-height: 46vh;
  overflow-y: auto;
}

.message {
  margin: 0;
  font-size: 15px;
  line-height: 1.6;
  color: var(--text-normal);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

footer {
  display: flex;
  justify-content: flex-end;
}
</style>
