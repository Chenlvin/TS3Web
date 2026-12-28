/**
 * 为每位发言者分配一个增益节点，依次播放短音频缓冲区。
 * 每块音频长 20 毫秒，以降低延迟。
 * 独立增益使每位成员的音量可以单独调节。
 */
import { SAMPLE_RATE } from "../../../shared/protocol";

import mixerUrl from "./mixer.worklet.js?url";

interface MemberOutput {
  gain: GainNode;
  nextTime: number;
  lastAt: number;
  sources: Set<AudioBufferSourceNode>;
  lead: number;
  stableFrames: number;
}

const START_LEAD_SECONDS = 0.04;
/** 超过待播上限时丢弃旧音频，避免延迟累积。 */
const MAX_BACKLOG_SECONDS = 0.5;
const IDLE_EVICT_MS = 20_000;

export class PlaybackEngine {
  readonly context: AudioContext;
  #master: GainNode;
  #analysers = new Map<number, AnalyserNode>();
  nativeLevels(): number[] {
    return [...this.#analysers.values()].map(analyser => {
      const samples = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(samples);
      return Math.sqrt(samples.reduce((sum,value) => sum+value*value,0)/samples.length);
    });
  }
  #streams = new Map<number, MediaStreamAudioSourceNode>();
  #nativeElements = new Map<number, HTMLAudioElement>();
  attachStream(id: number, stream: MediaStream): void {
    for (const [previous, source] of this.#streams) {
      if (previous !== id && source.mediaStream.getAudioTracks()[0]?.id === stream.getAudioTracks()[0]?.id) {
        source.disconnect();
        this.#streams.delete(previous);
        this.#analysers.get(previous)?.disconnect();
        this.#analysers.delete(previous);
        const element = this.#nativeElements.get(previous);
        if (element) { element.pause(); element.srcObject = null; element.remove(); }
        this.#nativeElements.delete(previous);
      }
    }
    this.#streams.get(id)?.disconnect();
    const previousElement = this.#nativeElements.get(id);
    if (previousElement) { previousElement.pause(); previousElement.srcObject = null; previousElement.remove(); }
    // 媒体元素驱动原生接收音轨的解码时钟，播放音量由增益节点统一控制。
    const element = document.createElement("audio");
    element.autoplay = true;
    element.volume = 0;
    element.srcObject = stream;
    element.setAttribute("playsinline","");
    element.hidden = true;
    document.body.append(element);
    this.#nativeElements.set(id,element);
    void element.play().catch(() => undefined);
    this.#clearPending(this.#member(id));
    const source = this.context.createMediaStreamSource(stream);
    const analyser = this.context.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser).connect(this.#member(id).gain);
    this.#analysers.get(id)?.disconnect();
    this.#analysers.set(id,analyser);
    this.#streams.set(id,source);
  }
  #mixer?: AudioWorkletNode;
  #members = new Map<number, MemberOutput>();
  #masterVolume = 1;
  #deafened = false;
  #prunedAt = 0;

  constructor() {
    this.context = createContext();
    this.#master = this.context.createGain();
    this.#master.gain.value = this.#masterVolume;
    this.#master.connect(this.context.destination);
  }

  async connectTransport(): Promise<MessagePort | undefined> {
    if (!this.context.audioWorklet || this.context.sampleRate !== SAMPLE_RATE) return;
    try {
      await this.context.audioWorklet.addModule(mixerUrl);
      this.#mixer = new AudioWorkletNode(this.context, "ts3web-mixer", {
        numberOfInputs: 0, outputChannelCount: [1],
      });
      this.#mixer.connect(this.#master);
      const channel = new MessageChannel();
      this.#mixer.port.postMessage({ port: channel.port1 }, [channel.port1]);
      return channel.port2;
    } catch {
      // 无法加载音频处理器时继续使用兼容播放路径。
      return;
    }
  }

  async resume(): Promise<void> {
    for (const element of this.#nativeElements.values()) void element.play().catch(() => undefined);
    if (this.context.state === "suspended") await this.context.resume().catch(() => undefined);
  }

  async setOutputDevice(deviceId: string): Promise<void> {
    const target = this.context as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (typeof target.setSinkId !== "function") return;
    await target.setSinkId(deviceId).catch(() => undefined);
  }

  setMasterVolume(volume: number): void {
    this.#masterVolume = clamp(volume);
    this.#master.gain.value = this.#deafened ? 0 : this.#masterVolume;
  }

  setDeafened(deafened: boolean): void {
    this.#deafened = deafened;
    this.#mixer?.port.postMessage({ muted: deafened });
    this.#master.gain.value = deafened ? 0 : this.#masterVolume;
    if (deafened) {
      for (const member of this.#members.values()) this.#clearPending(member);
    }
  }

  setMemberVolume(clientId: number, volume: number): void {
    this.#member(clientId).gain.gain.value = clamp(volume);
    if (this.#mixer) {
      this.#mixer.port.postMessage({ id: clientId, volume: clamp(volume) });
      return;
    }
    this.#member(clientId).gain.gain.value = clamp(volume);
  }

  /** 将网关发来的 PCM 交给对应成员的输出链路。 */
  push(clientId: number, pcm: Int16Array): void {
    if (this.#deafened || pcm.length === 0) return;
    const context = this.context;
    if (context.state === "suspended") void context.resume().catch(() => undefined);

    const member = this.#member(clientId);
    member.lastAt = Date.now();
    const now = context.currentTime;

    const buffer = context.createBuffer(1, pcm.length, SAMPLE_RATE);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i += 1) channel[i] = pcm[i]! / 32768;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(member.gain);

    if (member.nextTime - now > MAX_BACKLOG_SECONDS) {
      this.#clearPending(member);
    }
    if (member.nextTime > 0 && member.nextTime < now) {
      member.lead = Math.min(0.2, member.lead + 0.02);
      member.stableFrames = 0;
    } else if (member.nextTime > now && ++member.stableFrames >= 250) {
      member.lead = Math.max(START_LEAD_SECONDS, member.lead - 0.01);
      member.stableFrames = 0;
    }
    const start = member.nextTime > now ? member.nextTime : now + Math.max(member.lead, document.hidden ? 0.14 : START_LEAD_SECONDS);
    member.sources.add(source);
    source.start(start);
    member.nextTime = start + buffer.duration;

    source.onended = () => {
      member.sources.delete(source);
      source.disconnect();
    };

    this.#prune(Date.now());
  }

  removeMember(clientId: number): void {
    this.#streams.get(clientId)?.disconnect();
    this.#streams.delete(clientId);
    const element = this.#nativeElements.get(clientId);
    if (element) { element.pause(); element.srcObject = null; element.remove(); }
    this.#nativeElements.delete(clientId);
    this.#analysers.get(clientId)?.disconnect();
    this.#analysers.delete(clientId);
    this.#mixer?.port.postMessage({ remove: clientId });
    const member = this.#members.get(clientId);
    if (!member) return;
    this.#clearPending(member);
    member.gain.disconnect();
    this.#members.delete(clientId);
  }

  dispose(): void {
    this.#mixer?.disconnect();
    for (const clientId of [...this.#members.keys()]) this.removeMember(clientId);
    this.#master.disconnect();
    void this.context.close().catch(() => undefined);
  }

  #member(clientId: number): MemberOutput {
    const existing = this.#members.get(clientId);
    if (existing) return existing;
    const gain = this.context.createGain();
    gain.gain.value = 1;
    gain.connect(this.#master);
    const member: MemberOutput = { gain, nextTime: 0, lastAt: Date.now(), sources: new Set(), lead: START_LEAD_SECONDS, stableFrames: 0 };
    this.#members.set(clientId, member);
    return member;
  }

  #clearPending(member: MemberOutput): void {
    for (const source of member.sources) {
      source.onended = null;
      source.stop();
      source.disconnect();
    }
    member.sources.clear();
    member.nextTime = 0;
    member.stableFrames = 0;
  }

  #prune(now: number): void {
    if (now - this.#prunedAt < 5_000) return;
    this.#prunedAt = now;
    for (const [clientId, member] of this.#members) {
      if (!this.#streams.has(clientId) && now - member.lastAt > IDLE_EVICT_MS) this.removeMember(clientId);
    }
  }
}

function createContext(): AudioContext {
  try {
    return new AudioContext({ latencyHint: "balanced", sampleRate: SAMPLE_RATE });
  } catch {
    return new AudioContext({ latencyHint: "balanced" });
  }
}

function clamp(value: number): number {
  return Math.min(2, Math.max(0, Number.isFinite(value) ? value : 1));
}
