// Web Audio sounds, no files (DESIGN.md 4). Pure module: no React. Safe to import on the server.

export type SoundKind = "hover" | "click" | "replay";

let ctx: AudioContext | null = null;
let muted = false;

export function setMuted(value: boolean): void {
  muted = value;
}

function clamp01(k: number): number {
  return Number.isFinite(k) ? Math.min(1, Math.max(0, k)) : 0;
}

function isTouch(): boolean {
  return typeof matchMedia === "function" && matchMedia("(hover: none)").matches;
}

/** Create or resume the shared context. Call it from a user gesture (browsers block sound before). */
export function unlockAudio(): AudioContext | null {
  if (typeof AudioContext === "undefined") return null;
  ctx ??= new AudioContext();
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

export function tone(
  c: AudioContext,
  f: number,
  dur: number,
  type: OscillatorType,
  vol: number,
  toF?: number,
  delay = 0,
): void {
  const t = c.currentTime + delay;
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t);
  if (toF) o.frequency.exponentialRampToValueAtTime(toF, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(c.destination);
  o.start(t);
  o.stop(t + dur + 0.05);
}

/** Plays only on a running context: a suspended one keeps currentTime at 0, so queued tones would all burst out at once. */
function withCtx(fn: (c: AudioContext) => void): void {
  if (muted || !ctx || ctx.state !== "running") return;
  fn(ctx);
}

/** User gesture: make sure the context runs, then play. */
function withGesture(fn: (c: AudioContext) => void): void {
  if (muted) return;
  const c = unlockAudio();
  if (c?.state === "running") fn(c);
  else if (c) void c.resume().then(() => fn(c));
}

export const sounds = {
  hover: () => {
    if (isTouch()) return;
    withCtx((c) => tone(c, 1320, 0.07, "sine", 0.03, 1760));
  },
  click: () =>
    withGesture((c) => {
      tone(c, 440, 0.14, "triangle", 0.09, 220);
      tone(c, 880, 0.08, "sine", 0.035, 660, 0.01);
    }),
  replay: () =>
    withGesture((c) => {
      [523, 659, 784, 1047].forEach((f, i) => {
        tone(c, f, 0.3, "sine", 0.05, undefined, i * 0.07);
      });
    }),
  /** k = value / max, 0..1: hovering a chart or skill bar */
  dataTick: (k: number) => withCtx((c) => tone(c, 320 + clamp01(k) * 900, 0.05, "sine", 0.022)),
  rowTick: () => {
    if (isTouch()) return;
    withCtx((c) => tone(c, 990, 0.04, "sine", 0.014));
  },
} as const;

export function play(kind: SoundKind): void {
  sounds[kind]();
}
