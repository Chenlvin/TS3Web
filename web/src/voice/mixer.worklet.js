class VoiceMixer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.voices = new Map();
    this.volumes = new Map();
    this.muted = false;
    this.port.onmessage = ({ data }) => {
      if (data.port) {
        data.port.onmessage = ({ data: frame }) => this.enqueue(frame);
      } else if (data.remove !== undefined) {
        this.voices.delete(data.remove);
        this.volumes.delete(data.remove);
      } else if (data.muted !== undefined) {
        this.muted = data.muted;
        if (this.muted) this.voices.clear();
      } else {
        this.volumes.set(data.id, data.volume);
      }
    };
  }
  enqueue({ clientId, pcm }) {
    if (this.muted) return;
    let voice = this.voices.get(clientId);
    if (!voice || voice.samples + pcm.length > sampleRate / 2) {
      voice = { queue: [], offset: 0, samples: 0, start: currentFrame + sampleRate * 0.08 };
      this.voices.set(clientId, voice);
    }
    voice.queue.push(pcm);
    voice.samples += pcm.length;
  }
  process(inputs, outputs) {
    const out = outputs[0][0];
    for (const [id, voice] of this.voices) {
      let pos = Math.max(0, voice.start - currentFrame);
      const gain = (this.volumes.get(id) ?? 1) / 32768;
      while (pos < out.length && voice.samples) {
        const frame = voice.queue[0];
        const count = Math.min(out.length - pos, frame.length - voice.offset);
        for (let i = 0; i < count; i++) out[pos++] += gain * frame[voice.offset++];
        voice.samples -= count;
        if (voice.offset === frame.length) {
          voice.queue.shift();
          voice.offset = 0;
        }
      }
      if (!voice.samples) this.voices.delete(id);
    }
    return true;
  }
}
registerProcessor("ts3web-mixer", VoiceMixer);
