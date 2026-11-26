import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";

export default defineConfig({
  plugins: [vue()],
  // 使用相对资源地址，支持反向代理
  // 将页面挂载在域名下的子路径。
  base: "./",
  server: {
    port: 5173,
    // 生产环境由网关提供前端文件，开发环境由 Vite 代理
    // WebSocket 和健康检查接口，使页面与接口同源。
    proxy: {
      "/ws": { target: "ws://127.0.0.1:3050", ws: true },
      "/api": { target: "http://127.0.0.1:3050", changeOrigin: true },
    },
    fs: { allow: [".."] },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
    // 部分旧版应用内浏览器无法解析较新的语法，
    // 因此构建目标设为 ES2019。
    target: "es2019",
  },
});
