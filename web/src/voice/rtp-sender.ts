export class RtpSender {
  #peer = new RTCPeerConnection({ iceServers: [], bundlePolicy: "max-bundle" });
  #closed = false;
  #track: MediaStreamTrack;
  active = false;
  #streams = new Map<string, MediaStream>();
  #members = new Map<string, number>();
  #onStream?: (id: number, stream: MediaStream) => void;
  mapTrack(id: number, mid: string): void {
    this.#members.set(mid,id);
    const stream = this.#streams.get(mid);
    if (stream) this.#onStream?.(id,stream);
  }

  constructor(stream: MediaStream, private signal: (message: string) => void, private onActive: (active: boolean) => void, onStream: (id: number, stream: MediaStream) => void) {
    this.#onStream = onStream;
    this.#peer.ontrack = event => {
      const mid = event.transceiver.mid;
      if (mid === null) return;
      const stream = new MediaStream([event.track]);
      this.#streams.set(mid,stream);
      const id = this.#members.get(mid);
      if (id !== undefined) this.#onStream?.(id,stream);
    };
    this.#track = stream.getAudioTracks()[0]!;
    const sender = this.#peer.addTrack(this.#track, stream);
    for (let slot=0;slot<16;slot++) this.#peer.addTransceiver("audio",{direction:"recvonly"});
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
    const inbound: Record<string, unknown>[] = [];
    let packets = 0;
    let receivedPackets = 0;
    let receivedEnergy = 0;
    reports.forEach(report => {
      if (report.type === "outbound-rtp" && report.kind === "audio") packets += report.packetsSent ?? 0;
      if (report.type === "inbound-rtp" && report.kind === "audio") {
        if (report.packetsReceived) inbound.push(report);
        receivedPackets += report.packetsReceived ?? 0;
        receivedEnergy += report.totalAudioEnergy ?? 0;
      }
    });
    return { state:this.#peer.connectionState, inbound, packets, receivedPackets, receivedEnergy, streams: [...this.#streams.keys()], members: [...this.#members.entries()] };
  }

  close(): void {
    this.#closed = true;
    this.active = false;
    this.#peer.close();
  }
}
