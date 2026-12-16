interface EncodedChunk {
  byteLength: number;
  timestamp: number;
  copyTo(target: Uint8Array): void;
}
interface Encoder {
  encodeQueueSize: number;
  configure(config: Record<string, unknown>): void;
  encode(data: { close(): void }): void;
  close(): void;
}
interface AudioCodecs {
  AudioEncoder?: new (callbacks: { output(chunk: EncodedChunk): void; error(): void }) => Encoder;
  AudioData?: new (data: Record<string, unknown>) => { close(): void };
}

/** 浏览器原生编码不可用时，调用方继续发送 PCM。 */
export class OpusUplink {
  #encoder?: Encoder;
  fallbackReason = "";
  encodedFrames = 0;
  get active(): boolean { return this.#encoder !== undefined; }
  #timestamp = 0;
  #minimumTimestamp = 0;
  #codecs = globalThis as unknown as AudioCodecs;

  constructor(private send: (packet: Uint8Array) => void) {
    const Encoder = this.#codecs.AudioEncoder;
    if (!Encoder || !this.#codecs.AudioData) return;
    try {
      this.#encoder = new Encoder({
        output: chunk => {
          if (chunk.timestamp < this.#minimumTimestamp) return;
          if (chunk.byteLength > 484) { this.fallbackReason = "packet-too-large"; this.#disable(); return; }
          this.encodedFrames++;
          const packet = new Uint8Array(8 + chunk.byteLength);
          packet[0] = 1;
          packet[1] = 4;
          packet[6] = 1;
          new DataView(packet.buffer).setUint16(4, chunk.byteLength, true);
          chunk.copyTo(packet.subarray(8));
          this.send(packet);
        },
        error: () => { this.fallbackReason = "encoder-error"; this.#disable(); },
      });
      this.#encoder.configure({
        codec: "opus", sampleRate: 48000, numberOfChannels: 1, bitrate: 48000,
        opus: { frameDuration: 20000, complexity: 5, usedtx: false },
      });
    } catch {
      this.#disable();
    }
  }

  clear(): void {
    this.#minimumTimestamp = this.#timestamp;
  }

  push(pcm: Int16Array): boolean {
    const encoder = this.#encoder;
    const Data = this.#codecs.AudioData;
    if (!encoder || !Data) return false;
    if (encoder.encodeQueueSize >= 4) {
      this.fallbackReason = "encoder-backlog";
      this.#disable();
      return false;
    }
    try {
      const samples = Float32Array.from(pcm, value => value / 32768);
      const frame = new Data({
        format: "f32-planar", sampleRate: 48000, numberOfFrames: samples.length,
        numberOfChannels: 1, timestamp: this.#timestamp, data: samples.buffer,
      });
      this.#timestamp += 20000;
      try { encoder.encode(frame); } finally { frame.close(); }
      return true;
    } catch {
      this.#disable();
      return false;
    }
  }

  #disable(): void {
    try { this.#encoder?.close(); } catch { /* 编码器可能已关闭。 */ }
    this.#encoder = undefined;
  }
}
