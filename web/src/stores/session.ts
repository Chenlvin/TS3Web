import { RtpSender } from "../voice/rtp-sender";
import { createScreens } from "../screens";
import { computed, ref, watch } from "vue";
import { defineStore } from "pinia";
import {
  decodeAudioFrame,
  encodeMessage,
  parseServerMessage,
  type ChannelInfo,
  type ChatLine,
  type ChatMode,
  type ClientMessage,
  type MemberInfo,
  type ServerMessage,
  type ServerPresentation,
} from "../../../shared/protocol";
import { MicrophoneCapture, MicrophonePermissionError } from "../voice/microphone";
import { VoiceSocket } from "../voice/voice-socket";
import { PlaybackEngine } from "../voice/playback";
import { diagnostics } from "../diagnostics";
import { formatServerMessage } from "../teamspeak-text";
import { channelDisplayName } from "../channel-name";
import {
  playChannelSwitch,
  playJoin,
  playLeave,
  playMemberJoin,
  playMemberLeave,
  playMessage,
  playMicToggle,
  playPoke,
  primeSfx,
} from "../voice/sfx";

export type Status = "idle" | "connecting" | "connected" | "closed" | "error" | "reconnecting";

export interface JoinForm {
  nickname: string;
  host?: string;
  port?: number;
}

interface Preferences {
  nickname: string;
  micDeviceId: string;
  outputDeviceId: string;
  masterVolume: number;
  micGain: number;
  denoise: boolean;
  memberVolumes: Record<string, number>;
}

const IDENTITY_KEY = "ts3web.identity";
const PREFS_KEY = "ts3web.prefs";
const PING_INTERVAL_MS = 5_000;
/** 单人音量范围为 0% 至 200%，100% 为原始音量。 */
const MEMBER_VOLUME_MIN = 0;
const MEMBER_VOLUME_MAX = 2;
const DEFAULT_PREFS: Preferences = {
  nickname: "",
  micDeviceId: "",
  outputDeviceId: "",
  masterVolume: 1,
  micGain: 1,
  denoise: false,
  memberVolumes: {},
};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...(JSON.parse(raw) as T) };
  } catch {
    return fallback;
  }
}

function socketUrl(): string {
  const scheme = location.protocol === "https:" ? "wss:" : "ws:";
  return `${scheme}//${location.host}/ws`;
}

export const useSessionStore = defineStore("session", () => {
  const status = ref<Status>("idle");
  const error = ref<string | null>(null);
  const toast = ref<string | null>(null);
  const pokes = ref<{ from: string; message: string }[]>([]);
  const microphonePermissionNotice = ref<string | null>(null);

  const serverName = ref("");
  const connectionId = ref("");
  const serverPresentation = ref<ServerPresentation>({});
  const welcomeOpen = ref(false);
  /** 缺少频道密码导致切换失败时设置。 */
  const passwordPromptChannelId = ref<number | null>(null);
  const selfId = ref(0);
  const nickname = ref("");
  const identity = ref(localStorage.getItem(IDENTITY_KEY) ?? "");
  const channels = ref<ChannelInfo[]>([]);
  const members = ref<MemberInfo[]>([]);
  const speakingIds = ref<number[]>([]);

  const micMuted = ref(false);
  const deafened = ref(false);
  const pingMs = ref<number | null>(null);
  const joinedAt = ref<number | null>(null);
  const selfSpeaking = ref(false);
  const micLevel = ref(0);

  const chat = ref<ChatLine[]>([]);
  /** 按聊天类型统计未读数，进退通知不计入。 */
  const unreadByMode = ref<Record<"server" | "channel", number>>({ server: 0, channel: 0 });
  const unreadDms = ref<Record<number, number>>({});
  const unread = computed(
    () =>
      unreadByMode.value.server +
      unreadByMode.value.channel +
      Object.values(unreadDms.value).reduce((sum, count) => sum + count, 0),
  );
  /** 聊天面板可见时为真。 */
  const chatVisible = ref(true);
  /** 从成员入口发起私聊时递增。 */
  const dmRequest = ref(0);
  /**
   * 默认显示服务器聊天和服务器公告。
   * 将所选聊天类型保存在状态仓库，
   * 以便组件重新挂载时恢复。
   */
  const chatMode = ref<ChatMode>("server");
  /** 当前私聊对象。 */
  const dmPeer = ref<number | null>(null);
  const dmContacts = ref<Record<number, MemberInfo>>({});
  const sentFrames = ref(0);
  const receivedFrames = ref(0);
  const prefs = ref<Preferences>({ ...DEFAULT_PREFS, ...readJson<Preferences>(PREFS_KEY, DEFAULT_PREFS) });
  const masterVolume = ref(prefs.value.masterVolume);
  const micGain = ref(prefs.value.micGain);
  const denoise = ref(prefs.value.denoise);
  const memberVolumes = ref<Record<string, number>>(
    Object.fromEntries(
      Object.entries(prefs.value.memberVolumes ?? {}).map(([key, value]) => [
        key,
        Math.min(MEMBER_VOLUME_MAX, Math.max(MEMBER_VOLUME_MIN, Number(value) || 1)),
      ]),
    ),
  );
  const micDeviceId = ref(prefs.value.micDeviceId);
  const outputDeviceId = ref(prefs.value.outputDeviceId);
  const inputDevices = ref<MediaDeviceInfo[]>([]);
  const outputDevices = ref<MediaDeviceInfo[]>([]);

  let socket: VoiceSocket | null = null;
  let reconnectForm: JoinForm | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let connectTimer: ReturnType<typeof setTimeout> | undefined;
  let retryCount = 0;
  let restoring = false;
  let manualEnd = true;
  let restoreChannel = 0;
  let resumeMicrophoneChannel = 0;
  let muteRestore: {micMuted:boolean;deafened:boolean} | null = null;
  const channelPasswords = new Map<number, string>();
  const reconnectMessage = ref("");
  const nativeTransport = ref(false);

  function cancelReconnect(): void {
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = undefined;
    if (connectTimer) clearTimeout(connectTimer);
    connectTimer = undefined;
  }

  function reconnect(reason: string): void {
    if (manualEnd || !reconnectForm) return;
    if (reconnectTimer) return;
    if (!restoreChannel || !restoring) restoreChannel = resumeMicrophoneChannel || currentChannel.value?.id || restoreChannel;
    cancelReconnect();
    teardown();
    restoring = true;
    status.value = "reconnecting";
    const delay = Math.min(15000, 1000 * 2 ** Math.min(retryCount++, 4));
    reconnectMessage.value = "连接已中断，正在自动重连…";
    error.value = reason;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      if (!manualEnd && reconnectForm) void connect(reconnectForm, true).catch(error => reconnect(String(error)));
    }, delay);
  }

  window.addEventListener("pagehide", () => {
    manualEnd = true;
    cancelReconnect();
    teardown();
  });

  let rtpSender: RtpSender | null = null;
  diagnostics.rtp = async () => rtpSender?.stats() ?? {state:"closed",packets:0};
  let microphone: MicrophoneCapture | null = null;
  let playback: PlaybackEngine | null = null;
  diagnostics.nativeAudio = () => ({state:playback?.context.state ?? "closed",levels:playback?.nativeLevels() ?? []});
  let pingTimer: number | null = null;
  let speakingTimer: number | null = null;
  let toastTimer: number | null = null;
  let audioGeneration = 0;
  /** 上次所在频道，用于播放切换提示音。 */
  let lastSelfChannelId = 0;

  const selfMember = computed(() => members.value.find((member) => member.id === selfId.value) ?? null);
  const currentChannel = computed(() => {
    const self = selfMember.value;
    return self ? channels.value.find((channel) => channel.id === self.channelId) ?? null : null;
  });

  /** 网关返回的发言权限结果。 */
  const canSpeakFromServer = ref<boolean | null>(null);
  const serverTalkPower = ref<number | null>(null);
  const serverNeededTalkPower = ref<number | null>(null);

  /**
   * TeamSpeak 允许客户端加入无权发言的频道，
   * 但会丢弃该客户端的语音。
   * 网关查询有效的 i_client_talk_power，
   * 查询返回前使用成员列表中的值。
   */
  const canSpeak = computed(() => {
    if (canSpeakFromServer.value !== null) return canSpeakFromServer.value;
    const channel = currentChannel.value;
    if (!channel) return true;
    const self = selfMember.value;
    if (self?.isPrioritySpeaker) return true;
    const needed = channel.neededTalkPower ?? 0;
    const power = self?.talkPower ?? 0;
    return power >= needed;
  });

  /** 使用同一套有效权限判断，包含成员列表回退。 */
  const speakBlocked = computed(() => !canSpeak.value);

  const talkPowerLabel = computed(() =>
    serverTalkPower.value !== null ? serverTalkPower.value : (selfMember.value?.talkPower ?? 0),
  );
  const neededTalkPowerLabel = computed(() =>
    serverNeededTalkPower.value !== null
      ? serverNeededTalkPower.value
      : (currentChannel.value?.neededTalkPower ?? 0),
  );
  const hasIdentity = computed(() => identity.value.length > 0);
  const serverIconUrl = computed(() => {
    const iconId = serverPresentation.value.iconId;
    if (!connectionId.value || !iconId) return null;
    const params = new URLSearchParams({ session: connectionId.value, v: String(iconId) });
    return `/api/media/icon?${params.toString()}`;
  });

  /** 头像地址，没有头像时返回 null。 */
  function avatarUrl(member: MemberInfo): string | null {
    if (!connectionId.value || !member.uid || !member.avatar) return null;
    const params = new URLSearchParams({
      session: connectionId.value,
      uid: member.uid,
      v: member.avatar,
    });
    return `/api/media/avatar?${params.toString()}`;
  }

  function dismissWelcome(): void {
    welcomeOpen.value = false;
  }

  function persistPrefs(): void {
    const next: Preferences = {
      nickname: prefs.value.nickname,
      micDeviceId: micDeviceId.value,
      outputDeviceId: outputDeviceId.value,
      masterVolume: masterVolume.value,
      micGain: micGain.value,
      denoise: denoise.value,
      memberVolumes: memberVolumes.value,
    };
    prefs.value = next;
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // 存储已满或不可用时仍可继续会话。
    }
  }

  const screens=createScreens(m=>socket?.send(JSON.stringify(m)),showToast);
  watch(status,s=>{ if(s!=="connected") screens.reset(); },{flush:"sync"});

  function showToast(message: string): void {
    toast.value = message;
    if (toastTimer) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toast.value = null;
    }, 4_000);
  }

  function volumeKey(member: MemberInfo): string {
    return member.uid && member.uid.length > 0 ? `uid:${member.uid}` : `id:${member.id}`;
  }

  function volumeFor(member: MemberInfo): number {
    return memberVolumes.value[volumeKey(member)] ?? 1;
  }

  function applyDirectory(nextChannels: ChannelInfo[], nextMembers: MemberInfo[]): void {
    for (const member of nextMembers) {
      const old = Object.values(dmContacts.value).find((entry) =>
        member.uid ? entry.uid === member.uid : entry.id === member.id,
      );
      if (!old) continue;
      if (old.id !== member.id) {
        chat.value = chat.value.map((line) => line.mode === "private" && line.peerId === old.id
          ? { ...line, peerId: member.id, ...(line.fromId === old.id ? { fromId: member.id } : {}) }
          : line);
        const counts = { ...unreadDms.value };
        counts[member.id] = (counts[member.id] ?? 0) + (counts[old.id] ?? 0);
        delete counts[old.id];
        unreadDms.value = counts;
        if (dmPeer.value === old.id) dmPeer.value = member.id;
        delete dmContacts.value[old.id];
      }
      dmContacts.value[member.id] = member;
    }
    const previousChannels = new Map<number, number>();
    for (const member of members.value) previousChannels.set(member.id, member.channelId);
    const previousSelfChannel = lastSelfChannelId;

    const previous = new Set(members.value.map((member) => member.id));
    channels.value = nextChannels;
    members.value = nextMembers;
    const alive = new Set(nextMembers.map((member) => member.id));
    for (const id of previous) {
      if (!alive.has(id)) {
        playback?.removeMember(id);
        speakingIds.value = speakingIds.value.filter((entry) => entry !== id);
      }
    }
    for (const member of nextMembers) {
      playback?.setMemberVolume(member.id, volumeFor(member));
    }

    const selfChannel = nextMembers.find((member) => member.id === selfId.value)?.channelId ?? 0;

    // 有成员加入或离开当前频道时播放短提示音。
    // 自己切换频道时只播放切换提示音，
    // 首次收到目录时也不播放成员提示音。
    if (
      selfChannel !== 0 &&
      previousSelfChannel !== 0 &&
      selfChannel === previousSelfChannel &&
      !deafened.value
    ) {
      let entered = false;
      let left = false;
      const present = new Set<number>();
      for (const member of nextMembers) {
        present.add(member.id);
        if (member.id === selfId.value) continue;
        const before = previousChannels.get(member.id);
        if (member.channelId === selfChannel && before !== selfChannel) entered = true;
        if (before === selfChannel && member.channelId !== selfChannel) left = true;
      }
      for (const [id, channelId] of previousChannels) {
        if (present.has(id) || id === selfId.value) continue;
        if (channelId === selfChannel) left = true;
      }
      if (entered) playMemberJoin(masterVolume.value);
      if (left) playMemberLeave(masterVolume.value);
    }

    // 收到新目录才确认切换成功，
    // 此时再播放提示音。
    const movedToAnotherChannel =
      selfChannel !== 0 && lastSelfChannelId !== 0 && selfChannel !== lastSelfChannelId;
    if (movedToAnotherChannel) {
      // 切换后自动进入对应的频道聊天，
      // 即使用户此前选过服务器聊天。
      chatMode.value = "channel";
      markChatRead("channel");
      const landed = channels.value.find((channel) => channel.id === selfChannel);
      chat.value = [
        ...chat.value,
        {
          from: "系统",
          fromId: 0,
          message: `已切换到「${channelDisplayName(landed?.name ?? "")}」`,
          mode: "channel" as const,
          ts: Date.now(),
          divider: true,
        },
      ].slice(-300);
      if (!deafened.value) playChannelSwitch(masterVolume.value);
    }
    if (selfChannel !== 0) lastSelfChannelId = selfChannel;
  }

  function handleMessage(message: ServerMessage): void {
    switch (message.t) {
      case "rtcTrack":
        rtpSender?.mapTrack(message.clientId,message.mid);
        return;
      case "screen": void screens.receive(message); break;
      case "rtcAnswer":
        void rtpSender?.answer(message.sdp).catch(() => { rtpSender?.close(); socket?.rtp(false); socket?.mute(micMuted.value || deafened.value); });
        return;
      case "rtcError":
        nativeTransport.value = false;
        rtpSender?.close();
        rtpSender?.mute(micMuted.value || deafened.value);
    socket?.rtp(rtpSender?.active ?? false);
    socket?.mute(micMuted.value || deafened.value);
        return;
      case "hello":
        connectionId.value = message.connectionId;
        return;
      case "state": {
        serverName.value = message.serverName;
        connectionId.value = message.connectionId;
        serverPresentation.value = message.server ?? {};
        welcomeOpen.value = Boolean(message.server?.welcomeMessage);
        selfId.value = message.selfId;
        nickname.value = message.nickname;
        if (message.identity && message.identity !== identity.value) {
          identity.value = message.identity;
          try {
            localStorage.setItem(IDENTITY_KEY, message.identity);
          } catch {
            // 保存失败只影响刷新后恢复身份。
          }
        }
        applyDirectory(message.channels, message.members);
        cancelReconnect();
        if (!restoring) { micMuted.value = false; deafened.value = false; }
        if (restoring) {
          muteRestore = {micMuted:micMuted.value,deafened:deafened.value};
          socket?.send(JSON.stringify({t:"mic",muted:micMuted.value}));
          socket?.send(JSON.stringify({t:"deafen",on:deafened.value}));
          if (restoreChannel && restoreChannel !== currentChannel.value?.id && message.channels.some(channel => channel.id === restoreChannel)) {
            resumeMicrophoneChannel = restoreChannel;
            socket?.send(JSON.stringify({t:"move",channelId:restoreChannel,password:channelPasswords.get(restoreChannel)}));
          }
        }
        restoring = false;
        retryCount = 0;
        reconnectMessage.value = "";
        status.value = "connected";
        joinedAt.value = Date.now();
        error.value = null;
        clearUnread();
        chatMode.value = "server";
        dmPeer.value = null;
        canSpeakFromServer.value = null;
        serverTalkPower.value = null;
        serverNeededTalkPower.value = null;
        // 服务器公告放在服务器聊天中，
        // 并按系统通知显示。
        const hostMessage = message.server?.hostMessage;
        if (hostMessage) {
          chat.value = [
            ...chat.value,
            {
              from: "服务器通知",
              fromId: 0,
              message: formatServerMessage(hostMessage),
              mode: "server",
              ts: Date.now(),
              system: true,
            },
          ];
        }
        playJoin(masterVolume.value);
        startPing();
        if (!resumeMicrophoneChannel) void startMicrophone();
        void refreshDevices();
        return;
      }
      case "directory":
        applyDirectory(message.channels, message.members);
        if (resumeMicrophoneChannel && currentChannel.value?.id === resumeMicrophoneChannel) {
          resumeMicrophoneChannel = 0;
          void startMicrophone();
        }
        return;
      case "chat": {
        if (message.mode === "private" && message.peerId != null) {
          const contact = members.value.find((member) => member.id === message.peerId);
          if (contact) dmContacts.value[contact.id] = contact;
        }
        const line: ChatLine = {
          from: message.from,
          fromId: message.fromId,
          message: message.message,
          mode: message.mode,
          ts: message.ts,
          system: message.system,
          divider: message.divider,
          event: message.event,
          peerId: message.peerId,
        };
        chat.value = [...chat.value, line].slice(-300);
        const fromSelf = message.fromId === selfId.value;
        // 成员进退通知只供记录，不标记未读或播放提示音。
        if (!fromSelf && !line.event && !line.divider && !line.system) {
          const peer = line.peerId ?? 0;
          const beingRead =
            chatVisible.value &&
            chatMode.value === line.mode &&
            (line.mode !== "private" || dmPeer.value === peer);
          if (!beingRead) {
            if (line.mode === "private") {
              unreadDms.value = { ...unreadDms.value, [peer]: (unreadDms.value[peer] ?? 0) + 1 };
            } else {
              unreadByMode.value = {
                ...unreadByMode.value,
                [line.mode]: unreadByMode.value[line.mode] + 1,
              };
            }
          }
          if (!deafened.value) playMessage(masterVolume.value);
        }
        return;
      }
      case "speaking":
        speakingIds.value = message.ids;
        return;
      case "status":
        if (muteRestore) {
          if (message.micMuted !== muteRestore.micMuted || message.deafened !== muteRestore.deafened) return;
          muteRestore = null;
        }
        micMuted.value = message.micMuted;
        deafened.value = message.deafened;
        playback?.setDeafened(message.deafened);
        return;
      case "pong": {
        // 将浏览器到网关与网关到 TeamSpeak 的往返延迟相加，
        // 得到用户实际等待的时间。
        const gatewayRtt = Date.now() - message.at;
        diagnostics.latency.gatewayMs = gatewayRtt;
        diagnostics.latency.teamspeakMs = message.ts3Rtt ?? null;
        pingMs.value = gatewayRtt + (message.ts3Rtt ?? 0);
        return;
      }
      case "permission":
        canSpeakFromServer.value = message.canSpeak;
        serverTalkPower.value = message.talkPower;
        serverNeededTalkPower.value = message.neededTalkPower;
        return;
      case "channelPassword":
        passwordPromptChannelId.value = message.channelId;
        return;
      case "poked":
        if (!deafened.value) playPoke(masterVolume.value);
        pokes.value.push({ from: message.from, message: message.message });
        return;
      case "error":
        if (message.fatal) {
          error.value = message.message;
          if (restoring && !/密码错误|封禁|身份被|权限不足/.test(message.message)) { reconnect(message.message); return; }
          manualEnd = true;
          cancelReconnect();
          status.value = "error";
          teardown();
        } else {
          showToast(message.message);
        }
        return;
      case "closed":
        if (!/踢出|封禁/.test(message.reason)) { reconnect(message.reason); return; }
        manualEnd = true;
        cancelReconnect();
        error.value = message.reason;
        status.value = "closed";
        teardown();
        return;
      default:
        return;
    }
  }

  function handleBinary(data: ArrayBuffer): void {
    const frame = decodeAudioFrame(new Uint8Array(data));
    if (!frame) return;
    receivedFrames.value += 1;
    playback?.push(frame.clientId, frame.pcm);
  }

  async function connect(form: JoinForm, retry = false): Promise<void> {
    if (status.value === "connecting" || status.value === "connected") return;
    cancelReconnect();
    const connectionGeneration = audioGeneration;
    if (!retry) { manualEnd = false; reconnectForm = {...form}; restoreChannel = 0; retryCount = 0; restoring = false; channelPasswords.clear(); }
    error.value = null;
    status.value = retry ? "reconnecting" : "connecting";
    if (!retry) chat.value = [];
    dmContacts.value = {};
    dmPeer.value = null;
    clearUnread();
    sentFrames.value = 0;
    receivedFrames.value = 0;

    prefs.value = { ...prefs.value, nickname: form.nickname };
    persistPrefs();

    // 在用户点击加入时创建音频上下文，
    // 避免浏览器的自动播放策略暂停播放。
    const engine = playback ??= new PlaybackEngine();
    engine.setMasterVolume(masterVolume.value);
    primeSfx();
    await engine.resume();
    if (outputDeviceId.value) await engine.setOutputDevice(outputDeviceId.value);
    if (manualEnd || connectionGeneration !== audioGeneration) return;
    const outputPort = await engine.connectTransport();
    if (manualEnd || connectionGeneration !== audioGeneration) { outputPort?.close(); return; }
    const ws = new VoiceSocket(socketUrl(), (sent, received, level) => {
      if (socket !== ws) return;
      sentFrames.value += sent;
      diagnostics.sentFrames += sent;
      receivedFrames.value += received;
      micLevel.value = level;
      diagnostics.micLevel = level;
      if (level > 0.015 && !micMuted.value && !deafened.value) {
        selfSpeaking.value = true;
        if (speakingTimer) window.clearTimeout(speakingTimer);
        speakingTimer = window.setTimeout(() => {
          selfSpeaking.value = false;
        }, 350);
      }
    });
    if (outputPort) ws.attach("playback", outputPort);
    socket = ws;

    connectTimer = setTimeout(() => { if (socket === ws) reconnect("连接语音网关超时"); }, 25000);
    ws.addEventListener("open", () => {
      if (socket !== ws || manualEnd) return;
      ws.send(
        JSON.stringify({
          t: "join",
          nickname: form.nickname,
          host: form.host, port: form.port,
          identity: identity.value || undefined,
        }),
      );
    });

    ws.addEventListener("message", (raw) => {
      if (socket !== ws || manualEnd) return;
      const event = raw as MessageEvent;
      if (typeof event.data === "string") {
        const message = parseServerMessage(event.data);
        if (message) handleMessage(message);
        return;
      }
      if (event.data instanceof ArrayBuffer) handleBinary(event.data);
    });

    ws.addEventListener("error", () => {
      if (socket === ws) reconnect("无法连接到语音网关");
    });
    ws.addEventListener("close", () => {
      if (socket === ws) reconnect("语音连接已中断");
    });
  }


  async function startMicrophone(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) {
      microphonePermissionNotice.value = "当前页面无法请求麦克风权限，请通过 HTTPS 或 localhost 访问后重新加入。";
      return;
    }
    const generation = ++audioGeneration;
    try {
      const capture = await MicrophoneCapture.start({
        deviceId: micDeviceId.value || undefined,
        gain: micGain.value,
        denoise: denoise.value,
        onDenoiseStatus: (mode) => {
          if (generation !== audioGeneration) return;
          diagnostics.denoise = mode;
        },
      });
      if (generation !== audioGeneration) {
        await capture.stop();
        return;
      }
      microphone = capture;
      rtpSender?.close();
      const rtc = new RtpSender(capture.mediaStream, text => socket?.send(text), active => {
        if (rtpSender === rtc) { nativeTransport.value = active; socket?.rtp(active); }
      }, (id,stream) => playback?.attachStream(id,stream));
      rtpSender = rtc;
      rtc.mute(micMuted.value || deafened.value);
      void rtc.start().catch(() => { if (rtpSender === rtc) { rtc.close(); socket?.rtp(false); socket?.mute(micMuted.value || deafened.value); } });
      socket?.attach("capture", capture.connectTransport(), micMuted.value || deafened.value);
    } catch (failure) {
      if (generation !== audioGeneration) return;
      if (failure instanceof MicrophonePermissionError) microphonePermissionNotice.value = failure.message;
      else showToast(failure instanceof Error ? failure.message : String(failure));
    }
  }

  async function restartMicrophone(): Promise<void> {
    socket?.rtp(false);
    rtpSender?.close();
    rtpSender = null;
    const old = microphone;
    microphone = null;
    await old?.stop();
    await startMicrophone();
  }

  function startPing(): void {
    stopPing();
    pingTimer = window.setInterval(() => {
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "ping", at: Date.now() }));
    }, PING_INTERVAL_MS);
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "ping", at: Date.now() }));
  }

  function stopPing(): void {
    if (pingTimer) window.clearInterval(pingTimer);
    pingTimer = null;
  }

  function teardown(): void {
    nativeTransport.value = false;
    rtpSender?.close();
    rtpSender = null;
    resumeMicrophoneChannel = 0;
    audioGeneration += 1;
    stopPing();
    if (speakingTimer) window.clearTimeout(speakingTimer);
    speakingTimer = null;
    const mic = microphone;
    microphone = null;
    void mic?.stop();
    playback?.dispose();
    playback = null;
    socket?.close();
    socket = null;
    connectionId.value = "";
    serverPresentation.value = {};
    welcomeOpen.value = false;
    passwordPromptChannelId.value = null;
    chatMode.value = "server";
    canSpeakFromServer.value = null;
    serverTalkPower.value = null;
    serverNeededTalkPower.value = null;
    lastSelfChannelId = 0;
    speakingIds.value = [];
    selfSpeaking.value = false;
    micLevel.value = 0;
    joinedAt.value = null;
    pingMs.value = null;
    if (status.value === "connected") status.value = "closed";
  }

  function leave(): void {
    manualEnd = true;
    muteRestore = null;
    reconnectForm = null;
    restoring = false;
    cancelReconnect();
    reconnectMessage.value = "";
    if (!deafened.value) playLeave(masterVolume.value);
    teardown();
    status.value = "idle";
    error.value = null;
    channels.value = [];
    members.value = [];
    selfId.value = 0;
    chat.value = [];
    dmContacts.value = {};
    dmPeer.value = null;
    clearUnread();
    serverName.value = "";
    connectionId.value = "";
    serverPresentation.value = {};
    welcomeOpen.value = false;
    passwordPromptChannelId.value = null;
    showToast("已退出服务器");
  }

  let lastMicSfxAt = 0;

  function toggleMic(): void {
    micMuted.value = !micMuted.value;
    socket?.mute(micMuted.value || deafened.value);
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "mic", muted: micMuted.value }));
    // 连续点击时避免提示音叠加。
    const now = performance.now();
    if (!deafened.value && now - lastMicSfxAt > 160) {
      lastMicSfxAt = now;
      playMicToggle(masterVolume.value, micMuted.value);
    }
  }

  function toggleDeafen(): void {
    deafened.value = !deafened.value;
    playback?.setDeafened(deafened.value);
    socket?.mute(micMuted.value || deafened.value);
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ t: "deafen", on: deafened.value }));
    if (deafened.value) selfSpeaking.value = false;
  }

  function move(channelId: number, password?: string): void {
    if (resumeMicrophoneChannel) resumeMicrophoneChannel = channelId;
    if (password) channelPasswords.set(channelId,password);
    if (socket?.readyState !== WebSocket.OPEN) return;
    // 切换时清除旧频道的权限结果。
    canSpeakFromServer.value = null;
    serverTalkPower.value = null;
    serverNeededTalkPower.value = null;
    socket.send(JSON.stringify({ t: "move", channelId, password: password || undefined }));
  }

  function sendChat(message: string, mode: ChatMode, to?: number): void {
    const text = message.trim();
    if (text.length === 0 || socket?.readyState !== WebSocket.OPEN) return;
    const target = mode === "private" ? (to ?? dmPeer.value ?? 0) : undefined;
    if (target !== undefined && target <= 0) return;
    socket.send(JSON.stringify({ t: "chat", message: text, mode, to: target }));
  }

  function poke(clientId: number, message = "来自网页客户端的问候"): void {
    if (socket?.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ t: "poke", clientId, message: message.slice(0, 100) }));
  }

  function setMemberVolume(member: MemberInfo, volume: number): void {
    const clamped = Math.min(MEMBER_VOLUME_MAX, Math.max(MEMBER_VOLUME_MIN, volume));
    memberVolumes.value = { ...memberVolumes.value, [volumeKey(member)]: clamped };
    playback?.setMemberVolume(member.id, clamped);
    persistPrefs();
  }

  function setMasterVolume(volume: number): void {
    masterVolume.value = Math.min(2, Math.max(0, volume));
    playback?.setMasterVolume(masterVolume.value);
    persistPrefs();
  }

  function setMicGain(gain: number): void {
    micGain.value = Math.min(2, Math.max(0, gain));
    microphone?.setGain(micGain.value);
    persistPrefs();
  }

  async function setDenoise(enabled: boolean): Promise<void> {
    if (denoise.value === enabled) return;
    denoise.value = enabled;
    persistPrefs();
    // 切换降噪时重建包含降噪节点的采集链路。
    if (status.value === "connected") await restartMicrophone();
  }

  function clearUnread(): void {
    unreadByMode.value = { server: 0, channel: 0 };
    unreadDms.value = {};
  }

  /** 清除指定聊天的未读提示，省略参数时全部清除。 */
  function markChatRead(mode?: ChatMode, peerId?: number | null): void {
    if (!mode) {
      clearUnread();
      return;
    }
    if (mode === "private") {
      if (peerId == null) {
        return;
      }
      const next = { ...unreadDms.value };
      delete next[peerId];
      unreadDms.value = next;
      return;
    }
    unreadByMode.value = { ...unreadByMode.value, [mode]: 0 };
  }

  function setChatVisible(visible: boolean): void {
    chatVisible.value = visible;
    // 只标记当前会话为已读。
    if (visible) markChatRead(chatMode.value, dmPeer.value);
  }

  /** 从成员列表或私聊标签打开私聊。 */
  function openPrivateChat(clientId: number): void {
    const contact = members.value.find((member) => member.id === clientId);
    if (contact) dmContacts.value[clientId] = contact;
    dmPeer.value = clientId;
    chatMode.value = "private";
    markChatRead("private", clientId);
    dmRequest.value += 1;
  }

  async function refreshDevices(): Promise<void> {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      inputDevices.value = devices.filter((device) => device.kind === "audioinput");
      outputDevices.value = devices.filter((device) => device.kind === "audiooutput");
    } catch {
      // 获得授权前可能无法列出设备，失败不影响使用。
    }
  }

  async function selectMicDevice(deviceId: string): Promise<void> {
    micDeviceId.value = deviceId;
    persistPrefs();
    await restartMicrophone();
  }

  /** 即使未点击加入，也保存最近一次有效昵称。 */
  function rememberNickname(value: string): void {
    if (!value || value === prefs.value.nickname) return;
    prefs.value = { ...prefs.value, nickname: value };
    persistPrefs();
  }

  async function selectOutputDevice(deviceId: string): Promise<void> {
    outputDeviceId.value = deviceId;
    persistPrefs();
    if (playback) await playback.setOutputDevice(deviceId);
  }

  return {
    status,
    error,
    toast,
    pokes,
    microphonePermissionNotice,
    reconnectMessage,
    nativeTransport,
    serverName,
    connectionId,
    serverPresentation,
    welcomeOpen,
    passwordPromptChannelId,
    serverIconUrl,
    avatarUrl,
    dismissWelcome,
    screens,
    selfId,
    nickname,
    identity,
    hasIdentity,
    channels,
    members,
    speakingIds,
    micMuted,
    deafened,
    pingMs,
    joinedAt,
    selfSpeaking,
    micLevel,
    chat,
    chatMode,
    dmPeer,
    dmRequest,
    chatVisible,
    unread,
    unreadByMode,
    unreadDms,
    dmContacts,
    sentFrames,
    receivedFrames,
    masterVolume,
    micGain,
    denoise,
    memberVolumes,
    micDeviceId,
    outputDeviceId,
    inputDevices,
    outputDevices,
    prefs,
    selfMember,
    currentChannel,
    canSpeak,
    speakBlocked,
    talkPowerLabel,
    neededTalkPowerLabel,
    connect,
    leave,
    toggleMic,
    toggleDeafen,
    move,
    sendChat,
    poke,
    setMemberVolume,
    setMasterVolume,
    setMicGain,
    setDenoise,
    rememberNickname,
    markChatRead,
    setChatVisible,
    openPrivateChat,
    refreshDevices,
    selectMicDevice,
    selectOutputDevice,
    volumeFor,
    showToast,
  };
});
