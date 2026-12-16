let sharedAudioCtx: AudioContext | null = null;
let lastPlayedAt = 0;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx || sharedAudioCtx.state === "closed") {
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

export function primeNotificationAudio(): void {
  try {
    const ctx = getAudioContext();
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }
  } catch {
    // Ignore audio context restriction errors
  }
}

/**
 * Plays a very short (~160ms), subtle two-note notification pop/chime
 * similar to modern chat/task-complete alerts.
 */
export function playDownloadCompleteSound(): void {
  try {
    const nowMs = Date.now();
    if (nowMs - lastPlayedAt < 500) return;
    lastPlayedAt = nowMs;

    const ctx = getAudioContext();
    if (!ctx) return;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }

    const t0 = ctx.currentTime + 0.01;

    // Note 1: soft crisp pop (B5 ~988 Hz, 55ms)
    const osc1 = ctx.createOscillator();
    const gain1 = ctx.createGain();
    osc1.type = "sine";
    osc1.frequency.setValueAtTime(987.77, t0);
    gain1.gain.setValueAtTime(0.0001, t0);
    gain1.gain.exponentialRampToValueAtTime(0.14, t0 + 0.012);
    gain1.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.075);
    osc1.connect(gain1);
    gain1.connect(ctx.destination);
    osc1.start(t0);
    osc1.stop(t0 + 0.08);

    // Note 2: bright short resolution (E6 ~1319 Hz, ~110ms)
    const t1 = t0 + 0.06;
    const osc2 = ctx.createOscillator();
    const gain2 = ctx.createGain();
    osc2.type = "sine";
    osc2.frequency.setValueAtTime(1318.51, t1);
    gain2.gain.setValueAtTime(0.0001, t1);
    gain2.gain.exponentialRampToValueAtTime(0.16, t1 + 0.012);
    gain2.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.13);
    osc2.connect(gain2);
    gain2.connect(ctx.destination);
    osc2.start(t1);
    osc2.stop(t1 + 0.14);
  } catch {
    // Ignore playback errors in restricted environments
  }
}
