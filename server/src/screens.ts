import { Streams, type JoinRequest, type Peer, type PublishedStream, type StreamView } from "@honeybbq/teamspeak/stream";
import type { Client } from "@honeybbq/teamspeak/client";
import type { ScreenCommand, ScreenEvent } from "../../shared/protocol.js";

export class Screens {
  streams: Streams;
  publication?: PublishedStream;
  publishing?: AbortController;
  watching?: AbortController;
  peers = new Map<string, Peer>();
  pending = new Map<string, JoinRequest>();
  sequence = 0;
  private lastList = "";
  constructor(private client: Client, private send: (event: ScreenEvent) => void) {
    this.streams = new Streams(client);
    const refresh = () => this.refresh();
    for (const event of ["started","updated","stopped"] as const) this.streams.on(event, refresh);
    for (const event of ["clientUpdated","clientEnter","clientLeave"] as const)
      client.on(event, () => queueMicrotask(refresh));
    client.on("clientMoved",event=>queueMicrotask(()=>{
      if(event.clientID===client.clientID) {
        if(this.publishing) this.stop();
        if(this.watching) this.drop("watch");
      }
      this.refresh();
    }));
    this.refresh();
  }

  sameChannel(id: Peer["clientId"]) {
    const other = this.client.view.client(id);
    return !!other && other.channelID === this.client.view.self?.channelID;
  }

  refresh() {
    for (const [key, peer] of this.peers) if (!this.sameChannel(peer.clientId)) this.drop(key);
    for(const [key,req] of this.pending) if(!this.sameChannel(req.viewer.clientId)) this.drop(key);
    const list:ScreenEvent={t:"screen", op:"list", supported:this.streams.supported,
      items:this.streams.list().filter(s => s.clientId !== this.client.clientID && this.sameChannel(s.clientId))
        .map(s => ({id:s.id, clientId:Number(s.clientId), name:this.client.view.client(s.clientId)?.nickname || s.name}))};
    const json=JSON.stringify(list);
    if(json!==this.lastList) this.send(list);
    this.lastList=json;
  }

  drop(key:string) {
    if(key==="watch") this.unwatch();
    const request = this.pending.get(key);
    this.pending.delete(key);
    if (request?.state === "pending") void request.deny().catch(()=>{});
    const peer = this.peers.get(key);
    this.peers.delete(key);
    if (peer && !peer.closed) void peer.close().catch(()=>{});
    this.send({t:"screen",op:"close",key});
  }

  bind(key:string, peer:Peer) {
    this.peers.set(key,peer);
    peer.on("closed",()=>{ if(this.peers.get(key)===peer) this.drop(key); });
    peer.on("candidate",ice=>this.send({t:"screen",op:"ice",key,ice}));
    peer.on("answer",sdp=>this.send({t:"screen",op:"answer",key,sdp}));
    this.send({t:"screen",op:"ready",key});
  }

  async handle(m: ScreenCommand) {
    const key = m.key;
    if(typeof key !== "string" || key.length > 32) return;
    try {
      switch(m.op) {
        case "publish": {
          if(this.publishing) return;
          const viewerLimit = m.viewerLimit ?? 0;
          if(!Number.isInteger(viewerLimit) || viewerLimit < 0 || viewerLimit > 65535)
            throw new Error("观众人数必须是 0 至 65535 的整数");
          const controller = this.publishing = new AbortController();
          const pub = await this.streams.publish({name:"Screen",source:"screen",accessibility:"public",
            audio:m.audio===true,viewerLimit,signal:controller.signal});
          if(controller.signal.aborted) return void await pub.stop();
          this.publication = pub;
          pub.on("ended",()=>{ if(this.publication===pub) this.stop(); });
          pub.on("request",req=>{
            if(!this.sameChannel(req.viewer.clientId) || (viewerLimit > 0 && this.pending.size + pub.viewers().length >= viewerLimit))
              return void req.deny().catch(()=>{});
            const id = String(++this.sequence);
            this.pending.set(id,req);
            req.on("closed",()=>{if(this.pending.has(id)) this.drop(id);});
            this.send({t:"screen",op:"request",key:id});
          });
          this.send({t:"screen",op:"live",key:"publish"});
          break;
        }
        case "stop": this.stop(); break;
        case "watch": {
          if(this.watching) return;
          if(!this.streams.list().some(s=>s.id===m.id && this.sameChannel(s.clientId))) {
            this.send({t:"screen",op:"close",key:"watch"}); return;
          }
          const controller = this.watching = new AbortController();
          const view = await this.streams.watch(m.id,{signal:controller.signal});
          if(controller.signal.aborted || !this.sameChannel(view.clientId)) {
            if(!controller.signal.aborted) this.drop("watch");
            await view.close(); return;
          }
          this.send({t:"screen",op:"offer",key:"watch",sdp:view.offer});
          this.bind("watch",view);
          break;
        }
        case "offer": {
          const req = this.pending.get(key);
          if(!req || !this.sameChannel(req.viewer.clientId) || typeof m.sdp !== "string") return this.drop(key);
          const peer = await req.accept(m.sdp);
          if(!this.pending.delete(key) || !this.sameChannel(peer.clientId)) {
            this.drop(key);
            return void await peer.close();
          }
          this.bind(key,peer);
          break;
        }
        case "answer":
          if(key==="watch" && typeof m.sdp==="string") await (this.peers.get(key) as StreamView)?.answer(m.sdp);
          break;
        case "ice":
          if(typeof m.ice?.candidate==="string") await this.peers.get(key)?.sendCandidate(m.ice);
          break;
        case "close":
          if(key==="watch") this.unwatch();
          this.drop(key);
      }
    } catch(error) {
      if((error as Error).name==="AbortError") return;
      if(m.op==="publish") this.stop();
      else this.drop(key);
      this.send({t:"screen",op:"error",key,message:String(error).slice(0,180)});
    }
  }

  unwatch() {
    this.watching?.abort();
    this.watching=undefined;
  }

  stop() {
    const pub=this.publication;
    this.publication=undefined;
    this.publishing?.abort();
    this.publishing=undefined;
    for(const key of [...this.pending.keys(),...this.peers.keys()]) if(key!=="watch") this.drop(key);
    if(pub && !pub.ended) void pub.stop().catch(()=>{});
    this.send({t:"screen",op:"close",key:"publish"});
  }

  dispose() {
    this.unwatch();
    this.stop();
    this.streams.dispose();
  }
}
