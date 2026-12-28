import { VoiceSender } from "./voice-sender";
/**
 * 网关使用的单个 TeamSpeak 3 连接封装。
 *
 * 频道树和成员列表以 SDK 的 view 为准。
 * 初始数据来自欢迎序列，
 * 此后由服务器通知更新，无需轮询。
 * 避免主动请求列表的额外字段，
 * 因为访客经常收到权限错误 2568。
 */
import { Client, downloadAvatar, downloadIcon, generateIdentitySync, parseIdentity } from "@honeybbq/teamspeak/client";
import type { Identity } from "@honeybbq/teamspeak/client";
import {
  Codec,
  asChannelID,
  asClientID,
  asIconID,
  escape,
  getOwnPermission,
  getChannelInfo,
  moveClient,
  permissionByName,
  pokeClient,
  updateClient,
  type Channel,
  type ClientEntry,
} from "@honeybbq/teamspeak";
import type { ChannelInfo, ChatLine, MemberInfo, ServerPresentation } from "../../shared/protocol";

export interface TsCallbacks {
  onVoice: (clientId: number, codec: number, data: Uint8Array) => void;
  onVoiceEnd: (clientId: number) => void;
  onChat: (line: ChatLine) => void;
  /** 成员加入或离开服务器，切换频道不计入。 */
  onMemberEvent: (kind: "join" | "leave", nickname: string) => void;
  onPoke: (from: string, message: string) => void;
  onDirectory: () => void;
  onDisconnected: (reason: string) => void;
  onWarning: (message: string) => void;
  /** 服务器推送了当前客户端的权限变化。 */
  onPermission: () => void;
}

export interface TsOptions {
  host: string;
  port: number;
  nickname: string;
  serverPassword?: string;
  identity?: string;
}

function toChannelInfo(channel: Channel): ChannelInfo {
  const neededTalkPower = channel.neededTalkPower;
  return {
    id: Number(channel.id),
    parentId: Number(channel.parentID),
    order: Number(channel.order),
    name: channel.name,
    hasPassword: channel.hasPassword,
    isDefault: channel.isDefault,
    neededTalkPower:
      typeof neededTalkPower === "number" && Number.isFinite(neededTalkPower) ? neededTalkPower : undefined,
  };
}

function toMemberInfo(entry: ClientEntry): MemberInfo {
  return {
    id: Number(entry.id),
    nickname: entry.nickname,
    isStreaming: entry.isStreaming === true,
    channelId: Number(entry.channelID),
    uid: entry.uid === undefined ? undefined : String(entry.uid),
    avatar: entry.avatar && entry.avatar.length > 0 ? entry.avatar : undefined,
    inputMuted: entry.isInputMuted,
    outputMuted: entry.isOutputMuted,
    away: entry.isAway,
    talkPower: entry.talkPower,
    isPrioritySpeaker: entry.isPrioritySpeaker,
    clientType: entry.type,
  };
}

const MAX_BANNER_URL_LENGTH = 2_048;
const MAX_MESSAGE_LENGTH = 4_096;

function normalizeBannerUrl(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_BANNER_URL_LENGTH) return undefined;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (url.username || url.password) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

function normalizeMessage(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const text = value.replace(/\0/g, "").replace(/\r\n?/g, "\n").trim();
  return text.length > 0 ? text.slice(0, MAX_MESSAGE_LENGTH) : undefined;
}

export class TsConnection {
  readonly nickname: string;
  selfId = 0;
  #client: Client;
  #callbacks: TsCallbacks;
  #identity: Identity;
  #connected = false;
  #voiceSender = new VoiceSender(frame => {
    if (this.#connected) this.#client.sendVoice(frame, Codec.OpusVoice);
  });
  #closing = false;
  /** 服务器在加入和权限变化时推送的有效 i_client_talk_power。 */
  #talkPowerFromServer: number | undefined;
  /** 记录已知成员编号，避免把订阅重放误判为新成员。 */
  #knownClients = new Set<number>();
  /** 等待初始频道订阅完成后再启用进退通知。 */
  #memberEventsArmed = false;

  constructor(options: TsOptions, callbacks: TsCallbacks) {
    this.nickname = options.nickname;
    this.#callbacks = callbacks;
    this.#identity = TsConnection.#resolveIdentity(options.identity);
    this.#client = new Client(this.#identity, `${options.host}:${options.port}`, options.nickname, {
      serverPassword: options.serverPassword,
      // 网关将掉线告知浏览器，由浏览器决定如何处理。
      // 自动重连会掩盖掉线并导致状态不同步。
      reconnect: undefined,
    });
    this.#attach();
  }

  static #resolveIdentity(exported: string | undefined): Identity {
    if (exported && exported.trim().length > 0) {
      try {
        return parseIdentity(exported.trim());
      } catch {
        // 本地身份损坏时仍允许加入。
      }
    }
    return generateIdentitySync(8);
  }

  get streamClient() { return this.#client; }

  get identity(): string {
    return this.#identity.export();
  }

  get connected(): boolean {
    return this.#connected;
  }

  get channelId(): number {
    return Number(this.#client.channelID);
  }

  get serverName(): string {
    const name = this.#client.view.serverName;
    return name.length > 0 ? name : "TeamSpeak 3 Server";
  }

  /** 语音连接到 TeamSpeak 服务器的实测往返延迟。 */
  get latencyMs(): number | undefined {
    const rtt = this.#client.roundTrip;
    return rtt && Number.isFinite(rtt.meanMs) ? Math.round(rtt.meanMs) : undefined;
  }

  get selfIsPrioritySpeaker(): boolean {
    return this.#client.view.self?.isPrioritySpeaker === true;
  }

  /** 当前频道所需的发言权限值。 */
  neededTalkPowerHere(): number {
    const self = this.#client.view.self;
    if (!self) return 0;
    const channel = this.#client.view.channels.get(self.channelID);
    return channel?.neededTalkPower ?? 0;
  }

  /**
   * 判断客户端能否发言时，向服务器获取有效权限值，
   * 并将 i_client_talk_power 与频道要求比较。
   * 否定权限可返回负值，即便频道要求为 0 也不满足。
   * 优先发言者不受此比较限制。
   */
  async speakPermission(): Promise<{ canSpeak: boolean; talkPower: number; neededTalkPower: number }> {
    let neededTalkPower = this.neededTalkPowerHere();
    const channelId = this.#client.view.self?.channelID;
    if (channelId !== undefined) {
      try {
        const channel = await getChannelInfo(this.#client, channelId);
        neededTalkPower = channel.neededTalkPower;
      } catch {
        // 部分服务器限制 channelinfo，此时采用目录中的值。
      }
    }
    let talkPower = this.#talkPowerFromServer ?? this.#client.view.self?.talkPower;
    if (this.#talkPowerFromServer === undefined) {
      try {
        const resolved = await getOwnPermission(this.#client, permissionByName("i_client_talk_power"));
        if (resolved && Number.isFinite(resolved.value)) talkPower = resolved.value;
      } catch {
        // 访客可能无法调用 permget（2568），此时采用服务器推送的值。
      }
    }
    const power = typeof talkPower === "number" && Number.isFinite(talkPower) ? talkPower : 0;
    return {
      canSpeak: this.selfIsPrioritySpeaker || power >= neededTalkPower,
      talkPower: power,
      neededTalkPower,
    };
  }

  /** 服务器公布的横幅、欢迎消息、公告和图标编号。 */
  presentation(): ServerPresentation {
    const server = this.#client.view.server;
    const iconId = this.#client.view.serverIconID;
    const mode = Number(server["virtualserver_hostmessage_mode"] ?? 0);
    return {
      bannerUrl: normalizeBannerUrl(server["virtualserver_hostbanner_gfx_url"]),
      welcomeMessage: normalizeMessage(server["virtualserver_welcomemessage"]),
      hostMessage: normalizeMessage(server["virtualserver_hostmessage"]),
      hostMessageMode: Number.isFinite(mode) && mode > 0 ? mode : undefined,
      iconId: iconId === undefined ? undefined : Number(iconId),
    };
  }

  /** 客户端头像文件的字节，没有头像时返回 undefined。 */
  async fetchAvatar(uid: string): Promise<Uint8Array | undefined> {
    if (!this.#connected) return undefined;
    try {
      const bytes = await downloadAvatar(this.#client, uid);
      return bytes && bytes.byteLength > 0 ? bytes : undefined;
    } catch {
      // 头像缺失、文件传输端口不可用或权限错误
      // 在页面上都按无头像处理。
      return undefined;
    }
  }

  /** 服务器图标的字节，没有图标时返回 undefined。 */
  async fetchIcon(iconId: number): Promise<Uint8Array | undefined> {
    if (!this.#connected) return undefined;
    try {
      const bytes = await downloadIcon(this.#client, asIconID(iconId));
      return bytes && bytes.byteLength > 0 ? bytes : undefined;
    } catch {
      return undefined;
    }
  }

  #attach(): void {
    const client = this.#client;

    client.on("voiceData", (event) => {
      if (event.data.length === 0) {
        this.#callbacks.onVoiceEnd(Number(event.clientID));
        return;
      }
      this.#callbacks.onVoice(Number(event.clientID), event.codec, event.data);
    });

    client.on("textMessage", (event) => {
      const targetMode = Number(event.targetMode);
      const invokerId = Number(event.invokerID);
      // 1 表示私聊，2 表示频道聊天，3 表示服务器聊天。
      const mode = targetMode === 3 ? "server" : targetMode === 2 ? "channel" : "private";
      // 私聊也会回显给发送方，双方都应
      // 将消息归到对方的会话下。
      const peerId =
        mode === "private"
          ? invokerId === this.selfId
            ? Number(event.targetID)
            : invokerId
          : undefined;
      this.#callbacks.onChat({
        from: event.invokerName,
        fromId: invokerId,
        message: event.message,
        mode,
        ts: Date.now(),
        peerId,
      });
    });

    // 服务器在此推送本客户端解析后的权限值。
    // 访客的 permget 可能因错误 2568 被拒绝，
    // 此时从推送中获取否定的发言权限值。
    // TS3 3.x 中，221 对应 i_client_talk_power。
    client.on("notification", (event: { name?: string; params?: Record<string, string> }) => {
      if (event?.name !== "notifyclientneededpermissions" || !event.params) return;
      if (Number(event.params.permid) !== 221) return;
      const value = Number(event.params.permvalue);
      if (!Number.isFinite(value)) return;
      this.#talkPowerFromServer = value;
      this.#callbacks.onPermission();
    });

    client.on("poked", (event) => {
      this.#callbacks.onPoke(event.invokerName, event.message);
    });

    const directoryChanged = (): void => this.#callbacks.onDirectory();
    client.on("clientEnter", (event) => {
      directoryChanged();
      const id = Number(event.id);
      if (event.type === 1) return; // ServerQuery 连接不算访客。
      // 订阅频道时会以 clientEnter 事件重放成员，
      // 此时 cfid=0，与新成员加入相同。
      // 名单中已有的成员应视为重放。
      if (this.#knownClients.has(id)) return;
      this.#knownClients.add(id);
      if (event.fromChannelID === undefined || Number(event.fromChannelID) !== 0) return;
      // 新订阅频道的成员重放没有专门标记，
      // 因此应等这批事件结束再发通知。
      if (!this.#memberEventsArmed) return;
      this.#callbacks.onMemberEvent("join", event.nickname);
    });
    client.on("clientLeave", (event) => {
      directoryChanged();
      // 离开服务器时 ctid 为 0，
      // 切换频道时则为目标频道编号。
      if (event.targetChannelID === undefined || Number(event.targetChannelID) !== 0) return;
      const id = Number(event.clientID);
      this.#knownClients.delete(id);
      const entry = event.previous;
      if (!entry || entry.type === 1 || !entry.nickname) return;
      if (!this.#memberEventsArmed) return;
      this.#callbacks.onMemberEvent("leave", entry.nickname);
    });
    client.on("clientMoved", (event) => {
      directoryChanged();
      if (Number(event.clientID) === this.selfId) {
        this.#talkPowerFromServer = undefined;
        this.#callbacks.onPermission();
      }
    });
    client.on("clientUpdated", directoryChanged);
    client.on("channelCreated", directoryChanged);
    client.on("channelEdited", directoryChanged);
    client.on("channelMoved", directoryChanged);
    client.on("channelDeleted", directoryChanged);

    client.on("disconnected", (event) => {
      if (this.#closing) return;
      this.#voiceSender.clear();
      this.#connected = false;
      this.#callbacks.onDisconnected(event.error?.message ?? "与 TeamSpeak 服务器的连接已断开");
    });

    client.on("kicked", (event) => {
      if (this.#closing) return;
      this.#connected = false;
      const reason = event.reasonMessage.length > 0 ? event.reasonMessage : "未提供原因";
      this.#callbacks.onDisconnected(`被服务器踢出：${reason}`);
    });
  }

  async connect(): Promise<void> {
    try {
      await this.#client.connect({ signal: AbortSignal.timeout(20_000) });
    } catch (error) {
      throw new Error(describeError(error));
    }
    this.selfId = Number(this.#client.clientID);
    this.#connected = true;
    // 欢迎序列在握手之后才完成，
    // 完成前频道树和成员列表仍为空。
    try {
      await this.#client.view.whenReady({ signal: AbortSignal.timeout(10_000) });
    } catch {
      this.#callbacks.onWarning("频道列表尚未就绪，继续使用已收到的部分数据");
    }

    // 欢迎序列中的成员已在线，
    // 仅为后续加入的访客发送服务器聊天通知。
    for (const entry of this.#client.view.clients.values()) {
      this.#knownClients.add(Number(entry.id));
    }

    // 尝试显示所有频道的成员，与桌面客户端一致。
    // 若服务器拒绝，当前频道成员仍可显示。
    try {
      await this.#client.exec("channelsubscribeall", { timeoutMs: 5_000 });
    } catch {
      this.#callbacks.onWarning("服务器不允许订阅全部频道，成员列表可能只包含当前频道");
    }

    // 订阅后立即收到其他频道的成员重放，
    // 等这批事件结束后再启用通知。
    const arm = setTimeout(() => {
      this.#memberEventsArmed = true;
    }, 1_500);
    arm.unref?.();
  }

  channels(): ChannelInfo[] {
    return [...this.#client.view.channels.values()].map(toChannelInfo);
  }

  members(): MemberInfo[] {
    return [...this.#client.view.clients.values()]
      // client_type 为 1 表示 ServerQuery，桌面客户端不显示此类连接。
      .filter((entry) => entry.type !== 1)
      .map(toMemberInfo);
  }

  async move(channelId: number, password?: string): Promise<void> {
    if (!this.#connected) throw new Error("尚未连接到 TeamSpeak 服务器");
    // 频道可能覆盖权限，切换后服务器会重新推送，
    // 因此先清除旧的权限结果。
    this.#talkPowerFromServer = undefined;
    this.#voiceSender.clear();
    await moveClient(
      this.#client,
      asClientID(this.selfId),
      asChannelID(channelId),
      password ? { password } : undefined,
    );
  }

  async setInputMuted(muted: boolean): Promise<void> {
    if (!this.#connected) return;
    if (muted) this.#voiceSender.clear();
    await updateClient(this.#client, { isInputMuted: muted });
  }

  async setOutputMuted(muted: boolean): Promise<void> {
    if (!this.#connected) return;
    if (muted) this.#voiceSender.clear();
    await updateClient(this.#client, { isOutputMuted: muted });
  }

  async sendChat(message: string, mode: "channel" | "server" | "private", to?: number): Promise<void> {
    if (!this.#connected) throw new Error("尚未连接到 TeamSpeak 服务器");
    if (mode === "private") {
      if (!Number.isFinite(to) || (to ?? 0) <= 0) throw new Error("私聊对象无效");
      await this.#client.exec(`sendtextmessage targetmode=1 target=${Math.trunc(to as number)} msg=${escape(message)}`);
      return;
    }
    const targetMode = mode === "server" ? 3 : 2;
    await this.#client.exec(`sendtextmessage targetmode=${targetMode} msg=${escape(message)}`);
  }

  async poke(clientId: number, message: string): Promise<void> {
    if (!this.#connected) throw new Error("尚未连接到 TeamSpeak 服务器");
    await pokeClient(this.#client, asClientID(clientId), message);
  }

  /** 向服务器发送一帧已编码的 Opus 音频。 */
  sendOpus(frame: Uint8Array): void {
    if (!this.#connected) return;
    this.#voiceSender.push(frame);
  }

  async disconnect(): Promise<void> {
    this.#voiceSender.clear();
    this.#closing = true;
    this.#connected = false;
    try {
      await this.#client.disconnect({ reasonMessage: "Web client left" });
    } catch {
      // 连接已结束，只需清理传输层。
    }
  }
}

export function describeError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "number") {
      if (code === 1028) return "服务器密码错误";
      if (code === 781) return "频道密码错误";
      if (code === 520) return "身份被服务器拒绝";
      if (code === 3329) return "连接被拒绝：这个 IP 被服务器临时封禁（短时间内连接过于频繁）";
      if (code === 2817 || code === 4354) return "服务器已满";
      if (code === 524) return "操作过于频繁，请稍后再试";
      if (code === 2568) return "权限不足";
      if (code === 2563) return "昵称已被占用";
      if (code === 1029) return "昵称长度不合法";
    }
    return error.message;
  }
  return String(error);
}
