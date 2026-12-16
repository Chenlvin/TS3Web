import { performance } from "node:perf_hooks";

/** 将批量到达的语音帧恢复为每 20 毫秒发送一帧。 */
export class VoiceSender {
  #frames: Uint8Array[] = [];
  #timer?: NodeJS.Timeout;
  #nextAt = 0;

  constructor(private readonly send: (frame: Uint8Array) => void) {}

  push(frame: Uint8Array): void {
    // 最多保留 160 毫秒，避免网络恢复后继续发送过时语音。
    if (this.#frames.length >= 8) this.#frames.shift();
    this.#frames.push(frame);
    this.#schedule();
  }

  clear(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#frames.length = 0;
    this.#nextAt = 0;
  }

  #schedule(): void {
    if (this.#timer || this.#frames.length === 0) return;
    const delay = Math.max(0, this.#nextAt - performance.now());
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      const frame = this.#frames.shift();
      if (!frame) return;
      const now = performance.now();
      this.#nextAt = Math.max(this.#nextAt + 20, now + 1);
      try {
        this.send(frame);
      } finally {
        this.#schedule();
      }
    }, delay);
    this.#timer.unref();
  }
}
