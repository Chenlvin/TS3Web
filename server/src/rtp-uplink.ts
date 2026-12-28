import { RTCPeerConnection, useOPUS, MediaStreamTrack, RtpPacket, RtpHeader } from "werift";

/** 每个会话独立接收浏览器加密的 Opus RTP 上行。 */
export class RtpUplink {
  readonly peer = new RTCPeerConnection({
    codecs: { audio: [useOPUS()] },
    bundlePolicy: "max-bundle",
    iceServers: [],
    iceUseIpv4: true,
    iceUseIpv6: false,
    iceUseTcp: false,
    icePortRange: [40000, 40099],
    ...(process.env.WEBRTC_PUBLIC_IP || process.env.HOST === "127.0.0.1"
      ? { iceAdditionalHostAddresses: [process.env.WEBRTC_PUBLIC_IP ?? "127.0.0.1"] }
      : {}),
  });
  frames = 0;
  #outputs: { clientId?: number; track: MediaStreamTrack; transceiver: ReturnType<RTCPeerConnection["addTransceiver"]>; sequence: number; timestamp: number; lastAt: number }[] = [];

  forward(clientId: number, data: Uint8Array): boolean {
    if (this.peer.connectionState !== "connected") return false;
    let output = this.#outputs.find(output => output.clientId === clientId);
    if (!output) {
      output = this.#outputs.find(output => output.clientId === undefined);
      if (!output) output = this.#outputs.find(output => performance.now() - output.lastAt > 30000);
      if (!output) return false;
      output.clientId = clientId;
      this.onMapping(clientId, output.transceiver.mid!);
    }
    const codec = output.transceiver.codecs.find(codec => codec.mimeType.toLowerCase() === "audio/opus");
    if (!codec) return false;
    const now = performance.now();
    if (now - output.lastAt > 100) output.timestamp = (output.timestamp + Math.round((now - output.lastAt) * 48)) >>> 0;
    output.track.writeRtp(new RtpPacket(new RtpHeader({
      payloadType: codec.payloadType,
      sequenceNumber: output.sequence++ & 65535,
      timestamp: output.timestamp >>> 0,
      marker: now - output.lastAt > 100,
    }), Buffer.from(data)));
    output.timestamp = (output.timestamp + 960) >>> 0;
    output.lastAt = now;
    return true;
  }


  constructor(onAudio: (data: Uint8Array) => void, private onMapping: (clientId: number, mid: string) => void) {
    const receiver = this.peer.addTransceiver("audio", { direction: "recvonly" });
    receiver.onTrack.subscribe(track => {
      track.onReceiveRtp.subscribe(packet => {
        if (packet.payload.length > 0 && packet.payload.length <= 484) {
          this.frames++;
          onAudio(packet.payload);
        }
      });
    });
  }

  async answer(sdp: string): Promise<string> {
    for (let slot = 0; slot < 16; slot++) {
      const track = new MediaStreamTrack({kind:"audio"});
      const transceiver = this.peer.addTransceiver(track, {direction:"sendonly"});
      this.#outputs.push({track,transceiver,sequence:0,timestamp:0,lastAt:performance.now()});
    }
    await this.peer.setRemoteDescription({type:"offer",sdp});
    const answer = await this.peer.createAnswer();
    await this.peer.setLocalDescription(answer);
    const local = this.peer.localDescription;
    if (!local) throw new Error("无法生成 WebRTC 应答");
    return local.sdp;
  }

  close(): void { void this.peer.close().catch(() => undefined); }
}
