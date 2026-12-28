/**
 * 浏览器和语音网关共用的通信协议。
 *
 * 控制消息使用 JSON 文本帧。音频使用二进制帧，由固定的
 * 8 字节头和 48 kHz 单声道、有符号 16 位小端 PCM 样本组成。
 *
 *   0      type           1 表示音频
 *   1      codec          4 表示 Opus 语音（TeamSpeak 编解码编号）
 *   2..3   clientId       小端无符号 16 位说话者编号，上行为 0
 *   4..5   sampleCount    小端无符号 16 位后续 PCM 样本数
 *   6      flags          保留，填 0
 *   7      reserved       保留，填 0
 *
 * 浏览器双向传输 PCM，无需 WebCodecs 或 WebRTC。
 * AudioWorklet 采集麦克风音频，AudioBuffer 按计划播放下行音频。
 * Opus 仅用于网关与 TeamSpeak 服务器之间。
 */

export const PROTOCOL_VERSION = 1;
export const AUDIO_HEADER_BYTES = 8;
export const AUDIO_TYPE = 1;
export const SAMPLE_RATE = 48_000;
/** 48 kHz 下的 20 毫秒帧，符合 TeamSpeak Opus 语音的帧长要求。 */
export const FRAME_SAMPLES = 960;
export const OPUS_VOICE_CODEC = 4;

export interface ChannelInfo {
  id: number;
  parentId: number;
  /** 此频道排在该同级频道之后，0 表示排在最前。 */
  order: number;
  name: string;
  hasPassword: boolean;
  /** 新客户端是否默认进入该频道。 */
  isDefault: boolean;
  /** 在此频道发言所需的权限值（channel_needed_talk_power）。 */
  neededTalkPower?: number;
}

export interface MemberInfo {
  isStreaming?: boolean;
  id: number;
  nickname: string;
  channelId: number;
  uid?: string;
  /** 客户端头像文件的 MD5（client_flag_avatar），没有头像时省略。 */
  avatar?: string;
  inputMuted?: boolean;
  outputMuted?: boolean;
  away?: boolean;
  talkPower?: number;
  /** 优先发言者不受发言权限值限制。 */
  isPrioritySpeaker?: boolean;
  clientType?: number;
}

/** 服务器展示给访客的横幅、消息和图标。 */
export interface ServerPresentation {
  /** 服务器横幅地址（virtualserver_hostbanner_gfx_url），仅接受 HTTP 或 HTTPS。 */
  bannerUrl?: string;
  /** 欢迎消息（virtualserver_welcomemessage），每次连接显示一次。 */
  welcomeMessage?: string;
  /** 服务器公告（virtualserver_hostmessage）。 */
  hostMessage?: string;
  /** 服务器公告显示模式（virtualserver_hostmessage_mode）。 */
  hostMessageMode?: number;
  /** 服务器图标编号（virtualserver_icon_id），有图标时大于 0。 */
  iconId?: number;
}

export type ChatMode = "channel" | "server" | "private";

export interface ChatLine {
  from: string;
  fromId: number;
  message: string;
  mode: ChatMode;
  ts: number;
  /** 私聊对方的客户端编号。 */
  peerId?: number;
  /** 服务器生成的公告消息。 */
  system?: boolean;
  /** 聊天记录中的分隔项，例如切换频道提示。 */
  divider?: boolean;
  /** 成员加入或离开的通知。 */
  event?: "join" | "leave";
}

/** 客户端发往网关的消息。 */
type Candidate = {candidate:string; sdpMid:string|null; sdpMLineIndex:number|null};
type Signal = {op:"offer"|"answer";sdp:string} | {op:"ice";ice:Candidate} | {op:"close"};
export type ScreenCommand = {t:"screen";key:string} & (Signal | {op:"publish";audio:boolean;viewerLimit:number} | {op:"watch";id:string} | {op:"stop"});
export type ScreenEvent = {t:"screen"} & ({op:"list";supported:boolean;items:{id:string;clientId:number;name:string}[]} |
  ({key:string} & (Signal | {op:"request"|"ready"|"live"} | {op:"error";message:string})));

export type ClientMessage =
  | ScreenCommand
  | { t: "rtcOffer"; sdp: string }
  | {
      t: "join";
      nickname: string;
      host?: string;
      port?: number;
      /** 导出的 TeamSpeak 身份，访客重连时可保留原 UID。 */
      identity?: string;
    }
  | { t: "move"; channelId: number; password?: string }
  | { t: "chat"; message: string; mode: ChatMode; to?: number }
  | { t: "mic"; muted: boolean }
  | { t: "deafen"; on: boolean }
  | { t: "poke"; clientId: number; message: string }
  | { t: "ping"; at: number };

/** 网关发往客户端的消息。 */
export type ServerMessage =
  | ScreenEvent
  | { t: "rtcTrack"; clientId: number; mid: string }
  | { t: "rtcAnswer"; sdp: string }
  | { t: "rtcError"; message: string }
  | { t: "hello"; connectionId: string; protocol: number }
  | {
      t: "state";
      connectionId: string;
      selfId: number;
      nickname: string;
      serverName: string;
      server: ServerPresentation;
      identity: string;
      channels: ChannelInfo[];
      members: MemberInfo[];
    }
  | { t: "directory"; channels: ChannelInfo[]; members: MemberInfo[] }
  | ({ t: "chat" } & ChatLine)
  | { t: "speaking"; ids: number[] }
  | { t: "permission"; canSpeak: boolean; talkPower: number; neededTalkPower: number }
  | { t: "channelPassword"; channelId: number }
  | { t: "poked"; from: string; message: string }
  | { t: "status"; micMuted: boolean; deafened: boolean }
  | { t: "pong"; at: number; ts3Rtt?: number }
  | { t: "error"; message: string; fatal?: boolean }
  | { t: "closed"; reason: string };

export function encodeMessage(message: ServerMessage | ClientMessage): string {
  return JSON.stringify(message);
}

export function parseClientMessage(raw: string): ClientMessage | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== "object" || value === null) return null;
    const candidate = value as { t?: unknown };
    return typeof candidate.t === "string" ? (value as ClientMessage) : null;
  } catch {
    return null;
  }
}

export function parseServerMessage(raw: string): ServerMessage | null {
  try {
    const value = JSON.parse(raw) as unknown;
    if (typeof value !== "object" || value === null) return null;
    const candidate = value as { t?: unknown };
    return typeof candidate.t === "string" ? (value as ServerMessage) : null;
  } catch {
    return null;
  }
}

/** 将 PCM 样本封装成二进制音频帧。 */
export function encodeAudioFrame(
  clientId: number,
  codec: number,
  pcm: Int16Array,
): Uint8Array {
  const frame = new Uint8Array(AUDIO_HEADER_BYTES + pcm.length * 2);
  const view = new DataView(frame.buffer);
  frame[0] = AUDIO_TYPE;
  frame[1] = codec & 0xff;
  view.setUint16(2, clientId & 0xffff, true);
  view.setUint16(4, pcm.length & 0xffff, true);
  frame[6] = 0;
  frame[7] = 0;
  for (let i = 0; i < pcm.length; i += 1) {
    view.setInt16(AUDIO_HEADER_BYTES + i * 2, pcm[i] ?? 0, true);
  }
  return frame;
}

export interface AudioFrame {
  clientId: number;
  codec: number;
  pcm: Int16Array;
}

/** 解析二进制音频帧，格式无效时返回 null。 */
export function decodeAudioFrame(bytes: Uint8Array): AudioFrame | null {
  if (bytes.byteLength < AUDIO_HEADER_BYTES) return null;
  if (bytes[0] !== AUDIO_TYPE) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sampleCount = view.getUint16(4, true);
  if (sampleCount === 0) return null;
  if (bytes.byteLength !== AUDIO_HEADER_BYTES + sampleCount * 2) return null;
  const pcm = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    pcm[i] = view.getInt16(AUDIO_HEADER_BYTES + i * 2, true);
  }
  return { clientId: view.getUint16(2, true), codec: bytes[1] ?? OPUS_VOICE_CODEC, pcm };
}

export function toInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i += 1) {
    const sample = Math.max(-1, Math.min(1, input[i] ?? 0));
    out[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return out;
}

export function toFloat32(input: Int16Array): Float32Array {
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i += 1) {
    out[i] = (input[i] ?? 0) / 0x8000;
  }
  return out;
}
