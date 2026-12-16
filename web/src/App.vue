<script setup lang="ts">
import { useSessionStore } from "./stores/session";
import ConnectView from "./components/ConnectView.vue";
import DragValueBubble from "./components/DragValueBubble.vue";
import RoomView from "./components/RoomView.vue";
import pkg from "../package.json";

const store = useSessionStore();
const version = pkg.version;
</script>

<template>
  <div class="app-shell">
    <main class="view">
      <div v-if="store.status === 'reconnecting'" role="status" style="padding: 10px; text-align: center; background: #453817; color: #ffe6a1">{{ store.reconnectMessage }}</div>
      <RoomView v-if="store.status === 'connected' || store.status === 'reconnecting'" />
      <ConnectView v-else />
    </main>

    <footer class="site-footer">
      <span class="footer-side" />
      <span class="footer-text">
        TeamSpeak Web By Chenlvin
        <a class="footer-link" href="https://github.com/Chenlvin/TS3Web" target="_blank" rel="noopener noreferrer">GitHub</a>
      </span>
      <span class="footer-version" :title="`版本 ${version}`">v{{ version }}</span>
    </footer>

    <Transition name="toast">
      <div v-if="store.toast" class="toast">{{ store.toast }}</div>
    </Transition>

    <Teleport to="body">
      <div v-if="store.microphonePermissionNotice" class="poke-overlay">
        <section class="poke-dialog" role="alertdialog" aria-modal="true" aria-labelledby="microphone-title" aria-describedby="microphone-message">
          <h2 id="microphone-title">需要麦克风权限</h2>
          <p id="microphone-message" class="poke-message">{{ store.microphonePermissionNotice }}</p>
          <button type="button" class="btn btn-primary poke-close" @click="store.microphonePermissionNotice = null">关闭</button>
        </section>
      </div>
      <div v-else-if="store.pokes.length" class="poke-overlay">
        <section class="poke-dialog" role="alertdialog" aria-modal="true" aria-labelledby="poke-title" aria-describedby="poke-message">
          <h2 id="poke-title">收到戳一戳</h2>
          <p><strong>{{ store.pokes[0]?.from }}</strong> 戳了你一下</p>
          <p id="poke-message" class="poke-message">{{ store.pokes[0]?.message }}</p>
          <p v-if="store.pokes.length > 1" class="poke-pending">还有 {{ store.pokes.length - 1 }} 条戳一戳</p>
          <button type="button" class="btn btn-primary poke-close" @click="store.pokes.shift()">关闭</button>
        </section>
      </div>
    </Teleport>

    <DragValueBubble />
  </div>
</template>

<style scoped>
.app-shell {
  height: 100%;
  display: flex;
  flex-direction: column;
}

.view {
  flex: 1;
  min-height: 0;
}

.site-footer {
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 12px;
  padding: 8px 16px;
  font-size: 11.5px;
  color: var(--muted-3);
  background: var(--bg);
  border-top: 1px solid var(--border);
}

.footer-text {
  text-align: center;
}

.footer-link {
  margin-inline-start: 0.5em;
  color: var(--muted-2);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.footer-version {
  justify-self: end;
  font-variant-numeric: tabular-nums;
  color: var(--muted-3);
}

.poke-overlay {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: grid;
  place-items: center;
  padding: 20px;
  background: rgba(0, 0, 0, 0.72);
}

.poke-dialog {
  width: min(420px, 100%);
  padding: 24px;
  border: 1px solid var(--accent);
  border-radius: var(--radius);
  background: var(--bg-elev);
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.5);
  color: var(--text);
}

.poke-dialog h2 { margin: 0 0 16px; font-size: 20px; }
.poke-dialog p { margin: 0 0 14px; overflow-wrap: anywhere; }
.poke-message { white-space: pre-wrap; color: var(--muted-2); }
.poke-pending { font-size: 12px; color: var(--muted-2); }
.poke-close { display: block; min-width: 76px; margin-left: auto; }
</style>
