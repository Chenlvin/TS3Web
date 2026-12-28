/**
 * Opus 编解码封装。
 *
 * TeamSpeak 传输 48 kHz 单声道 Opus，网关只需一个编码器，
 * 并为每位远端发言者分配一个解码器。
 * 优先使用已安装的原生 @discordjs/opus，
 * 否则使用无需编译工具链的 opusscript。
 * 两种实现共用下面的精简接口。
 */
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const SAMPLE_RATE = 48_000;
const CHANNELS = 1;
const BITRATE = 48_000;
/** OpusScript 的输出内存最多容纳 60 毫秒，解码前检查包时长。 */
const MAX_FRAME_SAMPLES = 2880;

export function packetSamples(frame: Uint8Array): number {
  if (frame.length === 0 || frame.length > 3828) return 0;
  const toc = frame[0]!;
  const samples = (toc & 128) ? 120 << ((toc >> 3) & 3)
    : (toc & 96) === 96 ? ((toc & 8) ? 960 : 480)
    : ((toc >> 3) & 3) === 3 ? 2880 : 480 << ((toc >> 3) & 3);
  const code = toc & 3;
  const count = code === 0 ? 1 : code === 3 ? (frame[1] ?? 0) & 63 : 2;
  return samples * count;
}

function release(native: { delete?(): void } | null, script: { delete(): void } | null): void {
  try { native?.delete?.(); } catch (error) { console.warn("[ts3web] 原生 Opus 资源释放失败", error); }
  try { script?.delete(); } catch (error) {
    if (error instanceof Error && error.name === "RuntimeError") throw error;
    console.warn("[ts3web] OpusScript 资源释放失败", error);
  }
}

interface NativeEncoder {
  encode(pcm: Buffer): Buffer;
  setBitrate?(bitrate: number): void;
  applyEncoderCTL(ctl: number, value: number): void;
  delete?(): void;
}
interface NativeDecoder {
  delete?(): void;
  decode(frame: Buffer): Buffer;
}
interface NativeModule {
  OpusEncoder: new (rate: number, channels: number) => NativeEncoder & NativeDecoder;
}

interface ScriptEncoder {
  delete(): void;
  // opusscript 要求帧长以样本数为单位。
  // 省略时 WebAssembly 会收到 NaN 并报 Bad argument。
  encode(pcm: Buffer, frameSize: number): Buffer;
  setBitrate?(bitrate: number): void;
}
interface ScriptDecoder {
  delete(): void;
  decode(frame: Buffer): Buffer;
}
interface ScriptModule {
  new (rate: number, channels: number, application?: number): ScriptEncoder & ScriptDecoder;
  Application?: { AUDIO: number };
}

export type OpusBackend = "native" | "opusscript";

function loadNative(): NativeModule | null {
  try {
    const module = require("@discordjs/opus") as NativeModule;
    return typeof module.OpusEncoder === "function" ? module : null;
  } catch {
    return null;
  }
}

function loadScript(): ScriptModule | null {
  try {
    return require("opusscript") as ScriptModule;
  } catch {
    return null;
  }
}

const nativeModule = loadNative();
const scriptModule = nativeModule ? null : loadScript();

export const opusBackend: OpusBackend = nativeModule ? "native" : "opusscript";

if (!nativeModule && !scriptModule) {
  throw new Error(
    "No Opus implementation available. Install `opusscript` (pure JS) or a working `@discordjs/opus` build.",
  );
}

function bufferFromInt16(pcm: Int16Array): Buffer {
  return Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
}

function int16FromBuffer(decoded: Buffer): Int16Array {
  // 复制到从偏移量 0 开始的缓冲区，确保两字节对齐。
  const copy = new Uint8Array(decoded.byteLength);
  copy.set(decoded);
  return new Int16Array(copy.buffer, 0, copy.byteLength >> 1);
}

export class OpusEncoder {
  #native: NativeEncoder | null = null;
  #script: ScriptEncoder | null = null;

  constructor() {
    if (nativeModule) {
      this.#native = new nativeModule.OpusEncoder(SAMPLE_RATE, CHANNELS);
      this.#native.setBitrate?.(BITRATE);
      this.#native.applyEncoderCTL(4010, 5);
    } else if (scriptModule) {
      this.#script = new scriptModule(SAMPLE_RATE, CHANNELS, scriptModule.Application?.AUDIO ?? 2049);
      this.#script.setBitrate?.(BITRATE);
    }
  }

  encode(pcm: Int16Array): Buffer {
    if (![120, 240, 480, 960, 1920, 2880].includes(pcm.length)) throw new Error("不支持的 Opus 帧长");
    const input = bufferFromInt16(pcm);
    if (this.#native) return this.#native.encode(input);
    if (this.#script) return this.#script.encode(input, pcm.length);
    throw new Error("Opus encoder is not initialised");
  }

  /** TeamSpeak 会直接丢弃超过 484 字节的语音帧，不返回错误。 */
  encodeForVoice(pcm: Int16Array): Buffer | null {
    const encoded = this.encode(pcm);
    return encoded.byteLength > 484 ? null : encoded;
  }

  dispose(): void {
    this.#native?.delete?.();
    this.#script?.delete();
    this.#native = null;
    this.#script = null;
  }
}

export class OpusDecoder {
  #native: NativeDecoder | null = null;
  #script: ScriptDecoder | null = null;

  constructor() {
    if (nativeModule) {
      this.#native = new nativeModule.OpusEncoder(SAMPLE_RATE, CHANNELS);
    } else if (scriptModule) {
      this.#script = new scriptModule(SAMPLE_RATE, CHANNELS);
    }
  }

  decode(frame: Uint8Array): Int16Array | null {
    const samples = packetSamples(frame);
    if (!samples || samples > MAX_FRAME_SAMPLES) return null;
    const input = Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
    const decoded = this.#native ? this.#native.decode(input) : this.#script?.decode(input);
    if (!decoded || decoded.byteLength === 0) return null;
    const pcm = int16FromBuffer(decoded);
    return pcm.length > MAX_FRAME_SAMPLES ? pcm.subarray(0, MAX_FRAME_SAMPLES) : pcm;
  }

  dispose(): void {
    this.#native?.delete?.();
    this.#script?.delete();
    this.#native = null;
    this.#script = null;
  }
}
