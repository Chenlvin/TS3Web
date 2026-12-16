/**
 * 麦克风采集 48 kHz 单声道 PCM，每帧 20 毫秒。
 * AudioWorklet 在音频线程缓冲样本，
 * 每 20 毫秒向网络线程移交一个完整帧。
 */
import { loadRnnoise, RnnoiseWorkletNode } from "@sapphi-red/web-noise-suppressor";
import rnnoiseSimdWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url";
import rnnoiseWasmUrl from "@sapphi-red/web-noise-suppressor/rnnoise.wasm?url";
import rnnoiseWorkletUrl from "@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url";
import { FRAME_SAMPLES } from "../../../shared/protocol";

const WORKLET_SOURCE = `
class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Float32Array(${FRAME_SAMPLES});
    this.used = 0;
    this.port.onmessage = ({ data }) => { this.output = data.port; this.used = 0; };
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input || !this.output) return true;
    let offset = 0;
    while (offset < input.length) {
      const count = Math.min(input.length - offset, this.frame.length - this.used);
      this.frame.set(input.subarray(offset, offset + count), this.used);
      offset += count;
      this.used += count;
      if (this.used === this.frame.length) {
        this.output.postMessage({ frame: this.frame }, [this.frame.buffer]);
        this.frame = new Float32Array(${FRAME_SAMPLES});
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor("ts3web-capture", CaptureProcessor);
`;

/** 每个页面只下载一次 RNNoise 的 WebAssembly，后续采集复用。 */
let rnnoiseBinary: Promise<ArrayBuffer> | null = null;
function loadRnnoiseBinary(): Promise<ArrayBuffer> {
  rnnoiseBinary ??= loadRnnoise({ url: rnnoiseWasmUrl, simdUrl: rnnoiseSimdWasmUrl });
  return rnnoiseBinary;
}

export type DenoiseStatus = "rnnoise" | "fallback";

export class MicrophonePermissionError extends Error {}

export interface MicrophoneOptions {
  deviceId?: string;
  /** 输入增益为 0 至 2，1 为原始音量。 */
  gain?: number;
  /** 在采集节点前运行 RNNoise，失败则使用浏览器自带降噪。 */
  denoise?: boolean;
  onDenoiseStatus?: (status: DenoiseStatus) => void;
}

export class MicrophoneCapture {
  #context: AudioContext;
  #stream: MediaStream;
  #source: MediaStreamAudioSourceNode;
  #denoise: RnnoiseWorkletNode | null = null;
  #gain: GainNode;
  #node: AudioWorkletNode;
  #workletUrl: string;
  #closed = false;
  #destination: MediaStreamAudioDestinationNode;
  get mediaStream(): MediaStream { return this.#destination.stream; }
  readonly deviceId: string;

  private constructor(
    context: AudioContext,
    stream: MediaStream,
    source: MediaStreamAudioSourceNode,
    denoise: RnnoiseWorkletNode | null,
    gain: GainNode,
    node: AudioWorkletNode,
    workletUrl: string,
    deviceId: string,
    options: MicrophoneOptions,
  ) {
    this.#context = context;
    this.#stream = stream;
    this.#source = source;
    this.#denoise = denoise;
    this.#gain = gain;
    this.#destination = context.createMediaStreamDestination();
    this.#destination.channelCount = 1;
    gain.connect(this.#destination);
    this.#node = node;
    this.#workletUrl = workletUrl;
    this.deviceId = deviceId;

  }

  static async start(options: MicrophoneOptions): Promise<MicrophoneCapture> {
    const constraints: MediaStreamConstraints = {
      audio: {
        deviceId: options.deviceId ? { exact: options.deviceId } : undefined,
        channelCount: 1,
        echoCancellation: true,
        // RNNoise 替代浏览器降噪，同时启用会使声音发闷。
        noiseSuppression: !options.denoise,
        autoGainControl: true,
      },
      video: false,
    };

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "Error";
      if (name === "NotAllowedError" || name === "SecurityError") {
        throw new MicrophonePermissionError("请在浏览器地址栏的站点设置中允许使用麦克风，然后重新加入频道。");
      }
      if (name === "NotFoundError" || name === "OverconstrainedError") {
        throw new Error("找不到可用的麦克风设备");
      }
      throw new Error(`无法打开麦克风：${error instanceof Error ? error.message : String(error)}`);
    }

    const context = createContext();
    const track = stream.getAudioTracks()[0];
    const settings = track?.getSettings() ?? {};
    const workletUrl = URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: "application/javascript" }));

    try {
      await context.audioWorklet.addModule(workletUrl);
      const source = context.createMediaStreamSource(stream);
      let denoise: RnnoiseWorkletNode | null = null;
      if (options.denoise) {
        try {
          const wasmBinary = await loadRnnoiseBinary();
          await context.audioWorklet.addModule(rnnoiseWorkletUrl);
          denoise = new RnnoiseWorkletNode(context, { maxChannels: 1, wasmBinary });
          options.onDenoiseStatus?.("rnnoise");
        } catch {
          denoise = null;
          options.onDenoiseStatus?.("fallback");
        }
      } else {
        options.onDenoiseStatus?.("fallback");
      }

      const gain = context.createGain();
      gain.gain.value = clampGain(options.gain ?? 1);
      const node = new AudioWorkletNode(context, "ts3web-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        channelCount: 1,
        channelCountMode: "explicit",
      });
      if (denoise) source.connect(denoise).connect(gain);
      else source.connect(gain);
      gain.connect(node);
      // 节点必须接入输出链路，音频图才会执行。
      // 将增益设为零，避免麦克风声音从扬声器播放。
      const silence = context.createGain();
      silence.gain.value = 0;
      node.connect(silence).connect(context.destination);
      await context.resume();
      return new MicrophoneCapture(
        context,
        stream,
        source,
        denoise,
        gain,
        node,
        workletUrl,
        typeof settings.deviceId === "string" ? settings.deviceId : (options.deviceId ?? ""),
        options,
      );
    } catch (error) {
      stream.getTracks().forEach((entry) => entry.stop());
      URL.revokeObjectURL(workletUrl);
      void context.close();
      throw new Error(`麦克风初始化失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  get contextState(): AudioContextState {
    return this.#context.state;
  }

  connectTransport(): MessagePort {
    const channel = new MessageChannel();
    this.#node.port.postMessage({ port: channel.port1 }, [channel.port1]);
    return channel.port2;
  }

  /** 在采集时调整增益，1 为原始音量，0 为静音。 */
  setGain(value: number): void {
    const target = clampGain(value);
    // 平滑增益变化，避免滑块移动时产生爆音。
    this.#gain.gain.setTargetAtTime(target, this.#context.currentTime, 0.02);
  }

  async resume(): Promise<void> {
    if (this.#context.state !== "running") await this.#context.resume().catch(() => undefined);
  }

  async stop(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#destination.disconnect();
    this.#destination.stream.getTracks().forEach(track => track.stop());
    this.#node.port.onmessage = null;
    try {
      this.#source.disconnect();
    } catch {
      // 节点已断开。
    }
    if (this.#denoise) {
      try {
        this.#denoise.disconnect();
      } catch {
        // 节点已断开。
      }
      try {
        this.#denoise.destroy();
      } catch {
        // WebAssembly 资源已释放。
      }
      this.#denoise = null;
    }
    try {
      this.#gain.disconnect();
    } catch {
      // 节点已断开。
    }
    try {
      this.#node.disconnect();
    } catch {
      // 节点已断开。
    }
    this.#stream.getTracks().forEach((track) => track.stop());
    URL.revokeObjectURL(this.#workletUrl);
    await this.#context.close().catch(() => undefined);
  }

}

function createContext(): AudioContext {
  try {
    return new AudioContext({ latencyHint: "interactive", sampleRate: 48_000 });
  } catch {
    return new AudioContext({ latencyHint: "interactive" });
  }
}

function clampGain(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(2, Math.max(0, value));
}
