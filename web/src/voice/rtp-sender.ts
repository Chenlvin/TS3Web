export class RtpSender {
  #peer = new RTCPeerConnection({ iceServers: [] });
  #closed = false;
  #track: MediaStreamTrack;
  active = false;

  constructor(stream: MediaStream, private signal: (message: string) => void, private onActive: (active: boolean) => void) {
    this.#track = stream.getAudioTracks()[0]!;
    const sender = this.#peer.addTrack(this.#track, stream);
    const parameters = sender.getParameters();
    parameters.encodings = [{ maxBitrate: 48000 }];
    void sender.setParameters(parameters).catch(() => undefined);
    this.#peer.onconnectionstatechange = () => {
      if (this.#closed) return;
      this.active = this.#peer.connectionState === "connected";
      this.onActive(this.active);
    };
  }

  async start(): Promise<void> {
    const offer = await this.#peer.createOffer();
    await this.#peer.setLocalDescription(offer);
    if (this.#peer.iceGatheringState !== "complete") {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => { cleanup(); reject(new Error("WebRTC 候选收集超时")); }, 8000);
        const listener = () => { if (this.#peer.iceGatheringState === "complete") { cleanup(); resolve(); } };
        const cleanup = () => { clearTimeout(timeout); this.#peer.removeEventListener("icegatheringstatechange", listener); };
        this.#peer.addEventListener("icegatheringstatechange", listener);
        listener();
      });
    }
    if (!this.#closed) this.signal(JSON.stringify({t:"rtcOffer",sdp:this.#peer.localDescription?.sdp}));
  }

  async answer(sdp: string): Promise<void> {
    if (!this.#closed) await this.#peer.setRemoteDescription({type:"answer",sdp});
  }

  mute(muted: boolean): void { this.#track.enabled = !muted; }
  async stats() {
    const reports = await this.#peer.getStats();
    let packets = 0;
    reports.forEach(report => { if (report.type === "outbound-rtp" && report.kind === "audio") packets += report.packetsSent ?? 0; });
    return { state:this.#peer.connectionState, packets };
  }

  close(): void {
    this.#closed = true;
    this.active = false;
    this.#peer.close();
  }
}
