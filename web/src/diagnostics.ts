/**
 * 通过 window.__ts3web 提供只读诊断信息。
 * 浏览器端到端测试读取这些信息，其中不含用户数据。
 */
import { sfxStats } from "./voice/sfx";

export type DenoiseMode = "unknown" | "off" | "rnnoise" | "fallback";

export const diagnostics = {
  latency: {gatewayMs:0,teamspeakMs:null as number | null},
  nativeAudio: () => ({state:"closed" as string,levels:[] as number[]}),
  rtp: async () => ({ state: "closed" as string, packets: 0 }),
  sfx: sfxStats,
  denoise: "unknown" as DenoiseMode,
  /** 采集节点最近上报的 RMS 电平。 */
  micLevel: 0,
  /** 页面加载以来交给 WebSocket 的 PCM 帧数。 */
  sentFrames: 0,
  /** 状态仓库就绪后由 main.ts 填充，供测试读取未读状态。 */
  chat: () => ({
    mode: "server" as string,
    visible: true,
    peer: null as number | null,
    selfId: 0,
    server: 0,
    channel: 0,
    dm: {} as Record<number, number>,
    total: 0,
  }),
  /** 状态仓库就绪后由 main.ts 填充，供测试读取音频计数。 */
  frames: () => ({ sent: 0, received: 0, ping: null as number | null }),
};
