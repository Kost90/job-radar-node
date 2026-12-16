import { afterEach, describe, expect, it, vi } from "vitest";

function fakeAudioContext(state = "running") {
  const oscillators: unknown[] = [];
  const param = { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() };
  class FakeCtx {
    currentTime = 0;
    state = state;
    resume = vi.fn(async () => {
      await Promise.resolve();
      this.state = "running";
    });
    destination = {};
    createOscillator() {
      const o = { type: "", frequency: param, connect: (n: unknown) => n, start: vi.fn(), stop: vi.fn() };
      oscillators.push(o);
      return o;
    }
    createGain() {
      return { gain: param, connect: (n: unknown) => n };
    }
  }
  return { FakeCtx, oscillators };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("sound", () => {
  it("click plays two tones", async () => {
    const { FakeCtx, oscillators } = fakeAudioContext();
    vi.stubGlobal("AudioContext", FakeCtx);
    const { sounds } = await import("../src/lib/sound");
    sounds.click();
    expect(oscillators).toHaveLength(2);
  });

  it("replay plays four notes", async () => {
    const { FakeCtx, oscillators } = fakeAudioContext();
    vi.stubGlobal("AudioContext", FakeCtx);
    const { sounds } = await import("../src/lib/sound");
    sounds.replay();
    expect(oscillators).toHaveLength(4);
  });

  it("muted plays nothing", async () => {
    const { FakeCtx, oscillators } = fakeAudioContext();
    vi.stubGlobal("AudioContext", FakeCtx);
    const { sounds, setMuted } = await import("../src/lib/sound");
    setMuted(true);
    sounds.click();
    expect(oscillators).toHaveLength(0);
  });

  it("hover is silent on touch devices", async () => {
    const { FakeCtx, oscillators } = fakeAudioContext();
    vi.stubGlobal("AudioContext", FakeCtx);
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { sounds } = await import("../src/lib/sound");
    sounds.hover();
    expect(oscillators).toHaveLength(0);
  });

  it("does not throw without AudioContext", async () => {
    vi.stubGlobal("AudioContext", undefined);
    const { sounds } = await import("../src/lib/sound");
    expect(() => sounds.click()).not.toThrow();
  });

  it("hover does not play before the context is unlocked, and plays after", async () => {
    const { FakeCtx, oscillators } = fakeAudioContext();
    vi.stubGlobal("AudioContext", FakeCtx);
    const { sounds, unlockAudio } = await import("../src/lib/sound");
    sounds.hover();
    expect(oscillators).toHaveLength(0);
    unlockAudio();
    sounds.hover();
    expect(oscillators).toHaveLength(1);
  });

  it("hover on a suspended context queues nothing", async () => {
    const { FakeCtx, oscillators } = fakeAudioContext("suspended");
    vi.stubGlobal("AudioContext", FakeCtx);
    const { sounds, unlockAudio } = await import("../src/lib/sound");
    unlockAudio();
    sounds.hover();
    sounds.hover();
    expect(oscillators).toHaveLength(0);
  });

  it("click on a suspended context resumes it, then plays", async () => {
    const { FakeCtx, oscillators } = fakeAudioContext("suspended");
    vi.stubGlobal("AudioContext", FakeCtx);
    const { sounds } = await import("../src/lib/sound");
    sounds.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(oscillators).toHaveLength(2);
  });

  it("dataTick survives NaN", async () => {
    const { FakeCtx, oscillators } = fakeAudioContext();
    vi.stubGlobal("AudioContext", FakeCtx);
    const { sounds, unlockAudio } = await import("../src/lib/sound");
    unlockAudio();
    expect(() => sounds.dataTick(0 / 0)).not.toThrow();
    expect(oscillators).toHaveLength(1);
  });
});
