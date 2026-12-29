"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type {
  DjVoiceId,
  DjVoiceProvider,
  SystemLogLevel,
} from "@/types/dj";

export type VoiceEngineUsed = "gemini_tts" | "browser_free" | null;

export interface UseDjVoiceOptions {
  enabled: boolean;
  provider: DjVoiceProvider;
  voiceId: DjVoiceId;
  voiceVolume: number; // 0 a 100
  boothMicFx: boolean;
  cooldownSeconds: number;
  onDuckStart: () => void;
  onDuckEnd: () => void;
  onLog: (message: string, level?: SystemLogLevel) => void;
}

export interface SpeakOptions {
  force?: boolean;
  energyHint?: number;
}

const DUCK_SETTLE_DELAY_MS = 280;
const TTS_FETCH_TIMEOUT_MS = 12000;

let sharedVoiceAudioCtx: AudioContext | null = null;

function getVoiceAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedVoiceAudioCtx) {
    sharedVoiceAudioCtx = new AudioCtx();
  }
  if (sharedVoiceAudioCtx.state === "suspended") {
    void sharedVoiceAudioCtx.resume().catch(() => {
      // Ignorar si requiere gesto previo
    });
  }
  return sharedVoiceAudioCtx;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pickBestBrowserSpanishVoice(): SpeechSynthesisVoice | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) {
    return null;
  }
  const voices = window.speechSynthesis.getVoices();
  if (voices.length === 0) return null;

  const priorities = [
    (v: SpeechSynthesisVoice) =>
      v.lang.toLowerCase() === "es-pe" && /natural|online|alex/i.test(v.name),
    (v: SpeechSynthesisVoice) => v.lang.toLowerCase() === "es-pe",
    (v: SpeechSynthesisVoice) =>
      /^es-(co|mx|ar|cl|419)/i.test(v.lang) && /natural|online/i.test(v.name),
    (v: SpeechSynthesisVoice) => /^es-(co|mx|ar|cl|419)/i.test(v.lang),
    (v: SpeechSynthesisVoice) => v.lang.toLowerCase().startsWith("es"),
  ];

  for (const matcher of priorities) {
    const found = voices.find(matcher);
    if (found) return found;
  }

  return null;
}

export function useDjVoice({
  enabled,
  provider,
  voiceId,
  voiceVolume,
  boothMicFx,
  cooldownSeconds,
  onDuckStart,
  onDuckEnd,
  onLog,
}: UseDjVoiceOptions) {
  const [isSpeaking, setIsSpeaking] = useState<boolean>(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState<boolean>(false);
  const [currentSpokenText, setCurrentSpokenText] = useState<string | null>(
    null
  );
  const [lastEngineUsed, setLastEngineUsed] = useState<VoiceEngineUsed>(null);

  const isBusyRef = useRef<boolean>(false);
  const lastSpokeAtRef = useRef<number>(0);
  const speakTokenRef = useRef<number>(0);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const activeSourceRef = useRef<AudioBufferSourceNode | null>(null);
  const activeHtmlAudioRef = useRef<HTMLAudioElement | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);

  const enabledRef = useRef(enabled);
  const providerRef = useRef(provider);
  const voiceIdRef = useRef(voiceId);
  const voiceVolumeRef = useRef(voiceVolume);
  const boothMicFxRef = useRef(boothMicFx);
  const cooldownSecondsRef = useRef(cooldownSeconds);
  const onDuckStartRef = useRef(onDuckStart);
  const onDuckEndRef = useRef(onDuckEnd);
  const onLogRef = useRef(onLog);

  enabledRef.current = enabled;
  providerRef.current = provider;
  voiceIdRef.current = voiceId;
  voiceVolumeRef.current = voiceVolume;
  boothMicFxRef.current = boothMicFx;
  cooldownSecondsRef.current = cooldownSeconds;
  onDuckStartRef.current = onDuckStart;
  onDuckEndRef.current = onDuckEnd;
  onLogRef.current = onLog;

  const cleanupPlaybackResources = useCallback(() => {
    fetchAbortRef.current?.abort();
    fetchAbortRef.current = null;

    if (activeSourceRef.current) {
      try {
        activeSourceRef.current.stop();
        activeSourceRef.current.disconnect();
      } catch {
        // Ignorar
      }
      activeSourceRef.current = null;
    }

    if (activeHtmlAudioRef.current) {
      try {
        activeHtmlAudioRef.current.pause();
        activeHtmlAudioRef.current.src = "";
      } catch {
        // Ignorar
      }
      activeHtmlAudioRef.current = null;
    }

    if (activeObjectUrlRef.current) {
      URL.revokeObjectURL(activeObjectUrlRef.current);
      activeObjectUrlRef.current = null;
    }

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignorar
      }
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    speakTokenRef.current += 1;
    cleanupPlaybackResources();
    const wasBusy = isBusyRef.current;
    isBusyRef.current = false;
    setIsLoadingAudio(false);
    setIsSpeaking(false);
    setCurrentSpokenText(null);
    if (wasBusy) {
      onDuckEndRef.current();
    }
  }, [cleanupPlaybackResources]);

  useEffect(() => {
    return () => {
      speakTokenRef.current += 1;
      cleanupPlaybackResources();
    };
  }, [cleanupPlaybackResources]);

  const playAudioBuffer = useCallback(
    async (
      audioBytes: ArrayBuffer,
      mimeType: string,
      token: number
    ): Promise<void> => {
      const ctx = getVoiceAudioContext();
      const gainLevel = Math.max(
        0,
        Math.min(1.3, (voiceVolumeRef.current / 100) * 1.15)
      );

      if (ctx) {
        try {
          const decoded = await ctx.decodeAudioData(audioBytes.slice(0));
          if (speakTokenRef.current !== token) return;

          await new Promise<void>((resolve) => {
            const source = ctx.createBufferSource();
            source.buffer = decoded;
            activeSourceRef.current = source;

            const masterGain = ctx.createGain();
            masterGain.gain.setValueAtTime(gainLevel, ctx.currentTime);

            if (boothMicFxRef.current) {
              // Cadena sutil de micrófono de cabina DJ: corte graves + presencia vocal + compresor suave
              const highpass = ctx.createBiquadFilter();
              highpass.type = "highpass";
              highpass.frequency.setValueAtTime(110, ctx.currentTime);

              const presence = ctx.createBiquadFilter();
              presence.type = "peaking";
              presence.frequency.setValueAtTime(2900, ctx.currentTime);
              presence.Q.setValueAtTime(1.1, ctx.currentTime);
              presence.gain.setValueAtTime(3.0, ctx.currentTime);

              const compressor = ctx.createDynamicsCompressor();
              compressor.threshold.setValueAtTime(-18, ctx.currentTime);
              compressor.knee.setValueAtTime(14, ctx.currentTime);
              compressor.ratio.setValueAtTime(3.5, ctx.currentTime);
              compressor.attack.setValueAtTime(0.008, ctx.currentTime);
              compressor.release.setValueAtTime(0.14, ctx.currentTime);

              source.connect(highpass);
              highpass.connect(presence);
              presence.connect(compressor);
              compressor.connect(masterGain);
              masterGain.connect(ctx.destination);
            } else {
              source.connect(masterGain);
              masterGain.connect(ctx.destination);
            }

            source.onended = () => {
              if (activeSourceRef.current === source) {
                activeSourceRef.current = null;
              }
              resolve();
            };

            source.start(0);
          });
          return;
        } catch {
          // Si decodeAudioData falla, usamos HTMLAudio como respaldo inmediato
        }
      }

      if (speakTokenRef.current !== token) return;

      const blob = new Blob([audioBytes], { type: mimeType || "audio/wav" });
      const url = URL.createObjectURL(blob);
      activeObjectUrlRef.current = url;

      await new Promise<void>((resolve, reject) => {
        const audio = new Audio(url);
        audio.volume = Math.max(0, Math.min(1, voiceVolumeRef.current / 100));
        activeHtmlAudioRef.current = audio;

        const finish = () => {
          if (activeHtmlAudioRef.current === audio) {
            activeHtmlAudioRef.current = null;
          }
          if (activeObjectUrlRef.current === url) {
            URL.revokeObjectURL(url);
            activeObjectUrlRef.current = null;
          }
          resolve();
        };

        audio.onended = finish;
        audio.onerror = () => {
          finish();
          reject(new Error("No se pudo reproducir el audio del locutor."));
        };

        void audio.play().catch((err) => {
          finish();
          reject(err);
        });
      });
    },
    []
  );

  const speakWithBrowser = useCallback(
    async (text: string, token: number): Promise<void> => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        throw new Error("El navegador no soporta Web Speech API.");
      }

      await new Promise<void>((resolve) => {
        if (speakTokenRef.current !== token) {
          resolve();
          return;
        }

        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(text);
        const spanishVoice = pickBestBrowserSpanishVoice();
        if (spanishVoice) {
          utterance.voice = spanishVoice;
          utterance.lang = spanishVoice.lang;
        } else {
          utterance.lang = "es-PE";
        }

        utterance.rate = 1.07;
        utterance.pitch = 1.03;
        utterance.volume = Math.max(
          0,
          Math.min(1, voiceVolumeRef.current / 100)
        );

        utterance.onend = () => resolve();
        utterance.onerror = () => resolve();

        window.speechSynthesis.speak(utterance);
      });
    },
    []
  );

  const speak = useCallback(
    async (text: string, options?: SpeakOptions): Promise<boolean> => {
      const cleanText = text.trim();
      if (!cleanText) return false;

      const force = Boolean(options?.force);

      if (!force) {
        if (!enabledRef.current) return false;
        if (isBusyRef.current) return false;
        const elapsedMs = Date.now() - lastSpokeAtRef.current;
        if (elapsedMs < cooldownSecondsRef.current * 1000) {
          return false;
        }
      } else if (isBusyRef.current) {
        stopSpeaking();
      }

      const token = speakTokenRef.current + 1;
      speakTokenRef.current = token;
      isBusyRef.current = true;
      setCurrentSpokenText(cleanText);

      let didStartDucking = false;

      try {
        // Modo 100% gratis del navegador (0 consumo API)
        if (providerRef.current === "browser_free") {
          setIsSpeaking(true);
          didStartDucking = true;
          onDuckStartRef.current();
          await sleep(DUCK_SETTLE_DELAY_MS);
          if (speakTokenRef.current !== token) return false;

          setLastEngineUsed("browser_free");
          onLogRef.current(`Locutor (Voz navegador $0): "${cleanText}"`, "info");
          await speakWithBrowser(cleanText, token);
          if (speakTokenRef.current !== token) return false;
          lastSpokeAtRef.current = Date.now();
          return true;
        }

        // Modo Gemini TTS (con rotación automática de modelos): sintetizar PRIMERO antes de bajar la música
        setIsLoadingAudio(true);
        let audioBuffer: ArrayBuffer | null = null;
        let mimeType = "audio/wav";
        let usedModel = "gemini-tts";

        try {
          const controller = new AbortController();
          fetchAbortRef.current = controller;
          const timeoutId = window.setTimeout(
            () => controller.abort(),
            TTS_FETCH_TIMEOUT_MS
          );

          const res = await fetch("/api/tts", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              text: cleanText,
              voice: voiceIdRef.current,
              energyHint: options?.energyHint ?? 7,
            }),
            signal: controller.signal,
          });

          window.clearTimeout(timeoutId);
          fetchAbortRef.current = null;

          if (!res.ok) {
            let errDetail = `HTTP ${res.status}`;
            try {
              const errJson = (await res.json()) as { error?: string };
              if (errJson.error) errDetail = errJson.error;
            } catch {
              // Ignorar si no es JSON
            }
            throw new Error(errDetail);
          }

          mimeType = res.headers.get("Content-Type") || "audio/wav";
          usedModel = res.headers.get("X-TTS-Model") || "gemini-tts";
          audioBuffer = await res.arrayBuffer();
        } catch (err) {
          if (speakTokenRef.current !== token) return false;
          const detail = err instanceof Error ? err.message : "error de red";
          console.warn(
            "[useDjVoice] Falló Gemini TTS, usando respaldo del navegador:",
            detail
          );
          onLogRef.current(
            `Gemini TTS: ${detail} — Usando voz del navegador como respaldo.`,
            "warning"
          );
        }

        if (speakTokenRef.current !== token) return false;

        // Activar Audio Ducking suave justo antes de soltar la voz
        setIsLoadingAudio(false);
        setIsSpeaking(true);
        didStartDucking = true;
        onDuckStartRef.current();
        await sleep(DUCK_SETTLE_DELAY_MS);

        if (speakTokenRef.current !== token) return false;

        if (audioBuffer && audioBuffer.byteLength > 200) {
          setLastEngineUsed("gemini_tts");
          onLogRef.current(
            `Locutor Peruano al aire (${voiceIdRef.current} • ${usedModel}): "${cleanText}"`,
            "success"
          );
          await playAudioBuffer(audioBuffer, mimeType, token);
        } else {
          setLastEngineUsed("browser_free");
          await speakWithBrowser(cleanText, token);
        }

        if (speakTokenRef.current !== token) return false;
        lastSpokeAtRef.current = Date.now();
        return true;
      } catch (err) {
        if (speakTokenRef.current === token) {
          const msg =
            err instanceof Error
              ? err.message
              : "No se pudo reproducir la voz del locutor.";
          onLogRef.current(`Error voz locutor: ${msg}`, "error");
        }
        return false;
      } finally {
        if (speakTokenRef.current === token) {
          isBusyRef.current = false;
          setIsLoadingAudio(false);
          setIsSpeaking(false);
          setCurrentSpokenText(null);
          if (didStartDucking) {
            onDuckEndRef.current();
          }
        }
      }
    },
    [playAudioBuffer, speakWithBrowser, stopSpeaking]
  );

  return {
    isSpeaking,
    isLoadingAudio,
    currentSpokenText,
    lastEngineUsed,
    speak,
    stopSpeaking,
  };
}
