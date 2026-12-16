export class VoiceSocket extends EventTarget {
  #worker = new Worker(new URL("./transport.worker.ts", import.meta.url), { type: "module" });
  readyState: number = WebSocket.CONNECTING;
  constructor(url: string, stats: (sent: number, received: number, level: number) => void) {
    super();
    this.#worker.onmessage = ({ data }) => {
      if (data.type === "stats") {
        Object.assign(window, { __voiceTiming: { captureFrames: data.captureFrames, delayedFrames: data.delayedFrames, maxGap: data.maxGap, droppedFrames: data.droppedFrames, maxBuffered: data.maxBuffered, opusActive: data.opusActive, opusFrames: data.opusFrames, opusFallback: data.opusFallback } });
        return stats(data.sent, data.received, data.peak);
      }
      if (data.type === "open") this.readyState = WebSocket.OPEN;
      if (data.type === "close") this.readyState = WebSocket.CLOSED;
      this.dispatchEvent(data.type === "message" ? new MessageEvent("message", { data: data.data }) : new Event(data.type));
    };
    this.#worker.onerror = () => this.dispatchEvent(new Event("error"));
    this.#worker.postMessage({ type: "connect", url });
  }
  attach(type: "capture" | "playback", port: MessagePort, muted = true) {
    this.#worker.postMessage({ type, port, muted }, [port]);
  }
  rtp(active: boolean) { this.#worker.postMessage({ type: "rtp", active }); }
  mute(muted: boolean) { this.#worker.postMessage({ type: "mute", muted }); }
  send(text: string) { this.#worker.postMessage({ type: "send", text }); }
  close() {
    this.readyState = WebSocket.CLOSED;
    this.#worker.terminate();
  }
}
