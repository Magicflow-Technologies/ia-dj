"use client";

import { useEffect, useRef, useState } from "react";
import {
  triggerDjTransitionSfx,
  type TransitionHint,
  type TransitionStyle,
} from "@/lib/djSfx";
import {
  getYouTubeTrackKey,
  loadYouTubeIframeAPI,
  type YTNamespace,
  type YTPlayerInstance,
} from "@/lib/youtube";

type DeckId = "A" | "B";

export interface DualDeckStatus {
  activeDeck: DeckId;
  isCrossfading: boolean;
  crossfadeProgress: number; // 0..1
  preloadedNextId: string | null;
}

export interface DualDeckYouTubePlayerProps {
  videoId: string;
  startSeconds?: number;
  endSeconds?: number | null;
  nextVideoId?: string | null;
  nextStartSeconds?: number;
  volume: number; // 0 a 100
  isPlaying: boolean;
  crossfadeSeconds: number; // 4, 6, 8
  transitionStyle: TransitionStyle;
  transitionHint?: TransitionHint;
  onRequestNaturalNext: () => void;
  onError: (videoId: string, errorCode: number, reason: string) => void;
  onPlayingChange?: (playing: boolean) => void;
  onTrackStarted?: (videoId: string) => void;
  onDeckStatusChange?: (status: DualDeckStatus) => void;
  onReady?: () => void;
  className?: string;
}

const YT_ERROR_REASONS: Record<number, string> = {
  2: "ID de video inválido",
  5: "Error del reproductor HTML5",
  100: "Video no encontrado o privado",
  101: "Inserción bloqueada por el propietario",
  150: "Inserción bloqueada por el propietario",
};

const INCOMING_BUFFER_TIMEOUT_MS = 2800;
const SKIP_NOW_CROSSFADE_MS = 2200;

function getErrorReason(code: number): string {
  return YT_ERROR_REASONS[code] ?? `Error de reproducción (código ${code})`;
}

function otherDeck(deck: DeckId): DeckId {
  return deck === "A" ? "B" : "A";
}

function clampVolume(vol: number): number {
  if (!Number.isFinite(vol)) return 0;
  return Math.max(0, Math.min(100, vol));
}

function applyDeckVolume(player: YTPlayerInstance | null, vol: number): void {
  if (!player) return;
  const safe = Math.round(clampVolume(vol));
  try {
    if (safe === 0) {
      player.setVolume(0);
      if (!player.isMuted()) {
        player.mute();
      }
    } else {
      if (player.isMuted()) {
        player.unMute();
      }
      player.setVolume(safe);
    }
  } catch {
    // Ignorar si el reproductor está en transición
  }
}

export function DualDeckYouTubePlayer({
  videoId,
  startSeconds = 0,
  endSeconds = null,
  nextVideoId = null,
  nextStartSeconds = 0,
  volume,
  isPlaying,
  crossfadeSeconds,
  transitionStyle,
  transitionHint = "normal",
  onRequestNaturalNext,
  onError,
  onPlayingChange,
  onTrackStarted,
  onDeckStatusChange,
  onReady,
  className = "",
}: DualDeckYouTubePlayerProps) {
  const containerARef = useRef<HTMLDivElement | null>(null);
  const containerBRef = useRef<HTMLDivElement | null>(null);

  const playersRef = useRef<Record<DeckId, YTPlayerInstance | null>>({
    A: null,
    B: null,
  });
  const readyRef = useRef<Record<DeckId, boolean>>({ A: false, B: false });
  const deckVideoRef = useRef<Record<DeckId, string | null>>({
    A: null,
    B: null,
  });

  const activeDeckRef = useRef<DeckId>("A");
  const isCrossfadingRef = useRef<boolean>(false);
  const crossfadeRafRef = useRef<number | null>(null);
  const activeTrackKey = getYouTubeTrackKey(videoId, startSeconds);
  const nextTrackKey = nextVideoId
    ? getYouTubeTrackKey(nextVideoId, nextStartSeconds)
    : null;

  const pendingIncomingRef = useRef<{
    seq: number;
    outgoing: DeckId;
    incoming: DeckId;
    videoId: string;
    startSeconds: number;
    trackKey: string;
    hint: TransitionHint;
    timeoutId: number | null;
    startedFade: boolean;
  } | null>(null);
  const transitionSeqRef = useRef<number>(0);

  const startedTrackKeyRef = useRef<string | null>(null);
  const naturalNextTriggeredForRef = useRef<string | null>(null);
  const lastErroredVideoRef = useRef<string | null>(null);
  const errorSkipTimerRef = useRef<number | null>(null);

  const appliedVolumeRef = useRef<number>(clampVolume(volume));
  const volumeRafRef = useRef<number | null>(null);
  const announcedReadyRef = useRef<boolean>(false);

  // Refs sincronizadas con props y callbacks
  const videoIdRef = useRef<string>(videoId);
  const startSecondsRef = useRef<number>(startSeconds);
  const endSecondsRef = useRef<number | null>(endSeconds);
  const activeTrackKeyRef = useRef<string>(activeTrackKey);
  const nextVideoIdRef = useRef<string | null>(nextVideoId);
  const nextStartSecondsRef = useRef<number>(nextStartSeconds);
  const nextTrackKeyRef = useRef<string | null>(nextTrackKey);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const volumeRef = useRef<number>(clampVolume(volume));
  const crossfadeSecondsRef = useRef<number>(crossfadeSeconds);
  const transitionStyleRef = useRef<TransitionStyle>(transitionStyle);
  const transitionHintRef = useRef<TransitionHint>(transitionHint);
  const onRequestNaturalNextRef = useRef(onRequestNaturalNext);
  const onErrorRef = useRef(onError);
  const onPlayingChangeRef = useRef(onPlayingChange);
  const onTrackStartedRef = useRef(onTrackStarted);
  const onDeckStatusChangeRef = useRef(onDeckStatusChange);
  const onReadyRef = useRef(onReady);

  videoIdRef.current = videoId;
  startSecondsRef.current = Math.max(0, Math.floor(startSeconds || 0));
  endSecondsRef.current =
    typeof endSeconds === "number" &&
    Number.isFinite(endSeconds) &&
    endSeconds > startSecondsRef.current
      ? Math.floor(endSeconds)
      : null;
  activeTrackKeyRef.current = activeTrackKey;
  nextVideoIdRef.current = nextVideoId;
  nextStartSecondsRef.current = Math.max(0, Math.floor(nextStartSeconds || 0));
  nextTrackKeyRef.current = nextTrackKey;
  isPlayingRef.current = isPlaying;
  volumeRef.current = clampVolume(volume);
  crossfadeSecondsRef.current = Math.max(2, Math.min(12, crossfadeSeconds));
  transitionStyleRef.current = transitionStyle;
  transitionHintRef.current = transitionHint;
  onRequestNaturalNextRef.current = onRequestNaturalNext;
  onErrorRef.current = onError;
  onPlayingChangeRef.current = onPlayingChange;
  onTrackStartedRef.current = onTrackStarted;
  onDeckStatusChangeRef.current = onDeckStatusChange;
  onReadyRef.current = onReady;

  const [apiStatus, setApiStatus] = useState<"loading" | "ready" | "error">(
    "loading"
  );
  const [activeDeck, setActiveDeck] = useState<DeckId>("A");
  const [isCrossfading, setIsCrossfading] = useState<boolean>(false);
  const [crossfadeProgress, setCrossfadeProgress] = useState<number>(0);
  const [preloadedNextId, setPreloadedNextId] = useState<string | null>(null);

  // Notificar estado del Doble Deck al padre
  useEffect(() => {
    onDeckStatusChangeRef.current?.({
      activeDeck,
      isCrossfading,
      crossfadeProgress,
      preloadedNextId,
    });
  }, [activeDeck, isCrossfading, crossfadeProgress, preloadedNextId]);

  const cancelCrossfadeTimers = () => {
    if (crossfadeRafRef.current !== null) {
      window.cancelAnimationFrame(crossfadeRafRef.current);
      crossfadeRafRef.current = null;
    }
    if (pendingIncomingRef.current?.timeoutId != null) {
      window.clearTimeout(pendingIncomingRef.current.timeoutId);
      pendingIncomingRef.current.timeoutId = null;
    }
  };

  // Precargar la siguiente canción en el deck en espera (standby)
  const cueNextOnStandby = (
    standby: DeckId,
    targetNextId: string | null,
    targetStartSeconds = 0
  ) => {
    if (!targetNextId || isCrossfadingRef.current) return;
    const player = playersRef.current[standby];
    if (!player || !readyRef.current[standby]) return;
    const safeStart = Math.max(0, Math.floor(targetStartSeconds || 0));
    const targetKey = getYouTubeTrackKey(targetNextId, safeStart);
    if (deckVideoRef.current[standby] === targetKey) {
      setPreloadedNextId(targetKey);
      return;
    }

    try {
      applyDeckVolume(player, 0);
      player.cueVideoById({ videoId: targetNextId, startSeconds: safeStart });
      deckVideoRef.current[standby] = targetKey;
      setPreloadedNextId(targetKey);
    } catch {
      // Ignorar si standby está en transición
    }
  };

  // Arranca el Crossfade Equal-Power una vez que el deck entrante confirmó PLAYING (o timeout)
  const beginEqualPowerCrossfade = (seq: number) => {
    const pending = pendingIncomingRef.current;
    if (!pending || pending.seq !== seq || pending.startedFade) return;

    pending.startedFade = true;
    if (pending.timeoutId !== null) {
      window.clearTimeout(pending.timeoutId);
      pending.timeoutId = null;
    }

    const outgoingPlayer = playersRef.current[pending.outgoing];
    const incomingPlayer = playersRef.current[pending.incoming];
    if (!incomingPlayer) return;

    // Notificar inicio real de la nueva canción al Director DJ
    if (startedTrackKeyRef.current !== pending.trackKey) {
      startedTrackKeyRef.current = pending.trackKey;
      onTrackStartedRef.current?.(pending.trackKey);
    }

    isCrossfadingRef.current = true;
    setIsCrossfading(true);
    setCrossfadeProgress(0);

    // Disparar efecto DJ Web Audio API según estilo y contexto
    triggerDjTransitionSfx(
      transitionStyleRef.current,
      pending.hint,
      volumeRef.current
    );

    const fadeDurationMs =
      pending.hint === "skip_now"
        ? SKIP_NOW_CROSSFADE_MS
        : crossfadeSecondsRef.current * 1000;

    const startTime = performance.now();

    const step = (now: number) => {
      if (
        !pendingIncomingRef.current ||
        pendingIncomingRef.current.seq !== seq
      ) {
        return;
      }

      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / fadeDurationMs);

      // Curva Equal-Power: mantiene la energía sonora constante en el centro del cruce
      const outGain = Math.cos(t * Math.PI * 0.5);
      const inGain = Math.sin(t * Math.PI * 0.5);
      const master = volumeRef.current;

      applyDeckVolume(outgoingPlayer, master * outGain);
      applyDeckVolume(incomingPlayer, master * inGain);
      setCrossfadeProgress(t);

      if (t < 1) {
        crossfadeRafRef.current = window.requestAnimationFrame(step);
      } else {
        crossfadeRafRef.current = null;
        // Finalizar cruce: silenciar y pausar deck saliente, promover entrante a activo
        if (outgoingPlayer) {
          applyDeckVolume(outgoingPlayer, 0);
          try {
            outgoingPlayer.pauseVideo();
          } catch {
            // Ignorar
          }
        }

        applyDeckVolume(incomingPlayer, volumeRef.current);
        appliedVolumeRef.current = volumeRef.current;

        const finishedOutgoing = pending.outgoing;
        const finishedIncoming = pending.incoming;

        activeDeckRef.current = finishedIncoming;
        isCrossfadingRef.current = false;
        pendingIncomingRef.current = null;

        setActiveDeck(finishedIncoming);
        setIsCrossfading(false);
        setCrossfadeProgress(0);

        // Precargar automáticamente la próxima canción en el deck que acaba de quedar libre
        cueNextOnStandby(
          finishedOutgoing,
          nextVideoIdRef.current,
          nextStartSecondsRef.current
        );
      }
    };

    crossfadeRafRef.current = window.requestAnimationFrame(step);
  };

  // Inicialización blindada de Deck A y Deck B en un único ciclo (Strict Mode safe)
  useEffect(() => {
    let cancelled = false;
    const containerA = containerARef.current;
    const containerB = containerBRef.current;
    const playersMap = playersRef.current;
    if (!containerA || !containerB) return;

    const clearErrorTimer = () => {
      if (errorSkipTimerRef.current !== null) {
        window.clearTimeout(errorSkipTimerRef.current);
        errorSkipTimerRef.current = null;
      }
    };

    const createDeckPlayer = (
      YT: YTNamespace,
      deck: DeckId,
      container: HTMLDivElement,
      initialVideo: string,
      initialStartSeconds: number
    ) => {
      container.innerHTML = "";
      const mountNode = document.createElement("div");
      mountNode.style.width = "100%";
      mountNode.style.height = "100%";
      container.appendChild(mountNode);

      const safeInitStart = Math.max(0, Math.floor(initialStartSeconds || 0));
      deckVideoRef.current[deck] = getYouTubeTrackKey(
        initialVideo,
        safeInitStart
      );

      const player = new YT.Player(mountNode, {
        videoId: initialVideo,
        width: "100%",
        height: "100%",
        playerVars: {
          autoplay: deck === "A" && isPlayingRef.current ? 1 : 0,
          controls: 1,
          rel: 0,
          modestbranding: 1,
          playsinline: 1,
          enablejsapi: 1,
          iv_load_policy: 3,
          start: safeInitStart > 0 ? safeInitStart : undefined,
          origin: window.location.origin,
        },
        events: {
          onReady: (event) => {
            if (cancelled) return;
            readyRef.current[deck] = true;

            if (deck === activeDeckRef.current) {
              applyDeckVolume(event.target, volumeRef.current);
              if (
                videoIdRef.current &&
                activeTrackKeyRef.current !== deckVideoRef.current[deck]
              ) {
                deckVideoRef.current[deck] = activeTrackKeyRef.current;
                if (isPlayingRef.current) {
                  event.target.loadVideoById({
                    videoId: videoIdRef.current,
                    startSeconds: startSecondsRef.current,
                  });
                } else {
                  event.target.cueVideoById({
                    videoId: videoIdRef.current,
                    startSeconds: startSecondsRef.current,
                  });
                }
              } else if (isPlayingRef.current) {
                event.target.playVideo();
              }
            } else {
              // Deck en espera arranca silenciado con la próxima canción precargada
              applyDeckVolume(event.target, 0);
              if (nextVideoIdRef.current) {
                cueNextOnStandby(
                  deck,
                  nextVideoIdRef.current,
                  nextStartSecondsRef.current
                );
              }
            }

            if (readyRef.current.A && !announcedReadyRef.current) {
              announcedReadyRef.current = true;
              setApiStatus("ready");
              onReadyRef.current?.();
            }
          },
          onStateChange: (event) => {
            if (cancelled) return;
            const state = event.data;
            const pending = pendingIncomingRef.current;

            // Si este deck es el INCOMING esperando buffering para arrancar el crossfade:
            if (pending && pending.incoming === deck) {
              if (state === YT.PlayerState.PLAYING && !pending.startedFade) {
                beginEqualPowerCrossfade(pending.seq);
              }
              return;
            }

            // Si este deck es el OUTGOING saliendo en crossfade, ignorar por completo su ENDED/PAUSED
            // para evitar que el fin natural de la canción saliente dispare un salto falso en la entrante
            if (pending && pending.outgoing === deck) {
              return;
            }

            // Ignorar eventos del deck standby cuando no está en transición
            if (deck !== activeDeckRef.current) {
              return;
            }

            if (state === YT.PlayerState.ENDED) {
              const currentKey = activeTrackKeyRef.current;
              if (
                currentKey &&
                naturalNextTriggeredForRef.current !== currentKey
              ) {
                naturalNextTriggeredForRef.current = currentKey;
                startedTrackKeyRef.current = null;
                onRequestNaturalNextRef.current();
              }
            } else if (state === YT.PlayerState.PLAYING) {
              if (!isCrossfadingRef.current) {
                applyDeckVolume(event.target, volumeRef.current);
              }

              const currentKey = activeTrackKeyRef.current;
              if (currentKey && startedTrackKeyRef.current !== currentKey) {
                startedTrackKeyRef.current = currentKey;
                onTrackStartedRef.current?.(currentKey);
              }

              if (!isPlayingRef.current) {
                onPlayingChangeRef.current?.(true);
              }
            } else if (state === YT.PlayerState.PAUSED) {
              if (!isCrossfadingRef.current && !pendingIncomingRef.current) {
                if (isPlayingRef.current) {
                  onPlayingChangeRef.current?.(false);
                }
              }
            }
          },
          onError: (event) => {
            if (cancelled) return;
            const code = event.data;
            const pending = pendingIncomingRef.current;

            // Caso 1: Falló el deck entrante durante una transición -> abortar cruce y auto-skip
            if (pending && pending.incoming === deck) {
              const failedId = pending.videoId;
              const failedKey = pending.trackKey;
              const outgoingPlayer = playersRef.current[pending.outgoing];
              cancelCrossfadeTimers();
              pendingIncomingRef.current = null;
              isCrossfadingRef.current = false;
              setIsCrossfading(false);
              setCrossfadeProgress(0);
              if (outgoingPlayer) {
                applyDeckVolume(outgoingPlayer, volumeRef.current);
              }

              if (lastErroredVideoRef.current === failedKey) return;
              lastErroredVideoRef.current = failedKey;
              clearErrorTimer();

              const reason = getErrorReason(code);
              errorSkipTimerRef.current = window.setTimeout(() => {
                if (cancelled) return;
                errorSkipTimerRef.current = null;
                onErrorRef.current(failedId, code, reason);
              }, 350);
              return;
            }

            // Ignorar errores del deck saliente mientras termina de desvanecerse
            if (pending && pending.outgoing === deck) {
              return;
            }

            // Caso 2: Falló el deck activo -> auto-skip rápido (< 1s)
            if (deck === activeDeckRef.current) {
              const failedId = videoIdRef.current;
              const failedKey = activeTrackKeyRef.current;
              if (lastErroredVideoRef.current === failedKey) return;
              lastErroredVideoRef.current = failedKey;
              clearErrorTimer();

              const reason = getErrorReason(code);
              errorSkipTimerRef.current = window.setTimeout(() => {
                if (cancelled) return;
                errorSkipTimerRef.current = null;
                onErrorRef.current(failedId, code, reason);
              }, 350);
            }
            // Caso 3: Falló precarga silenciosa en standby -> no interrumpir canción actual
          },
        },
      });

      playersRef.current[deck] = player;
    };

    loadYouTubeIframeAPI()
      .then((YT) => {
        if (cancelled || !containerARef.current || !containerBRef.current) return;
        const initA = videoIdRef.current;
        const initStartA = startSecondsRef.current;
        const initB = nextVideoIdRef.current || videoIdRef.current;
        const initStartB = nextVideoIdRef.current
          ? nextStartSecondsRef.current
          : startSecondsRef.current;
        createDeckPlayer(YT, "A", containerARef.current, initA, initStartA);
        createDeckPlayer(YT, "B", containerBRef.current, initB, initStartB);
      })
      .catch(() => {
        if (!cancelled) {
          setApiStatus("error");
        }
      });

    return () => {
      cancelled = true;
      announcedReadyRef.current = false;
      readyRef.current = { A: false, B: false };
      cancelCrossfadeTimers();
      clearErrorTimer();

      if (volumeRafRef.current !== null) {
        window.cancelAnimationFrame(volumeRafRef.current);
        volumeRafRef.current = null;
      }

      for (const deck of ["A", "B"] as const) {
        const p = playersMap[deck];
        if (p) {
          try {
            p.destroy();
          } catch {
            // Ignorar
          }
          playersMap[deck] = null;
        }
      }

      containerA.innerHTML = "";
      containerB.innerHTML = "";
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Reaccionar a cambios de videoId o startSeconds: dispara Crossfade Equal-Power si está reproduciendo
  useEffect(() => {
    if (!videoId) return;

    const safeStart = Math.max(0, Math.floor(startSeconds || 0));
    const targetTrackKey = getYouTubeTrackKey(videoId, safeStart);
    const currentActive = activeDeckRef.current;
    const activePlayer = playersRef.current[currentActive];
    if (!activePlayer || !readyRef.current[currentActive]) return;

    // Ya estamos reproduciendo o transicionando hacia esta pista exacta (videoId + startSeconds)
    if (
      !pendingIncomingRef.current &&
      deckVideoRef.current[currentActive] === targetTrackKey
    ) {
      return;
    }
    if (pendingIncomingRef.current?.trackKey === targetTrackKey) {
      return;
    }

    if (errorSkipTimerRef.current !== null) {
      window.clearTimeout(errorSkipTimerRef.current);
      errorSkipTimerRef.current = null;
    }
    lastErroredVideoRef.current = null;
    naturalNextTriggeredForRef.current = null;

    // Si estamos en pausa, simplemente preparamos el video en el deck activo sin mezclar
    if (!isPlayingRef.current) {
      cancelCrossfadeTimers();
      pendingIncomingRef.current = null;
      isCrossfadingRef.current = false;
      setIsCrossfading(false);
      setCrossfadeProgress(0);
      startedTrackKeyRef.current = null;
      deckVideoRef.current[currentActive] = targetTrackKey;
      try {
        activePlayer.cueVideoById({ videoId, startSeconds: safeStart });
        applyDeckVolume(activePlayer, volumeRef.current);
      } catch {
        // Ignorar
      }
      return;
    }

    const incoming = otherDeck(currentActive);
    const incomingPlayer = playersRef.current[incoming];

    // Si el segundo deck aún no está listo, fallback limpio en el deck activo
    if (!incomingPlayer || !readyRef.current[incoming]) {
      startedTrackKeyRef.current = null;
      deckVideoRef.current[currentActive] = targetTrackKey;
      try {
        activePlayer.loadVideoById({ videoId, startSeconds: safeStart });
        applyDeckVolume(activePlayer, volumeRef.current);
      } catch {
        // Ignorar
      }
      return;
    }

    // Si había otro cruce a medio camino, limpiamos antes de iniciar el nuevo
    if (pendingIncomingRef.current) {
      const oldOutgoing = playersRef.current[pendingIncomingRef.current.outgoing];
      cancelCrossfadeTimers();
      if (oldOutgoing && pendingIncomingRef.current.outgoing !== currentActive) {
        applyDeckVolume(oldOutgoing, 0);
        try {
          oldOutgoing.pauseVideo();
        } catch {
          // Ignorar
        }
      }
    }

    transitionSeqRef.current += 1;
    const seq = transitionSeqRef.current;

    pendingIncomingRef.current = {
      seq,
      outgoing: currentActive,
      incoming,
      videoId,
      startSeconds: safeStart,
      trackKey: targetTrackKey,
      hint: transitionHintRef.current,
      timeoutId: null,
      startedFade: false,
    };

    // Preparar deck entrante silenciado y arrancar reproducción en paralelo
    // (El deck saliente sigue sonando mientras el entrante termina de hacer buffering)
    applyDeckVolume(incomingPlayer, 0);
    try {
      if (deckVideoRef.current[incoming] === targetTrackKey) {
        incomingPlayer.seekTo(safeStart, true);
        incomingPlayer.playVideo();
      } else {
        deckVideoRef.current[incoming] = targetTrackKey;
        incomingPlayer.loadVideoById({ videoId, startSeconds: safeStart });
      }
    } catch {
      // Si falla, el timeout o onError resolverán
    }

    // Timeout de seguridad para garantizar que el crossfade arranque incluso en redes lentas
    pendingIncomingRef.current.timeoutId = window.setTimeout(() => {
      if (pendingIncomingRef.current?.seq === seq) {
        beginEqualPowerCrossfade(seq);
      }
    }, INCOMING_BUFFER_TIMEOUT_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId, startSeconds]);

  // Precargar la próxima canción en el deck en espera cuando cambia queue[0]
  useEffect(() => {
    if (!nextVideoId || isCrossfadingRef.current || pendingIncomingRef.current) {
      return;
    }
    const standby = otherDeck(activeDeckRef.current);
    cueNextOnStandby(standby, nextVideoId, nextStartSeconds);
  }, [nextVideoId, nextStartSeconds, activeDeck, isCrossfading]);

  // Monitor de final de pista: inicia el Crossfade automático antes de que termine la canción
  useEffect(() => {
    if (!isPlaying) return;

    const pollId = window.setInterval(() => {
      if (isCrossfadingRef.current || pendingIncomingRef.current) return;

      const currentActive = activeDeckRef.current;
      const player = playersRef.current[currentActive];
      if (!player || !readyRef.current[currentActive]) return;
      if (deckVideoRef.current[currentActive] !== activeTrackKeyRef.current) {
        return;
      }

      try {
        const state = player.getPlayerState();
        if (state !== 1) return; // Solo cuando está reproduciendo (PLAYING)

        const duration = player.getDuration();
        const currentTime = player.getCurrentTime();
        if (!Number.isFinite(currentTime)) return;

        const trackStart = startSecondsRef.current;
        const explicitEnd = endSecondsRef.current;

        // Esperar a que YouTube complete el salto inicial hacia startSeconds antes de medir fin de pista
        if (trackStart > 2 && currentTime < trackStart - 2) {
          return;
        }

        const effectiveEnd =
          explicitEnd !== null && explicitEnd > trackStart
            ? Number.isFinite(duration) && duration > 0
              ? Math.min(duration, explicitEnd)
              : explicitEnd
            : duration;

        if (!Number.isFinite(effectiveEnd) || effectiveEnd <= trackStart + 5) {
          return;
        }

        const segmentDuration = effectiveEnd - trackStart;
        if (explicitEnd === null && segmentDuration < 18) return;

        const remaining = effectiveEnd - currentTime;
        const triggerThreshold = Math.min(
          crossfadeSecondsRef.current + 0.5,
          Math.max(1.5, segmentDuration * 0.25)
        );
        const activeKey = activeTrackKeyRef.current;

        const shouldTrigger =
          explicitEnd !== null
            ? remaining <= triggerThreshold
            : remaining > 0.2 && remaining <= triggerThreshold;

        if (
          shouldTrigger &&
          activeKey &&
          naturalNextTriggeredForRef.current !== activeKey
        ) {
          naturalNextTriggeredForRef.current = activeKey;
          onRequestNaturalNextRef.current();
        }
      } catch {
        // Ignorar errores momentáneos de lectura del iframe
      }
    }, 250);

    return () => {
      window.clearInterval(pollId);
    };
  }, [isPlaying]);

  // Reaccionar a cambios de Play / Pausa
  useEffect(() => {
    const currentActive = activeDeckRef.current;
    const activePlayer = playersRef.current[currentActive];
    if (!activePlayer || !readyRef.current[currentActive]) return;

    // Si el usuario pausa en pleno crossfade, finalizamos limpio pausando ambos decks
    if (!isPlaying && pendingIncomingRef.current) {
      const pending = pendingIncomingRef.current;
      cancelCrossfadeTimers();
      const outP = playersRef.current[pending.outgoing];
      const inP = playersRef.current[pending.incoming];
      if (outP) {
        applyDeckVolume(outP, 0);
        try {
          outP.pauseVideo();
        } catch {
          // Ignorar
        }
      }
      if (inP) {
        applyDeckVolume(inP, volumeRef.current);
        try {
          inP.pauseVideo();
        } catch {
          // Ignorar
        }
      }
      activeDeckRef.current = pending.incoming;
      pendingIncomingRef.current = null;
      isCrossfadingRef.current = false;
      setActiveDeck(pending.incoming);
      setIsCrossfading(false);
      setCrossfadeProgress(0);
      return;
    }

    try {
      const state = activePlayer.getPlayerState();
      if (isPlaying) {
        if (state !== 1 && state !== 3) {
          activePlayer.playVideo();
        }
      } else if (state === 1 || state === 3) {
        activePlayer.pauseVideo();
      }
    } catch {
      // Ignorar si está en transición
    }
  }, [isPlaying]);

  // Control suave de volumen maestro en el deck activo (durante crossfade el RAF ya lee volumeRef)
  useEffect(() => {
    const targetVol = clampVolume(volume);
    if (isCrossfadingRef.current) {
      appliedVolumeRef.current = targetVol;
      return;
    }

    const currentActive = activeDeckRef.current;
    const player = playersRef.current[currentActive];
    if (!player || !readyRef.current[currentActive]) {
      appliedVolumeRef.current = targetVol;
      return;
    }

    if (volumeRafRef.current !== null) {
      window.cancelAnimationFrame(volumeRafRef.current);
      volumeRafRef.current = null;
    }

    const startVol = appliedVolumeRef.current;
    const delta = targetVol - startVol;

    if (Math.abs(delta) <= 8) {
      applyDeckVolume(player, targetVol);
      appliedVolumeRef.current = targetVol;
      return;
    }

    const durationMs = 180;
    const startTime = performance.now();

    const step = (now: number) => {
      if (isCrossfadingRef.current) {
        volumeRafRef.current = null;
        return;
      }
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - progress, 3);
      const nextVol = startVol + delta * eased;

      applyDeckVolume(player, nextVol);
      appliedVolumeRef.current = nextVol;

      if (progress < 1) {
        volumeRafRef.current = window.requestAnimationFrame(step);
      } else {
        volumeRafRef.current = null;
      }
    };

    volumeRafRef.current = window.requestAnimationFrame(step);

    return () => {
      if (volumeRafRef.current !== null) {
        window.cancelAnimationFrame(volumeRafRef.current);
        volumeRafRef.current = null;
      }
    };
  }, [volume]);

  // Opacidad visual sincronizada con el crossfade de audio
  const incomingDeck = otherDeck(activeDeck);
  const deckAOpacity = isCrossfading
    ? activeDeck === "A"
      ? 1 - crossfadeProgress
      : crossfadeProgress
    : activeDeck === "A"
    ? 1
    : 0;
  const deckBOpacity = isCrossfading
    ? activeDeck === "B"
      ? 1 - crossfadeProgress
      : crossfadeProgress
    : activeDeck === "B"
    ? 1
    : 0;

  return (
    <div
      className={`relative aspect-video w-full overflow-hidden rounded-2xl bg-slate-950 border border-slate-800 shadow-2xl ${className}`}
    >
      {/* DECK A */}
      <div
        ref={containerARef}
        style={{ opacity: deckAOpacity }}
        className={`absolute inset-0 h-full w-full [&>iframe]:h-full [&>iframe]:w-full ${
          activeDeck === "A" && !isCrossfading
            ? "z-10 pointer-events-auto"
            : isCrossfading && incomingDeck === "A"
            ? "z-10 pointer-events-none"
            : "z-0 pointer-events-none"
        }`}
      />

      {/* DECK B */}
      <div
        ref={containerBRef}
        style={{ opacity: deckBOpacity }}
        className={`absolute inset-0 h-full w-full [&>iframe]:h-full [&>iframe]:w-full ${
          activeDeck === "B" && !isCrossfading
            ? "z-10 pointer-events-auto"
            : isCrossfading && incomingDeck === "B"
            ? "z-10 pointer-events-none"
            : "z-0 pointer-events-none"
        }`}
      />

      {/* HUD discreto de Doble Deck / Mezcla en vivo */}
      {apiStatus === "ready" && (
        <div className="pointer-events-none absolute left-3 top-3 z-20 flex items-center gap-2">
          <span className="rounded-full border border-slate-700/80 bg-slate-950/80 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-emerald-300 backdrop-blur-md">
            {isCrossfading
              ? `MIX ${activeDeck} ⇄ ${incomingDeck} • ${Math.round(
                  crossfadeProgress * 100
                )}%`
              : `DECK ${activeDeck}`}
          </span>
          {!isCrossfading && preloadedNextId && (
            <span className="hidden sm:inline-flex rounded-full border border-slate-800 bg-slate-950/75 px-2.5 py-1 text-[10px] font-semibold text-slate-300 backdrop-blur-md">
              Deck {otherDeck(activeDeck)} precargado
            </span>
          )}
        </div>
      )}

      {apiStatus === "loading" && (
        <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-slate-950/90 text-slate-300">
          <div className="h-9 w-9 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
          <p className="text-sm font-medium tracking-wide">
            Cargando Doble Deck de YouTube...
          </p>
        </div>
      )}

      {apiStatus === "error" && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-2 bg-slate-950/95 p-6 text-center">
          <p className="text-base font-semibold text-rose-400">
            No se pudo conectar con YouTube IFrame API
          </p>
          <p className="max-w-md text-xs text-slate-400">
            Verifica tu conexión a internet o desactiva bloqueadores de scripts
            para youtube.com y recarga la página.
          </p>
        </div>
      )}
    </div>
  );
}
