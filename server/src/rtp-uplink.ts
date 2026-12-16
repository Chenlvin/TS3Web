import { RTCPeerConnection, useOPUS } from "werift";

/** 每个会话独立接收浏览器加密的 Opus RTP 上行。 */
export class RtpUplink {
  readonly peer = new RTCPeerConnection({
    codecs: { audio: [useOPUS()] },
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

  constructor(onAudio: (data: Uint8Array) => void) {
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
    await this.peer.setRemoteDescription({type:"offer",sdp});
    const answer = await this.peer.createAnswer();
    await this.peer.setLocalDescription(answer);
    const local = this.peer.localDescription;
    if (!local) throw new Error("无法生成 WebRTC 应答");
    return local.sdp;
  }

  close(): void { void this.peer.close().catch(() => undefined); }
}
