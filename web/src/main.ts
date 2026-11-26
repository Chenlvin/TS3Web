import { createApp } from "vue";
import { createPinia } from "pinia";
import App from "./App.vue";
import { diagnostics } from "./diagnostics";
import { useSessionStore } from "./stores/session";
import "./styles.css";

declare global {
  interface Window {
    /** 浏览器端到端测试使用的只读诊断接口。 */
    __ts3web?: typeof diagnostics;
    /** Vue 挂载后设置，供 index.html 区分加载缓慢和启动失败。 */
    __ts3webBooted?: boolean;
  }
}

window.__ts3web = diagnostics;

const pinia = createPinia();
createApp(App).use(pinia).mount("#app");

// 未读计数保存在状态仓库中，等 Pinia 初始化后读取。
window.__ts3web = Object.assign(diagnostics, {
  chat: () => {
    const store = useSessionStore(pinia);
    return {
      mode: store.chatMode as string,
      visible: store.chatVisible,
      peer: store.dmPeer,
      selfId: store.selfId,
      server: store.unreadByMode.server,
      channel: store.unreadByMode.channel,
      dm: { ...store.unreadDms },
      total: store.unread,
    };
  },
  frames: () => {
    const store = useSessionStore(pinia);
    return { sent: store.sentFrames, received: store.receivedFrames, ping: store.pingMs };
  },
});

window.__ts3webBooted = true;
