import { packetSamples } from "./opus";
import { RtpUplink } from "./rtp-uplink";
/**
 * 每个浏览器会话包含一个 WebSocket、独立的 TeamSpeak 客户端
 * 及连接两端的音频转换逻辑。
 *
 * 浏览器通过 WebSocket 双向传输 48 kHz 单声道 PCM。
 * Opus 仅用于 TeamSpeak 一侧，浏览器无需 WebCodecs 或 WebRTC。
 * 每位发言者使用独立的解码器和音频流。
 */
import { randomUUID } from "node:crypto";
import type { WebSocket } from "ws";
import {
  FRAME_SAMPLES,
  decodeAudioFrame,
  encodeAudioFrame,
  encodeMessage,
  parseClientMessage,
  type ChannelInfo,
  type ChatLine,
  type ClientMessage,
  type MemberInfo,
  type ServerMessage,
} from "../../shared/protocol";
import { Screens } from "./screens";
import { AudioCodecWorker } from "./audio-codec-worker";
import { config } from "./config";
import { TsConnection, describeError, type TsOptions } from "./teamspeak";

/** 最后一帧到达后，发言标记继续显示的时长。 */
const SPEAKING_HOLD_MS = 400;
const DIRECTORY_DEBOUNCE_MS = 120;
/** 客户端处理不过来时停止排队发送下行音频。 */
const MAX_DOWNLINK_BUFFERED_BYTES = 48_000;
/** 头像和服务器图标很少变化，按会话短暂缓存。 */
const MEDIA_CACHE_MS = 5 * 60_000;
const MAX_CACHED_AVATARS = 64;
/** 连续点击麦克风时合并 clientupdate，避免触发 TS3 限流。 */
const MUTE_COMMAND_DEBOUNCE_MS = 300;

type MediaEntry = { bytes: Uint8Array | undefined; at: number };

export class VoiceSession {
  readonly id = randomUUID();
  readonly remoteAddress: string;
  #ws: WebSocket;
  #rtp?: RtpUplink;
  #rtpNegotiating = false;
  #screens?: Screens;
  #ts: TsConnection | null = null;
  #codecs: AudioCodecWorker | null = null;
  #lastCodecUse = 0;
  #avatarPending = new Map<string, Promise<Uint8Array | undefined>>();
  #avatarCache = new Map<string, MediaEntry>();
  #iconCache = new Map<number, MediaEntry>();
  #speaking = new Map<number, number>();
  #lastSpeaking: number[] = [];
  #directoryTimer: NodeJS.Timeout | null = null;
  #speakingTimer: NodeJS.Timeout | null = null;
  #permissionTimer: NodeJS.Timeout | null = null;
  #muteTimers = new Map<"input" | "output", NodeJS.Timeout>();
  #joinTimer: NodeJS.Timeout | null = null;
  #lastDirectoryJson = "";
  #micMuted = false;
  #deafened = false;
  #joined = false;
  #closed = false;
  #pendingJoin: Promise<void> | null = null;
  #warnings: string[] = [];

  constructor(ws: WebSocket, remoteAddress: string) {
    this.#ws = ws;
    this.remoteAddress = remoteAddress;
    this.#joinTimer = setTimeout(() => {
      if (!this.#joined) this.#close("连接超时：未在限定时间内完成登录");
    }, 30_000);
  }

  get joined(): boolean {
    return this.#joined;
  }

  async handleText(raw: string): Promise<void> {
    const message = parseClientMessage(raw);
    if (!message) {
      this.#error("无法解析的控制消息");
      return;
    }
    switch (message.t) {
      case "screen":
        if(raw.length <= 65536) await this.#screens?.handle(message);
        return;
      case "rtcOffer":
        if (!this.#joined || this.#rtpNegotiating || typeof message.sdp !== "string" || message.sdp.length > 65536) return;
        this.#rtpNegotiating = true;
        this.#rtp?.close();
        try {
          this.#rtp = new RtpUplink(data => { if (this.#audioAllowed()) this.#ts?.sendOpus(data); }, (clientId,mid) => this.#send({t:"rtcTrack",clientId,mid}));
          const sdp = await this.#rtp.answer(message.sdp);
          if (!this.#closed) this.#send({t:"rtcAnswer",sdp});
        } catch { this.#rtp?.close(); this.#rtp = undefined; this.#send({t:"rtcError",message:"WebRTC 连接失败，使用兼容语音"}); }
        finally { this.#rtpNegotiating = false; }
        return;
      case "join":
        await this.#join(message);
        return;
      case "ping":
        this.#send({ t: "pong", at: message.at, ts3Rtt: this.#ts?.latencyMs });
        return;
      case "move":
        await this.#guard(async () => {
          try {
            await this.#requireTs().move(message.channelId, message.password);
          } catch (failure) {
            // 错误 781 表示服务器要求频道密码，此时应显示输入提示。
            // 管理员或拥有跳过频道密码权限的客户端
            // 不会进入此分支（b_channel_join_ignore_password）。
            if ((failure as { code?: number }).code === 781) {
              this.#send({ t: "channelPassword", channelId: message.channelId });
              return;
            }
            throw failure;
          }
          await this.#refreshPermission();
        });
        return;
      case "chat":
        await this.#guard(async () => {
          try {
            await this.#requireTs().sendChat(message.message, message.mode, message.to);
          } catch (failure) {
            if (message.mode === "server" && describeError(failure) === "权限不足") {
              throw new Error("当前身份无权发送服务器消息，请切换到「频道」聊天");
            }
            throw failure;
          }
        });
        return;
      case "mic":
        await this.#setMicMuted(message.muted);
        return;
      case "deafen":
        await this.#setDeafened(message.on);
        return;
      case "poke":
        await this.#guard(() => this.#requireTs().poke(message.clientId, message.message));
        return;
      default:
        this.#error("未知的控制消息");
    }
  }

  /** 向当前会话的 WebSocket 发送一条控制消息。 */
  send(message: ServerMessage): void {
    this.#send(message);
  }

  handleBinary(data: Uint8Array): void {
    if (!this.#ts || !this.#audioAllowed() || this.#rtp?.peer.connectionState === "connected") return;
    if (data.length > 8 && data[0] === 1 && data[1] === 4 && data[6] === 1) {
      const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
      if (header.getUint16(2, true) === 0 && header.getUint16(4, true) === data.length - 8 && data.length <= 492) {
        this.#ts.sendOpus(data.subarray(8));
      }
      return;
    }

    const frame = decodeAudioFrame(data);
    if (!frame || frame.clientId !== 0) return;
    if (frame.pcm.length === 0 || frame.pcm.length > FRAME_SAMPLES * 3) return;
    try {
      this.#lastCodecUse = Date.now();
      this.#codecs ??= new AudioCodecWorker();
      void this.#codecs.request("encode",frame.pcm).then(encoded => {
        if (!this.#closed && this.#audioAllowed() && encoded?.byteLength) this.#ts?.sendOpus(encoded as Uint8Array);
      });
    } catch (error) {
      this.#error(`语音编码失败：${describeError(error)}`);
    }
  }

  #audioAllowed(): boolean {
    return this.#joined && !this.#micMuted && !this.#deafened && this.#ws.readyState === 1;
  }

  async #join(message: Extract<ClientMessage, { t: "join" }>): Promise<void> {
    if (this.#joined) {
      this.#error("该连接已经加入过服务器");
      return;
    }
    if (this.#pendingJoin) return;
    this.#pendingJoin = this.#doJoin(message).finally(() => {
      this.#pendingJoin = null;
    });
    await this.#pendingJoin;
  }

  async #doJoin(message: Extract<ClientMessage, { t: "join" }>): Promise<void> {
    const nickname = message.nickname.trim().slice(0, 30) || "网页访客";
    const host = typeof message.host === "string" ? message.host.trim() : "";
    const port = message.port;
    if (!host || /[\s/\\?#@]/.test(host) || !Number.isInteger(port) || port! < 1 || port! > 65535) {
      this.#error("请输入有效的服务器地址和端口（1–65535）", true);
      return;
    }

    // 使用当前模式选定的连接目标。
    const options: TsOptions = {
      host,
      port: port!,
      nickname,
      serverPassword: undefined,
      identity: message.identity,
    };

    const ts = new TsConnection(options, {
      onVoice: (clientId, codec, data) => this.#onVoice(clientId, codec, data),
      onVoiceEnd: (clientId) => this.#onVoiceEnd(clientId),
      onChat: (line) => this.#send({ t: "chat", ...line }),
      onMemberEvent: (kind, nickname) =>
        this.#send({
          t: "chat",
          from: "系统",
          fromId: 0,
          message: kind === "join" ? `${nickname} 加入了服务器` : `${nickname} 退出了服务器`,
          mode: "server",
          ts: Date.now(),
          event: kind,
        }),
      onPoke: (from, pokeMessage) => this.#send({ t: "poked", from, message: pokeMessage }),
      onPermission: () => void this.#refreshPermission(),
      onDirectory: () => this.#scheduleDirectory(),
      onDisconnected: (reason) => this.#close(reason),
      onWarning: (warning) => {
        this.#warnings.push(warning);
      },
    });

    try {
      await ts.connect();
    } catch (error) {
      this.#error(describeError(error), true);
      return;
    }

    if (this.#closed) {
      await ts.disconnect();
      return;
    }

    this.#ts = ts;
    this.#joined = true;
    this.#codecs = null;
    if (this.#joinTimer) {
      clearTimeout(this.#joinTimer);
      this.#joinTimer = null;
    }

    this.#send({
      t: "state",
      connectionId: this.id,
      selfId: ts.selfId,
      nickname: ts.nickname,
      serverName: ts.serverName,
      server: ts.presentation(),
      identity: ts.identity,
      channels: ts.channels(),
      members: ts.members(),
    });
    this.#screens = new Screens(ts.streamClient, event => this.#send(event));
    this.#lastDirectoryJson = JSON.stringify({ channels: ts.channels(), members: ts.members() });
    // 本客户端不会收到自己的加入事件，因此在此补发通知。
    this.#send({
      t: "chat",
      from: "系统",
      fromId: 0,
      message: `${ts.nickname} 加入了服务器`,
      mode: "server",
      ts: Date.now(),
      event: "join",
    });
    this.#send({ t: "status", micMuted: this.#micMuted, deafened: this.#deafened });
    void this.#refreshPermission();
    if (!this.#permissionTimer) {
      // 组权限可能在连接期间改变，因此定期复查。
      this.#permissionTimer = setInterval(() => void this.#refreshPermission(), 30_000);
      this.#permissionTimer.unref?.();
    }
    for (const warning of this.#warnings.splice(0)) this.#error(warning);
  }

  /** 查询本客户端在当前频道能否发言。 */
  async #refreshPermission(): Promise<void> {
    const ts = this.#ts;
    if (!ts) return;
    try {
      const permission = await ts.speakPermission();
      this.#send({ t: "permission", ...permission });
    } catch {
      // 查询被拒绝时使用客户端的回退判断。
    }
  }

  /** 通过当前连接获取同一服务器成员的头像字节。 */
  async avatar(uid: string): Promise<Uint8Array | undefined> {
    const ts = this.#ts;
    if (!ts || uid.length === 0 || uid.length > 128) return undefined;
    const now = Date.now();
    const cached = this.#avatarCache.get(uid);
    if (cached && now - cached.at < MEDIA_CACHE_MS) return cached.bytes;

    const pending = this.#avatarPending.get(uid);
    if (pending) return pending;
    const request = ts.fetchAvatar(uid);
    this.#avatarPending.set(uid, request);
    let bytes: Uint8Array | undefined;
    try { bytes = await request; }
    finally { this.#avatarPending.delete(uid); }
    if (this.#closed) return bytes;
    if (this.#avatarCache.size >= MAX_CACHED_AVATARS) {
      const oldest = [...this.#avatarCache.entries()].sort((left, right) => left[1].at - right[1].at)[0];
      if (oldest) this.#avatarCache.delete(oldest[0]);
    }
    this.#avatarCache.set(uid, { bytes, at: now });
    return bytes;
  }

  /** 获取服务器图标，未公布图标时返回 undefined。 */
  async icon(): Promise<Uint8Array | undefined> {
    const ts = this.#ts;
    if (!ts) return undefined;
    const iconId = ts.presentation().iconId;
    if (!iconId) return undefined;

    const now = Date.now();
    const cached = this.#iconCache.get(iconId);
    if (cached && now - cached.at < MEDIA_CACHE_MS) return cached.bytes;

    const bytes = await ts.fetchIcon(iconId);
    if (!bytes) return undefined;
    this.#iconCache.set(iconId, { bytes, at: now });
    return bytes;
  }

  #onVoice(clientId: number, codec: number, data: Uint8Array): void {
    if (this.#closed || this.#deafened) return;
    this.#speaking.set(clientId, Date.now());
    this.#speakingTimer ??= setInterval(() => this.#tickSpeaking(), 100);
    if (this.#ws.readyState !== 1) return;
    if ((codec === 4 || codec === 5) && packetSamples(data) === 960 && this.#rtp?.forward(clientId,data)) {
      if (this.#codecs && Date.now() - this.#lastCodecUse > 30000) {
        this.#codecs.close();
        this.#codecs = null;
      }
      return;
    }
    if (this.#ws.bufferedAmount > MAX_DOWNLINK_BUFFERED_BYTES) return;
    this.#lastCodecUse = Date.now();
    this.#codecs ??= new AudioCodecWorker();
    void this.#codecs.request("decode",data,clientId).then(result => {
      if (this.#closed || this.#deafened || !(result instanceof Int16Array) || this.#ws.readyState !== 1) return;
      if (this.#ws.bufferedAmount > MAX_DOWNLINK_BUFFERED_BYTES) return;
      this.#ws.send(encodeAudioFrame(clientId,codec,result));
    });
  }

  #onVoiceEnd(clientId: number): void {
    this.#speaking.set(clientId, Date.now());
  }

  async #setMicMuted(muted: boolean): Promise<void> {
    this.#micMuted = muted;
    // 音频开关立即生效，发送给 TeamSpeak 的命令合并执行，
    // 避免连续点击触发服务器的限流错误 524。
    this.#queueMuteCommand("input");
    this.#send({ t: "status", micMuted: this.#micMuted, deafened: this.#deafened });
  }

  async #setDeafened(on: boolean): Promise<void> {
    this.#deafened = on;
    this.#queueMuteCommand("input");
    this.#queueMuteCommand("output");
    this.#send({ t: "status", micMuted: this.#micMuted, deafened: this.#deafened });
  }

  /**
   * 静音状态只在连续操作结束后同步给 TeamSpeak。
   * 每次操作都重置计时器，
   * 最终只发送一次包含最终状态的命令。
   * 若命令被拒绝（例如 524），下次操作会重试，无需弹出提示。
   */
  #queueMuteCommand(kind: "input" | "output"): void {
    const pending = this.#muteTimers.get(kind);
    if (pending) clearTimeout(pending);
    const timer = setTimeout(() => {
      this.#muteTimers.delete(kind);
      const ts = this.#ts;
      if (!ts) return;
      const muted = kind === "input" ? this.#micMuted || this.#deafened : this.#deafened;
      const command = kind === "input" ? ts.setInputMuted(muted) : ts.setOutputMuted(muted);
      void command.catch(() => undefined);
    }, MUTE_COMMAND_DEBOUNCE_MS);
    timer.unref?.();
    this.#muteTimers.set(kind, timer);
  }

  #scheduleDirectory(): void {
    if (this.#directoryTimer || !this.#ts) return;
    this.#directoryTimer = setTimeout(() => {
      this.#directoryTimer = null;
      const ts = this.#ts;
      if (!ts) return;
      const channels: ChannelInfo[] = ts.channels();
      const members: MemberInfo[] = ts.members();
      const snapshot = JSON.stringify({ channels, members });
      if (snapshot === this.#lastDirectoryJson) return;
      this.#lastDirectoryJson = snapshot;
      this.#send({ t: "directory", channels, members });
    }, DIRECTORY_DEBOUNCE_MS);
  }

  #tickSpeaking(): void {
    if (this.#speaking.size === 0 && this.#lastSpeaking.length === 0) return;
    const now = Date.now();
    for (const [clientId, last] of this.#speaking) {
      if (now - last > SPEAKING_HOLD_MS) this.#speaking.delete(clientId);
    }
    const ids = [...this.#speaking.keys()].sort((a, b) => a - b);
    if (ids.length === this.#lastSpeaking.length && ids.every((id, index) => id === this.#lastSpeaking[index])) {
      return;
    }
    this.#lastSpeaking = ids;
    if (ids.length === 0 && this.#speakingTimer) {
      clearInterval(this.#speakingTimer);
      this.#speakingTimer = null;
    }
    if (ids.length > 0 || this.#lastDirectoryJson.length > 0) {
      this.#send({ t: "speaking", ids });
    }
  }

  #requireTs(): TsConnection {
    if (!this.#ts) throw new Error("尚未连接到 TeamSpeak 服务器");
    return this.#ts;
  }

  async #guard(run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (error) {
      this.#error(describeError(error));
    }
  }

  #send(message: ServerMessage): void {
    if (this.#ws.readyState !== 1) return;
    this.#ws.send(encodeMessage(message));
  }

  #error(message: string, fatal = false): void {
    this.#send({ t: "error", message, fatal });
    if (fatal) this.#close(message);
  }

  #close(reason: string): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#send({ t: "closed", reason });
    } catch {
      // 连接已断开。
    }
    this.dispose();
    try {
      this.#ws.close(4001, "session closed");
    } catch {
      // 连接已关闭。
    }
  }

  dispose(): void {
    this.#closed = true;
    this.#rtp?.close();
    this.#rtp = undefined;
    if (this.#speakingTimer) clearInterval(this.#speakingTimer);
    if (this.#permissionTimer) clearInterval(this.#permissionTimer);
    for (const timer of this.#muteTimers.values()) clearTimeout(timer);
    this.#muteTimers.clear();
    if (this.#directoryTimer) clearTimeout(this.#directoryTimer);
    if (this.#joinTimer) clearTimeout(this.#joinTimer);
    this.#speakingTimer = null;
    this.#permissionTimer = null;
    this.#directoryTimer = null;
    this.#joinTimer = null;
    this.#codecs?.close();
    this.#codecs = null;
    this.#avatarPending.clear();
    this.#avatarCache.clear();
    this.#iconCache.clear();

    const ts = this.#ts;
    this.#screens?.dispose();
    this.#screens = undefined;
    this.#ts = null;
    this.#joined = false;
    void ts?.disconnect();
  }

  noteClosed(): void {
    this.dispose();
  }
}
