// Web Audio API: глобальный "beep" для сообщений из МК
let audioCtx: AudioContext | null = null;
let currentOsc: OscillatorNode | null = null;
let currentGain: GainNode | null = null;
let currentStopTimeout: number | null = null;
let currentPatternTimeout: number | null = null;

export const ensureAudioCtx = () => {
  if (!audioCtx) {
    const Ctor =
      (window as any).AudioContext ||
      (window as any).webkitAudioContext;
    if (!Ctor) return null;
    audioCtx = new Ctor();
  }
  const ctx = audioCtx;
  if (!ctx) return null;
  if (ctx.state === 'suspended') {
    ctx.resume();
  }
  return ctx;
};

/** Вызвать при действии пользователя (клик Connect/Live/Бип). Прогревает контекст тихим импульсом, чтобы МК мог потом включать звук. */
export const unlockAudioForBeep = () => {
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  if (ctx.state === 'suspended') ctx.resume();
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    gain.gain.setValueAtTime(0, ctx.currentTime);
    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.001);
  } catch {
    // игнор при ошибке прогрева
  }
};

export const stopGlobalBeep = () => {
  if (currentStopTimeout !== null) {
    window.clearTimeout(currentStopTimeout);
    currentStopTimeout = null;
  }
  if (currentPatternTimeout !== null) {
    window.clearTimeout(currentPatternTimeout);
    currentPatternTimeout = null;
  }
  if (currentOsc) {
    try {
      currentOsc.stop();
    } catch {
      // ignore
    }
    currentOsc.disconnect();
    currentOsc = null;
  }
  if (currentGain) {
    currentGain.disconnect();
    currentGain = null;
  }
};

export const startGlobalBeep = (totalDurationMs = 400, freq = 880) => {
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  const doPlay = () => {
    stopGlobalBeep();
    const beepLengthMs = 400;
    const pauseMs = 200;
    const periodMs = beepLengthMs + pauseMs;
    const repeats = Math.max(1, Math.floor(totalDurationMs / periodMs) || 1);
    let count = 0;

    const playSingleBeep = () => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = freq;
      osc.connect(gain);
      gain.connect(ctx.destination);
      const now = ctx.currentTime;
      gain.gain.setValueAtTime(0, now);
      gain.gain.linearRampToValueAtTime(0.3, now + 0.01);
      gain.gain.linearRampToValueAtTime(0, now + beepLengthMs / 1000);
      osc.start(now);
      osc.stop(now + (beepLengthMs + 50) / 1000);
      currentOsc = osc;
      currentGain = gain;
    };

    const loop = () => {
      if (count >= repeats) return;
      playSingleBeep();
      count += 1;
      currentStopTimeout = window.setTimeout(loop, periodMs);
    };
    loop();
    currentPatternTimeout = window.setTimeout(() => {
      stopGlobalBeep();
    }, totalDurationMs + 200);
  };

  if (ctx.state === 'running') {
    doPlay();
  } else if (ctx.state === 'suspended') {
    ctx.resume().then(() => { if (ctx.state === 'running') doPlay(); }).catch(() => {});
  }
};
