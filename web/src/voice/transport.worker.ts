import { OpusUplink } from "./opus-uplink";
import { decodeAudioFrame, encodeAudioFrame, toInt16 } from "../../../shared/protocol";

let ws: WebSocket;
let opus: OpusUplink;
let capture: MessagePort | undefined;
let playback: MessagePort | undefined;
let muted = true;
let rtpActive = false;
let hold = 0;
let preRoll: Int16Array[] = [];
let sent = 0;
let received = 0;
let peak = 0;
let lastReport = 0;
let lastCapture = 0;
let captureFrames = 0;
let delayedFrames = 0;
let maxGap = 0;
let droppedFrames = 0;
let maxBuffered = 0;
function report() {
  if (performance.now() - lastReport < 100) return;
  lastReport = performance.now();
  self.postMessage({ type: "stats", sent, received, peak, captureFrames, delayedFrames, maxGap, droppedFrames, maxBuffered, opusActive: opus?.active, opusFrames: opus?.encodedFrames, opusFallback: opus?.fallbackReason });
  sent = received = peak = 0;
}
function sendFrame(pcm: Int16Array) {
  if (rtpActive) return;
  maxBuffered = Math.max(maxBuffered, ws.bufferedAmount);
  if (ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 24000) { droppedFrames++; return; }
  if (!opus?.push(pcm)) { ws.send(encodeAudioFrame(0, 4, pcm)); sent++; }
}

self.onmessage = ({ data }) => {
  switch (data.type) {
    case "connect":
      ws = new WebSocket(data.url);
      ws.binaryType = "arraybuffer";
      opus = new OpusUplink(packet => {
        if (!rtpActive && !muted && ws.readyState === WebSocket.OPEN && ws.bufferedAmount <= 24000) { ws.send(packet); sent++; }
        else if (!muted) droppedFrames++;
      });
      ws.onopen = () => self.postMessage({ type: "open" });
      ws.onerror = () => self.postMessage({ type: "error" });
      ws.onclose = () => self.postMessage({ type: "close" });
      ws.onmessage = ({ data }) => {
        if (typeof data === "string") {
          self.postMessage({ type: "message", data });
        } else if (playback) {
          const frame = decodeAudioFrame(new Uint8Array(data));
          if (frame) {
            playback.postMessage(frame, [frame.pcm.buffer]);
            received++;
            report();
          }
        } else {
          self.postMessage({ type: "message", data }, { transfer: [data] });
        }
      };
      break;
    case "send":
      if (ws.readyState === WebSocket.OPEN) ws.send(data.text);
      break;
    case "playback":
      playback = data.port;
      break;
    case "capture": {
      opus?.clear();
      capture?.close();
      const port: MessagePort = data.port;
      capture = port;
      muted = data.muted;
      preRoll = [];
      hold = 0;
      port.onmessage = ({ data: { frame } }: MessageEvent<{ frame: Float32Array }>) => {
        const now = performance.now();
        if (lastCapture) {
          const gap = now - lastCapture;
          maxGap = Math.max(maxGap, gap);
          if (gap > 40) delayedFrames++;
        }
        lastCapture = now;
        captureFrames++;
        let energy = 0;
        for (const sample of frame) energy += sample * sample;
        const level = Math.sqrt(energy / frame.length);
        if (!muted) {
          peak = Math.max(peak, level);
          const pcm = toInt16(frame);
          if (level >= 0.003) {
            for (const prev of preRoll) sendFrame(prev);
            preRoll.length = 0;
            hold = 15;
            sendFrame(pcm);
          } else if (hold > 0) {
            hold--;
            sendFrame(pcm);
          } else {
            preRoll.push(pcm);
            if (preRoll.length > 5) preRoll.shift();
          }
        }
        report();
      };
      break;
    }
    case "rtp":
      rtpActive = data.active;
      opus?.clear();
      preRoll = [];
      hold = 0;
      break;
    case "mute":
      opus?.clear();
      muted = data.muted;
      preRoll = [];
      hold = 0;
      break;
  }
};
