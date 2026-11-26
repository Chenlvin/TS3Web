/**
 * 网关入口，提供静态页面、健康检查和语音 WebSocket。
 * 浏览器使用同一来源访问这些服务。
 * 每个浏览器标签页对应一个独立的 TeamSpeak 客户端。
 */
import { createServer } from "node:http";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import express from "express";
import { WebSocketServer, type WebSocket } from "ws";
import { config } from "./config";
import { opusBackend } from "./opus";
import { VoiceSession } from "./session";

const { port: PORT, host: HOST, maxSessions: MAX_SESSIONS, publicDir: PUBLIC_DIR } = config;

const app = express();
const sessions = new Set<VoiceSession>();
/** 按会话编号查找会话，供页面调用的 HTTP 媒体接口使用。 */
const sessionsById = new Map<string, VoiceSession>();
/** 检查 WebSocket 是否存活，避免异常退出的页面长期占用会话。 */
const alive = new WeakMap<WebSocket, boolean>();

/** 根据资源文件名识别容器实际提供的前端构建。 */
function frontendBundles(): string[] {
  try {
    return readdirSync(join(PUBLIC_DIR, "assets")).filter((name) => /^index-.*\.js$/.test(name));
  } catch {
    return [];
  }
}

app.get("/api/health", (_request, response) => {
  response.json({
    ok: true,
    opus: opusBackend,
    sessions: sessions.size,
    maxSessions: MAX_SESSIONS,
    frontend: {
      dir: PUBLIC_DIR,
      index: existsSync(join(PUBLIC_DIR, "index.html")),
      bundles: frontendBundles(),
    },
  });
});

app.get("/api/media/avatar", async (request, response) => {
  const session = sessionsById.get(String(request.query.session ?? ""));
  const uid = String(request.query.uid ?? "");
  if (!session || uid.length === 0) {
    response.status(404).end();
    return;
  }
  const bytes = await session.avatar(uid);
  sendImage(response, bytes);
});

app.get("/api/media/icon", async (request, response) => {
  const session = sessionsById.get(String(request.query.session ?? ""));
  if (!session) {
    response.status(404).end();
    return;
  }
  const bytes = await session.icon();
  sendImage(response, bytes);
});

if (existsSync(PUBLIC_DIR)) {
  app.use(
    express.static(PUBLIC_DIR, {
      index: "index.html",
      setHeaders: (response, filePath) => {
        // index.html 必须重新验证，避免缓存指向新镜像已移除的资源。
        // 否则页面可能因资源加载失败而空白。
        // 带内容哈希的资源可以长期缓存。
        if (filePath.endsWith("index.html")) {
          response.setHeader("Cache-Control", "no-store");
        } else if (/[\\/]assets[\\/]/.test(filePath)) {
          response.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else {
          response.setHeader("Cache-Control", "public, max-age=300");
        }
      },
    }),
  );
  // 单页应用的未知路径回退到入口页面，未知 API 仍返回 404。
  app.use((request, response, next) => {
    if (request.method !== "GET" || request.path.startsWith("/api/")) {
      next();
      return;
    }
    response.setHeader("Cache-Control", "no-store");
    response.sendFile(join(PUBLIC_DIR, "index.html"));
  });
} else {
  console.warn(`[ts3web] frontend build not found at ${PUBLIC_DIR}; run \`pnpm build\` first`);
}

const server = createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (request, socket, head) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "localhost"}`);
  if (url.pathname !== "/ws") {
    socket.destroy();
    return;
  }
  wss.handleUpgrade(request, socket, head, (ws) => {
    wss.emit("connection", ws, request);
  });
});

wss.on("connection", (ws: WebSocket, request) => {
  if (sessions.size >= MAX_SESSIONS) {
    ws.close(1013, "gateway is full");
    return;
  }
  const remote = request.socket.remoteAddress ?? "unknown";
  const session = new VoiceSession(ws, remote);
  alive.set(ws, true);
  sessions.add(session);
  sessionsById.set(session.id, session);
  console.log(`[ts3web] session ${session.id} opened from ${remote} (${sessions.size}/${MAX_SESSIONS})`);

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      session.handleBinary(data as Uint8Array);
      return;
    }
    void session.handleText(data.toString());
  });

  ws.on("close", () => {
    sessions.delete(session);
    sessionsById.delete(session.id);
    session.noteClosed();
    alive.delete(ws);
    console.log(`[ts3web] session ${session.id} closed (${sessions.size}/${MAX_SESSIONS})`);
  });

  ws.on("pong", () => alive.set(ws, true));

  ws.on("error", (error) => {
    console.warn(`[ts3web] session ${session.id} socket error: ${error.message}`);
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (alive.get(ws) === false) {
      // 连续两次心跳失败时，浏览器可能已离开但连接还未关闭。
      // 主动断开连接可释放残留会话。
      ws.terminate();
      continue;
    }
    alive.set(ws, false);
    if (ws.readyState === ws.OPEN) ws.ping();
  }
}, 30_000).unref();

/** 根据文件头推断图片类型，TeamSpeak 头像通常为 PNG 或 JPEG。 */
function sniffImageType(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return "image/gif";
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return "application/octet-stream";
}

function sendImage(response: express.Response, bytes: Uint8Array | undefined): void {
  if (!bytes || bytes.byteLength === 0) {
    response.status(404).end();
    return;
  }
  response.setHeader("Content-Type", sniffImageType(bytes));
  response.setHeader("Cache-Control", "public, max-age=300");
  response.end(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

server.listen(PORT, HOST, () => {
  console.log(`[ts3web] gateway listening on http://${HOST}:${PORT} (opus: ${opusBackend})`);
  console.log(`[ts3web] serving frontend from ${PUBLIC_DIR}`);
});

function shutdown(signal: string): void {
  console.log(`[ts3web] ${signal} received, shutting down`);
  for (const session of sessions) session.dispose();
  sessions.clear();
  wss.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3_000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
