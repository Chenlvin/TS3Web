# TS3 Web

TS3 Web 是一个 TeamSpeak 3 网页客户端。填写服务器地址、端口和昵称，即可加入频道，与使用 TeamSpeak 桌面客户端的成员通话。

## 功能

- **频道与成员**：按层级浏览频道和在线成员，双击频道名切换频道。成员列表显示头像、静音状态和所在频道。
- **语音控制**：支持麦克风静音、闭麦、调节麦克风增益和耳机音量，也可单独调整某位成员的音量。无发言权限时，底栏会显示提示。
- **音频设置**：可切换输入和输出设备，并按需启用 RNNoise 降噪。
- **文字聊天**：支持服务器聊天、频道聊天和私聊。切换频道后自动打开对应的频道聊天，私聊未读按联系人标记。
- **戳一戳与提示音**：可向成员发送带留言的戳一戳。收到戳一戳、加入或离开语音、切换频道时有相应提示音。
- **服务器信息**：显示服务器图标、横幅、欢迎消息和服务器通知。
- **自动重连**：异常断连时保留频道页面并自动重试，恢复后尝试返回原频道。手动离开或关闭页面会停止重连。
- **移动端布局**：手机上可在频道列表和聊天之间切换，底部保留语音控制。
- **TS6 屏幕共享**：在支持 STREAM_P2P 的服务器上，可发起或观看同频道共享。支持 720p / 1080p、30 / 60 FPS、音频码率和观众人数设置，默认不限人数。请通过 HTTPS 或 localhost 使用桌面浏览器采集屏幕。P2P 直连使用 Google 公共 STUN，每位观众都会占用发布者的上行带宽。

## 界面截图

### 连接页面

![连接页面](screenshots/connect.png)

### 桌面端频道页

![桌面端频道页](screenshots/desktop.png)

### 移动端频道页

<img src="screenshots/mobile.png" alt="移动端频道页" width="390">

## 技术栈

| 模块 | 技术 |
| --- | --- |
| 前端 | Vue 3、TypeScript、Vite、Pinia |
| 网关 | Node.js、Express、WebSocket、werift |
| TeamSpeak 连接 | [@honeybbq/teamspeak](https://github.com/honeybbq/teamspeak-js) |
| 音频 | WebRTC／RTP、Web Audio API、AudioWorklet、Opus |

## 本地运行

安装 Node.js 22.12 或更新版本及 pnpm 11。进入源码根目录后执行：

~~~bash
pnpm install --frozen-lockfile
pnpm start
~~~

启动命令会构建前端并启动网页服务。打开 [http://127.0.0.1:3050](http://127.0.0.1:3050)，填写 TeamSpeak 服务器的 IP 或域名、语音端口和昵称，点击「加入语音」并允许使用麦克风。语音端口默认为 `9987`，按目标服务器的实际配置填写即可。

终端需保持运行。可访问 [健康检查](http://127.0.0.1:3050/api/health) 确认服务是否响应，按 `Ctrl+C` 停止服务。

## 部署

以下示例将 TS3 Web 和 Nginx 部署在同一台机器上。

1. 在服务器的源码根目录执行上面的安装和启动命令。确认 `http://127.0.0.1:3050/api/health` 返回 `ok: true`。长期运行可将启动命令交给系统服务或进程管理器托管。
2. 将域名解析到部署机器并配置 HTTPS 证书。浏览器通过 HTTPS 访问时才能在远程页面上使用麦克风。
3. 将下列配置加入 Nginx 对应该域名的 HTTPS `server` 块。此配置会将网页、API 和 WebSocket 一并转发到本机服务。

   ~~~nginx
   location / {
       proxy_pass http://127.0.0.1:3050;
       proxy_http_version 1.1;
       proxy_set_header Host $host;
       proxy_set_header Upgrade $http_upgrade;
       proxy_set_header Connection "upgrade";
       proxy_read_timeout 3600s;
   }
   ~~~

4. 执行 `nginx -t` 检查配置，再重新加载 Nginx。通过域名打开网页，加入一个频道并确认可以收发语音。

反向代理上游填 `http://127.0.0.1:3050`，并保留 WebSocket 升级请求头。页面正常但无法加入频道时，检查代理是否转发了 `/ws`，以及部署机器能否通过 UDP 访问目标 TeamSpeak 的语音端口。


### WebRTC 语音传输

浏览器优先通过 WebRTC 双向收发语音。网关直接转发常见的 20 毫秒 Opus 音频包，由浏览器解码播放并调整成员音量。最多为 16 位发言者保留独立接收音轨，其他包格式或音轨不足时使用兼容路径。连接失败时使用 WebSocket 兼容路径。服务器需开放 UDP 40000–40099，Docker 容器需将这段 UDP 端口按原端口映射。云服务器位于 NAT 后时，将环境变量 WEBRTC_PUBLIC_IP 设为服务器公网 IPv4 地址。HTTP 反向代理继续使用原来的网页端口。

### 使用离线 Docker 镜像

从 Release 下载 linux/amd64 镜像后执行以下命令，将示例公网地址替换为实际服务器地址。

~~~bash
docker load -i ts3web-v2.3.1-docker-image-linux-amd64.tar.gz
docker run -d --name ts3web --restart unless-stopped \
  -p 127.0.0.1:3050:3050 \
  -p 40000-40099:40000-40099/udp \
  -e WEBRTC_PUBLIC_IP=203.0.113.10 \
  ts3web:2.3.1
~~~

将 HTTPS 反向代理指向本机 3050 端口。服务器防火墙和云安全组同时放行 UDP 40000–40099。每次更新镜像后重新创建容器，浏览器刷新页面以加载新前端。
