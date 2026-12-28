import { reactive } from "vue";
import type { ScreenCommand, ScreenEvent } from "../../shared/protocol";

export function createScreens(send:(message:ScreenCommand)=>void, toast:(text:string)=>void) {
  const state = reactive({
    viewerLimit:0, height:1080, fps:60, audioKbps:192,
    supported:false, items:[] as {id:string;clientId:number;name:string}[], live:false, picking:false,
    watching:"", video:null as MediaStream|null, local:null as MediaStream|null, viewers:0
  });
  let generation=0;
  const peers=new Map<string,ReturnType<typeof makePeer>>();
  function close(key:string, notify=false) {
    const peer=peers.get(key);
    peers.delete(key);
    peer?.pc.close();
    clearTimeout(peer?.timer);
    if(key==="watch") {
      state.watching="";
      state.video=null;
    } else if(key==="publish") {
      generation++;
      state.local?.getTracks().forEach(t=>t.stop());
      state.local=null;
      state.live=state.picking=false;
      for(const id of peers.keys()) if(id!=="watch") close(id);
    }
    count();
    if(notify) send({t:"screen",op:key==="publish"?"stop":"close",key});
  }
  function count() {
    state.viewers=[...peers].filter(([id,p])=>id!=="watch" && p.pc.connectionState==="connected").length;
  }
  function makePeer(key:string) {
    const pc=new RTCPeerConnection({iceServers:[{urls:"stun:stun.l.google.com:19302"}],bundlePolicy:"max-bundle"});
    const fail=()=>{
      if(peers.get(key)?.pc!==pc) return;
      close(key,true);
      toast("屏幕共享直连失败，请检查网络或防火墙");
    };
    const peer={pc,ready:false,out:[] as RTCIceCandidate[],incoming:[] as RTCIceCandidateInit[],timer:setTimeout(fail,30000)};
    pc.onconnectionstatechange=()=>{
      if(pc.connectionState==="connected") clearTimeout(peer.timer);
      if(pc.connectionState==="failed") fail();
      count();
    };
    pc.onicecandidate=({candidate})=>{
      if(!candidate?.candidate || peers.get(key)!==peer) return;
      if(peer.ready) send({t:"screen",op:"ice",key,ice:candidate});
      else peer.out.push(candidate);
    };
    peers.set(key,peer);
    return peer;
  }

  async function receive(m:ScreenEvent) {
    if(m.op==="list") {
      state.supported=m.supported;
      state.items=m.items;
      return;
    }
    const key=m.key;
    try {
      if(m.op==="error") return toast("共享失败 · "+m.message);
      if(m.op==="close") return close(key);
      if(m.op==="live") {state.live=true;return;}
      if(m.op==="request") {
        if(!state.local) return close(key,true);
        const {pc}=makePeer(key);
        // TS6 desktop requires an audio m-line even when capture has no sound.
        if(!state.local.getAudioTracks().length) pc.addTransceiver("audio",{direction:"sendonly"});
        for(const track of [...state.local.getAudioTracks(),...state.local.getVideoTracks()]) {
          const tr=pc.addTransceiver(track,{direction:"sendonly",streams:[state.local],
            sendEncodings:[track.kind==="audio" ? {maxBitrate:state.audioKbps*1000} : {maxFramerate:state.fps}]});
          if(track.kind==="video") {
            const codecs=RTCRtpSender.getCapabilities("video")?.codecs.filter(c=>/video\/(VP8|H264|rtx)$/i.test(c.mimeType));
            if(codecs?.some(c=>c.mimeType==="video/VP8")) tr.setCodecPreferences(codecs);
          }
        }
        const offer=await pc.createOffer();
        await pc.setLocalDescription(offer);
        send({t:"screen",op:"offer",key,sdp:offer.sdp!});
        return;
      }
      if(m.op==="offer") {
        if(!state.watching) return close(key,true);
        const {pc}=makePeer(key);
        const stream=new MediaStream();
        pc.ontrack=e=>{
          if(peers.get(key)?.pc!==pc) return;
          stream.addTrack(e.track);
          state.video=stream;
        };
      }
      const peer=peers.get(key);
      if(!peer) return;
      const {pc}=peer;
      if(m.op==="ready") {
        peer.ready=true;
        for(const ice of peer.out.splice(0)) send({t:"screen",op:"ice",key,ice});
      } else if(m.op==="ice") {
        if(pc.remoteDescription) await pc.addIceCandidate(m.ice);
        else peer.incoming.push(m.ice);
      } else if(m.op==="offer" || m.op==="answer") {
        await pc.setRemoteDescription({type:m.op,sdp:m.sdp});
        for(const ice of peer.incoming.splice(0)) await pc.addIceCandidate(ice);
        if(m.op==="offer") {
          const answer=await pc.createAnswer();
          await pc.setLocalDescription(answer);
          send({t:"screen",op:"answer",key,sdp:answer.sdp!});
        }
      }
    } catch {
      if(m.op==="ice") return;
      close(key,true);
      toast("屏幕共享协商失败");
    }
  }

  async function start() {
    if(!navigator.mediaDevices?.getDisplayMedia) return toast("请用支持屏幕采集的桌面浏览器，通过 HTTPS 或 localhost 打开");
    const {viewerLimit,height,fps}=state;
    if(!Number.isInteger(viewerLimit) || viewerLimit<0 || viewerLimit>65535)
      return toast("观众人数必须是 0 至 65535 的整数");
    const token=++generation;
    state.picking=true;
    try {
      const stream=await navigator.mediaDevices.getDisplayMedia({
        video:{
          width:{ideal:height*16/9,max:height*16/9},
          height:{ideal:height,max:height},
          frameRate:{ideal:fps,max:fps}
        },
        audio:true
      });
      if(token!==generation) return stream.getTracks().forEach(t=>t.stop());
      state.local=stream;
      stream.getVideoTracks()[0]!.onended=()=>close("publish",true);
      send({t:"screen",op:"publish",key:"publish",viewerLimit,audio:!!stream.getAudioTracks().length});
    } catch {toast("已取消共享或未获得屏幕权限");}
    finally {if(token===generation) state.picking=false;}
  }
  function watchStream(id:string) {
    state.watching=id;
    send({t:"screen",op:"watch",key:"watch",id});
  }
  function reset() {
    close("watch");
    close("publish");
    state.items=[];
    state.supported=false;
  }
  return {state,start,watchStream,close,receive,reset};
}
