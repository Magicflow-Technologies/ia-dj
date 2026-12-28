export type TransitionStyle = "clean" | "club_sweep" | "dj_pro";

export type TransitionHint = "normal" | "skip_now" | "hora_loca";

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;

  if (!sharedAudioCtx) {
    sharedAudioCtx = new AudioCtx();
  }

  if (sharedAudioCtx.state === "suspended") {
    void sharedAudioCtx.resume().catch(() => {
      // El navegador puede requerir un gesto previo del usuario
    });
  }

  return sharedAudioCtx;
}

function createNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const frameCount = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, frameCount, sampleRate);
  const data = buffer.getChannelData(0);

  // Ruido rosa aproximado (más cálido y agradable que ruido blanco puro)
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;
  for (let i = 0; i < frameCount; i += 1) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.969 * b2 + white * 0.153852;
    b3 = 0.8665 * b3 + white * 0.3104856;
    b4 = 0.55 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.016898;
    data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
    b6 = white * 0.115926;
  }

  return buffer;
}

function volumeScale(masterVolume: number): number {
  const clamped = Math.max(0, Math.min(100, masterVolume));
  return clamped / 100;
}

/**
 * Sweep suave de club: ideal para mezclas normales entre canciones.
 */
export function playClubSweep(masterVolume = 85, durationSec = 1.65): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const scale = volumeScale(masterVolume);
  if (scale <= 0.01) return;

  const now = ctx.currentTime;
  const peakGain = 0.22 * scale;

  const noise = ctx.createBufferSource();
  noise.buffer = createNoiseBuffer(ctx, durationSec);

  const filter = ctx.createBiquadFilter();
  filter.type = "bandpass";
  filter.Q.setValueAtTime(2.6, now);
  filter.frequency.setValueAtTime(240, now);
  filter.frequency.exponentialRampToValueAtTime(2400, now + durationSec * 0.55);
  filter.frequency.exponentialRampToValueAtTime(340, now + durationSec);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(peakGain, now + durationSec * 0.45);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  noise.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);

  noise.start(now);
  noise.stop(now + durationSec + 0.05);
}

/**
 * Efecto Vinyl Brake / corte de tornamesa: ideal cuando el DJ cambia de ritmo (skip_now).
 */
export function playVinylBrake(masterVolume = 85, durationSec = 0.95): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const scale = volumeScale(masterVolume);
  if (scale <= 0.01) return;

  const now = ctx.currentTime;

  // 1. Caída de tono tipo tornamesa frenando
  const osc = ctx.createOscillator();
  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(360, now);
  osc.frequency.exponentialRampToValueAtTime(42, now + durationSec * 0.88);

  const oscFilter = ctx.createBiquadFilter();
  oscFilter.type = "lowpass";
  oscFilter.frequency.setValueAtTime(1400, now);
  oscFilter.frequency.exponentialRampToValueAtTime(180, now + durationSec);

  const oscGain = ctx.createGain();
  oscGain.gain.setValueAtTime(0.001, now);
  oscGain.gain.linearRampToValueAtTime(0.16 * scale, now + 0.06);
  oscGain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

  osc.connect(oscFilter);
  oscFilter.connect(oscGain);
  oscGain.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + durationSec + 0.04);

  // 2. Fricción breve de vinilo / scratch sutil
  const noise = ctx.createBufferSource();
  noise.buffer = createNoiseBuffer(ctx, durationSec * 0.7);

  const noiseFilter = ctx.createBiquadFilter();
  noiseFilter.type = "bandpass";
  noiseFilter.Q.setValueAtTime(4.0, now);
  noiseFilter.frequency.setValueAtTime(1800, now);
  noiseFilter.frequency.exponentialRampToValueAtTime(280, now + durationSec * 0.65);

  const noiseGain = ctx.createGain();
  noiseGain.gain.setValueAtTime(0.001, now);
  noiseGain.gain.linearRampToValueAtTime(0.15 * scale, now + 0.04);
  noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec * 0.68);

  noise.connect(noiseFilter);
  noiseFilter.connect(noiseGain);
  noiseGain.connect(ctx.destination);

  noise.start(now);
  noise.stop(now + durationSec * 0.72);
}

/**
 * Impacto festivo + sub-drop limpio para Hora Loca / energía máxima (9–10).
 */
export function playPartyImpact(masterVolume = 85): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  const scale = volumeScale(masterVolume);
  if (scale <= 0.01) return;

  const now = ctx.currentTime;

  // Sub-bass punch
  const sub = ctx.createOscillator();
  sub.type = "sine";
  sub.frequency.setValueAtTime(135, now);
  sub.frequency.exponentialRampToValueAtTime(38, now + 0.55);

  const subGain = ctx.createGain();
  subGain.gain.setValueAtTime(0.001, now);
  subGain.gain.linearRampToValueAtTime(0.32 * scale, now + 0.025);
  subGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.7);

  sub.connect(subGain);
  subGain.connect(ctx.destination);
  sub.start(now);
  sub.stop(now + 0.75);

  // Ráfaga aérea brillante
  const air = ctx.createBufferSource();
  air.buffer = createNoiseBuffer(ctx, 1.1);

  const airFilter = ctx.createBiquadFilter();
  airFilter.type = "highpass";
  airFilter.frequency.setValueAtTime(900, now);
  airFilter.frequency.exponentialRampToValueAtTime(3500, now + 0.35);

  const airGain = ctx.createGain();
  airGain.gain.setValueAtTime(0.001, now);
  airGain.gain.linearRampToValueAtTime(0.16 * scale, now + 0.03);
  airGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.0);

  air.connect(airFilter);
  airFilter.connect(airGain);
  airGain.connect(ctx.destination);
  air.start(now);
  air.stop(now + 1.05);
}

/**
 * Selecciona y dispara el efecto DJ apropiado según el estilo y tipo de transición.
 */
export function triggerDjTransitionSfx(
  style: TransitionStyle,
  hint: TransitionHint,
  masterVolume: number
): void {
  if (style === "clean") return;

  if (style === "club_sweep") {
    playClubSweep(masterVolume, 1.5);
    return;
  }

  // Modo DJ Pro adaptativo
  if (hint === "skip_now") {
    playVinylBrake(masterVolume, 0.95);
  } else if (hint === "hora_loca") {
    playPartyImpact(masterVolume);
  } else {
    playClubSweep(masterVolume, 1.65);
  }
}
