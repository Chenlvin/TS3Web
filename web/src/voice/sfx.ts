/**
 * 用 Web Audio 合成简短的操作提示音，无需附带音频文件。
 *
 * 在用户点击加入时创建音频上下文，
 * 使切换频道等网络事件触发的提示音
 * 能在浏览器自动播放限制下正常播放。
 */
let context: AudioContext | null = null;

/** 通过 window.__ts3web 向浏览器测试提供诊断计数。 */
export const sfxStats = { played: 0, messages: 0 };

/** 收到戳一戳时播放四个高低交替的音符。 */
export function playPoke(volume = 1): void {
  play([740, 988, 740, 1175].map((freq, index) => ({
    freq, at: index * 0.14, duration: 0.12,
  })), volume);
}

interface Note {
  freq: number;
  /** 距提示音开始的秒数。 */
  at: number;
  duration: number;
  type?: OscillatorType;
}

function ensureContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (context) return context;
  try {
    context = new AudioContext({ latencyHint: "interactive" });
  } catch {
    context = null;
  }
  return context;
}

/** 在用户操作期间创建或恢复音频上下文。 */
export function primeSfx(): void {
  const ctx = ensureContext();
  if (ctx && ctx.state === "suspended") void ctx.resume().catch(() => undefined);
}

function play(notes: Note[], volume: number, strength = 1): void {
  const ctx = ensureContext();
  if (!ctx) return;
  const level = Math.max(0, Math.min(1, volume));
  if (level === 0) return;
  if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);

  const start = ctx.currentTime + 0.01;
  for (const note of notes) {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = note.type ?? "sine";
    oscillator.frequency.setValueAtTime(note.freq, start + note.at);

    const peak = 0.085 * level * strength;
    const begin = start + note.at;
    gain.gain.setValueAtTime(0.0001, begin);
    // 短暂淡入淡出可避免爆音。
    gain.gain.exponentialRampToValueAtTime(peak, begin + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, begin + note.duration);

    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(begin);
    oscillator.stop(begin + note.duration + 0.03);
    oscillator.onended = () => {
      oscillator.disconnect();
      gain.disconnect();
    };
  }
  sfxStats.played += 1;
}

/** 切换频道成功时播放两个上行音符。 */
export function playChannelSwitch(volume = 1): void {
  play(
    [
      { freq: 660, at: 0, duration: 0.13, type: "triangle" },
      { freq: 990, at: 0.12, duration: 0.18, type: "triangle" },
    ],
    volume, 1.5,
  );
}

/** 加入服务器时播放大调琶音。 */
export function playJoin(volume = 1): void {
  play(
    [
      { freq: 523.25, at: 0, duration: 0.1 },
      { freq: 659.25, at: 0.09, duration: 0.1 },
      { freq: 783.99, at: 0.18, duration: 0.16 },
    ],
    volume,
  );
}

/** 离开服务器时播放下行琶音。 */
export function playLeave(volume = 1): void {
  play(
    [
      { freq: 659.25, at: 0, duration: 0.1 },
      { freq: 523.25, at: 0.09, duration: 0.1 },
      { freq: 392, at: 0.18, duration: 0.16 },
    ],
    volume,
  );
}

/** 静音时音高下降，取消静音时音高上升。 */
export function playMicToggle(volume: number, muted: boolean): void {
  play(
    muted
      ? [
          { freq: 540, at: 0, duration: 0.09 },
          { freq: 380, at: 0.075, duration: 0.1 },
        ]
      : [
          { freq: 540, at: 0, duration: 0.08 },
          { freq: 800, at: 0.07, duration: 0.1 },
        ],
    volume,
  );
}

/** 收到未读消息时播放两个柔和的音符。 */
export function playMessage(volume = 1): void {
  play(
    [
      { freq: 880, at: 0, duration: 0.06, type: "triangle" },
      { freq: 1174.66, at: 0.055, duration: 0.09, type: "triangle" },
    ],
    volume,
  );
  sfxStats.messages += 1;
}

/** 有成员加入当前频道时播放两个短促的上行音符。 */
export function playMemberJoin(volume = 1): void {
  play(
    [
      { freq: 740, at: 0, duration: 0.12, type: "triangle" },
      { freq: 988, at: 0.11, duration: 0.16, type: "triangle" },
    ],
    volume, 1.5,
  );
}

/** 有成员离开当前频道时播放两个短促的下行音符。 */
export function playMemberLeave(volume = 1): void {
  play(
    [
      { freq: 659, at: 0, duration: 0.12, type: "triangle" },
      { freq: 494, at: 0.11, duration: 0.16, type: "triangle" },
    ],
    volume, 1.5,
  );
}
