<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useSessionStore } from "../stores/session";

const store = useSessionStore();
const nickname = ref(store.prefs.nickname || "");
const host = ref("");
const port = ref(9987);

const trimmedNickname = computed(() => nickname.value.trim());
const tooShort = computed(() => trimmedNickname.value.length > 0 && trimmedNickname.value.length < 3);
const canJoin = computed(() => trimmedNickname.value.length >= 3 && store.status !== "connecting" &&
  (host.value.trim().length > 0 && Number.isInteger(port.value) && port.value >= 1 && port.value <= 65535));

// 昵称有效时立即记住，无需等到加入。
watch(trimmedNickname, (value) => {
  if (value.length >= 3) store.rememberNickname(value);
});

function submit(): void {
  if (!canJoin.value) return;
  void store.connect({ nickname: trimmedNickname.value, host: host.value.trim(), port: port.value });
}
</script>

<template>
  <div class="login">
    <form class="panel" @submit.prevent="submit">
      <div class="titles">
        <div class="brand">TeamSpeak Web</div>
        <p class="subtitle">连接到 TeamSpeak 3 服务器</p>
      </div>

        <label class="field">
          <span>服务器地址</span>
          <input v-model="host" placeholder="输入服务器 IP 或域名" aria-label="服务器地址" autocomplete="off" required />
        </label>
        <label class="field">
          <span>服务器端口</span>
          <input v-model.number="port" type="number" min="1" max="65535" step="1" aria-label="服务器端口" required />
        </label>
      <label class="field">
        <span>你的昵称</span>
        <input
          v-model="nickname"
          placeholder="输入昵称后加入"
          maxlength="30"
          autocomplete="nickname"
          autofocus
        />
      </label>

      <p v-if="tooShort" class="hint">昵称至少需要 3 个字符。</p>

      <button class="btn btn-primary join" type="submit" :disabled="!canJoin">
        <span v-if="store.status === 'connecting'" class="spinner" />
        {{ store.status === "connecting" ? "正在连接…" : "加入语音" }}
      </button>

      <p v-if="store.error" class="error">{{ store.error }}</p>

      <div class="notes">
        <ul class="tips">
          <li>
            <strong>麦克风权限</strong>首次加入时浏览器会询问「使用麦克风」，请选「允许」；误点拒绝后可在地址栏的站点设置里重新开启。
          </li>
          <li>
            <strong>访问地址</strong>请用域名 HTTPS 协议打开以正常获取麦克风权限。
          </li>
          <li>
            <strong>昵称</strong>最少 3 个字符，最多 30 个字符，首次输入昵称后，会自动保存在浏览器中。
          </li>
          <li>
            <strong>设备与降噪</strong>加入服务器后可在设置中切换麦克风 / 扬声器和开启 AI 降噪；建议使用最新版 Chrome 或 Edge。
          </li>
        </ul>
      </div>
    </form>
  </div>
</template>

<style scoped>
.login {
  min-height: 100%;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--bg);
}

.panel {
  width: min(460px, 100%);
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 32px 28px 26px;
  border-radius: var(--radius);
  background: var(--bg-elev);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
}

.titles {
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.brand {
  font-size: 24px;
  font-weight: 700;
  color: var(--text);
}

.subtitle {
  margin: 0;
  font-size: 14px;
  color: var(--muted-2);
}

.field > span {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  text-transform: uppercase;
  color: var(--muted-2);
}

.field input {
  height: 42px;
  background: var(--bg);
  border-radius: var(--radius-sm);
  font-size: 15px;
}

.field input:focus {
  box-shadow: 0 0 0 2px var(--accent);
}

.join {
  height: 42px;
  font-size: 15px;
  font-weight: 500;
  margin-top: 2px;
}

.error {
  margin: 0;
  color: #f23f43;
  background: transparent;
  border: none;
  padding: 0;
  font-size: 13px;
  line-height: 1.5;
}

.hint {
  margin: -10px 0 0;
  color: #f0b232;
  font-size: 12px;
  line-height: 1.5;
}

.notes {
  margin-top: 4px;
  padding-top: 14px;
  border-top: 1px solid var(--border);
  color: var(--muted-3);
  font-size: 12px;
  line-height: 1.7;
}

.tips {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 7px;
}

.tips li {
  position: relative;
  padding-left: 13px;
}

.tips li::before {
  content: "";
  position: absolute;
  left: 0;
  top: 7px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--muted-3);
}

.tips strong {
  margin-right: 6px;
  color: var(--muted-2);
  font-weight: 600;
}

.notes code {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  color: var(--accent-2);
}

.spinner {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 2px solid rgba(255, 255, 255, 0.35);
  border-top-color: #fff;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
