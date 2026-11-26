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
      <RoomView v-if="store.status === 'connected'" />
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
</style>
