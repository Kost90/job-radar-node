"use client";
import { useCallback, useEffect, useState } from "react";
import { SOUND_STORAGE_KEY } from "@/lib/constants";
import { play, type SoundKind, setMuted, unlockAudio } from "@/lib/sound";

// storage can be blocked (site data off) or full: sound must never take the page down
function readStored(): boolean {
  try {
    return localStorage.getItem(SOUND_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeStored(muted: boolean): void {
  try {
    localStorage.setItem(SOUND_STORAGE_KEY, muted ? "1" : "0");
  } catch {
    // keep the choice for this visit only
  }
}

export function useSound() {
  const [muted, setMutedState] = useState(false);

  useEffect(() => {
    const stored = readStored();
    setMutedState(stored);
    setMuted(stored);
  }, []);

  useEffect(() => {
    window.addEventListener("pointerdown", unlockAudio, { once: true });
    return () => window.removeEventListener("pointerdown", unlockAudio);
  }, []);

  const toggleMute = useCallback(() => {
    const next = !muted;
    setMutedState(next);
    setMuted(next);
    writeStored(next);
  }, [muted]);

  /** Spread on a button: hover blip, and `click` (or `replay`) sound on click. */
  const soundProps = useCallback(
    (click: Extract<SoundKind, "click" | "replay"> = "click") => ({
      onPointerEnter: () => play("hover"),
      onClick: () => play(click),
    }),
    [],
  );

  return { muted, toggleMute, soundProps };
}
