import { Worker } from "node:worker_threads";

/** 每个会话拥有独立 WASM 堆，故障只重建该会话的编解码线程。 */
export class AudioCodecWorker {
  #worker?: Worker;
  #closed = false;
  #nextId = 0;
  #pending = new Map<number, { resolve(value: Uint8Array | Int16Array | null): void; timer: NodeJS.Timeout }>();
  #retryAt = 0;
  #ready = false;

  constructor() { this.#start(); }

  #start(): void {
    if (this.#closed || this.#worker || Date.now() < this.#retryAt) return;
    try {
      const worker = new Worker(new URL("./opus-worker.mjs", import.meta.url), { execArgv: [] });
      this.#worker = worker;
      worker.on("message", ({id,result,ready}) => {
        if (ready && this.#worker === worker) { this.#ready = true; return; }
        if (this.#worker !== worker) return;
        const pending = this.#pending.get(id);
        if (!pending) return;
        this.#pending.delete(id);
        clearTimeout(pending.timer);
        pending.resolve(result);
      });
      worker.on("error", error => {
        console.warn("[ts3web] 会话音频线程异常，将自动重建", error.message);
        this.#reset(worker);
      });
      worker.on("exit", () => this.#reset(worker));
    } catch (error) {
      this.#retryAt = Date.now() + 1000;
      console.warn("[ts3web] 无法启动音频线程", error);
    }
  }

  #reset(worker: Worker): void {
    if (this.#worker !== worker) return;
    this.#worker = undefined;
    this.#ready = false;
    this.#retryAt = Date.now() + 1000;
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.resolve(null);
    }
    this.#pending.clear();
    void worker.terminate().catch(() => undefined);
  }

  request(kind: "encode" | "decode", data: Uint8Array | Int16Array, clientId = 0): Promise<Uint8Array | Int16Array | null> {
    if (this.#closed) return Promise.resolve(null);
    this.#start();
    const worker = this.#worker;
    if (!worker || this.#pending.size >= 12) return Promise.resolve(null);
    const id = ++this.#nextId;
    return new Promise(resolve => {
      const timer = setTimeout(() => this.#reset(worker), this.#ready ? 1000 : 10000);
      timer.unref();
      this.#pending.set(id, {resolve,timer});
      try { worker.postMessage({id,kind,data,clientId}); }
      catch { this.#reset(worker); }
    });
  }

  close(): void {
    this.#closed = true;
    if (this.#worker) this.#reset(this.#worker);
  }
}
