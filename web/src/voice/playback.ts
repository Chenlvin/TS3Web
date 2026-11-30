/**
 * 为每位发言者分配一个增益节点，依次播放短音频缓冲区。
 * 每块音频长 20 毫秒，以降低延迟。
 * 独立增益使每位成员的音量可以单独调节。
 */
import { SAMPLE_RATE, toFloat32 } from "../../../shared/protocol";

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

  async resume(): Promise<void> {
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
    this.#master.gain.value = deafened ? 0 : this.#masterVolume;
    if (deafened) {
      for (const member of this.#members.values()) this.#clearPending(member);
    }
  }

  setMemberVolume(clientId: number, volume: number): void {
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
    const channel = new Float32Array(pcm.length);
    channel.set(toFloat32(pcm));
    buffer.copyToChannel(channel, 0);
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
    const start = member.nextTime > now ? member.nextTime : now + member.lead;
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
    const member = this.#members.get(clientId);
    if (!member) return;
    this.#clearPending(member);
    member.gain.disconnect();
    this.#members.delete(clientId);
  }

  dispose(): void {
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
      if (now - member.lastAt > IDLE_EVICT_MS) this.removeMember(clientId);
    }
  }
}

function createContext(): AudioContext {
  try {
    return new AudioContext({ latencyHint: "interactive", sampleRate: SAMPLE_RATE });
  } catch {
    return new AudioContext({ latencyHint: "interactive" });
  }
}

function clamp(value: number): number {
  return Math.min(2, Math.max(0, Number.isFinite(value) ? value : 1));
}
