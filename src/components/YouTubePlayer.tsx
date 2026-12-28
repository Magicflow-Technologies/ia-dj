"use client";

import { useEffect, useRef, useState } from "react";
import {
  loadYouTubeIframeAPI,
  type YTPlayerInstance,
} from "@/lib/youtube";

export interface YouTubePlayerProps {
  videoId: string;
  volume: number; // 0 a 100
  isPlaying: boolean;
  onEnded: () => void;
  onError: (videoId: string, errorCode: number, reason: string) => void;
  onPlayingChange?: (playing: boolean) => void;
  onTrackStarted?: (videoId: string) => void;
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

function getErrorReason(code: number): string {
  return YT_ERROR_REASONS[code] ?? `Error de reproducción (código ${code})`;
}

function clampVolume(vol: number): number {
  if (!Number.isFinite(vol)) return 0;
  return Math.max(0, Math.min(100, vol));
}

export function YouTubePlayer({
  videoId,
  volume,
  isPlaying,
  onEnded,
  onError,
  onPlayingChange,
  onTrackStarted,
  onReady,
  className = "",
}: YouTubePlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const isReadyRef = useRef<boolean>(false);
  const loadedVideoIdRef = useRef<string | null>(null);
  const startedVideoIdRef = useRef<string | null>(null);
  const lastErroredVideoRef = useRef<string | null>(null);
  const errorSkipTimerRef = useRef<number | null>(null);
  const isTransitioningRef = useRef<boolean>(false);
  const transitionTimerRef = useRef<number | null>(null);

  // Refs para suavizado de volumen sin re-montar el reproductor
  const appliedVolumeRef = useRef<number>(clampVolume(volume));
  const volumeRafRef = useRef<number | null>(null);

  // Mantener siempre las props y callbacks más recientes
  const videoIdRef = useRef<string>(videoId);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const volumeRef = useRef<number>(clampVolume(volume));
  const onEndedRef = useRef(onEnded);
  const onErrorRef = useRef(onError);
  const onPlayingChangeRef = useRef(onPlayingChange);
  const onTrackStartedRef = useRef(onTrackStarted);
  const onReadyRef = useRef(onReady);

  videoIdRef.current = videoId;
  isPlayingRef.current = isPlaying;
  volumeRef.current = clampVolume(volume);
  onEndedRef.current = onEnded;
  onErrorRef.current = onError;
  onPlayingChangeRef.current = onPlayingChange;
  onTrackStartedRef.current = onTrackStarted;
  onReadyRef.current = onReady;

  const [apiStatus, setApiStatus] = useState<"loading" | "ready" | "error">(
    "loading"
  );

  // Aplicar volumen inmediatamente al reproductor manejando mute/unMute
  const applyInstantVolume = (player: YTPlayerInstance, targetVol: number) => {
    const safeVol = Math.round(clampVolume(targetVol));
    try {
      if (safeVol === 0) {
        player.setVolume(0);
        if (!player.isMuted()) {
          player.mute();
        }
      } else {
        if (player.isMuted()) {
          player.unMute();
        }
        player.setVolume(safeVol);
      }
      appliedVolumeRef.current = safeVol;
    } catch {
      // El reproductor puede estar en transición de estado
    }
  };

  // Inicialización blindada contra React Strict Mode (un solo ciclo por montaje)
  useEffect(() => {
    let cancelled = false;
    const containerEl = containerRef.current;

    if (!containerEl) return;

    const clearPendingErrorTimer = () => {
      if (errorSkipTimerRef.current !== null) {
        window.clearTimeout(errorSkipTimerRef.current);
        errorSkipTimerRef.current = null;
      }
    };

    const cancelVolumeRamp = () => {
      if (volumeRafRef.current !== null) {
        window.cancelAnimationFrame(volumeRafRef.current);
        volumeRafRef.current = null;
      }
    };

    loadYouTubeIframeAPI()
      .then((YT) => {
        if (cancelled || !containerRef.current) return;

        // Creamos un nodo dedicado imperativamente para que YouTube lo reemplace
        // por el <iframe> sin desincronizar el Virtual DOM de React
        containerRef.current.innerHTML = "";
        const mountNode = document.createElement("div");
        mountNode.style.width = "100%";
        mountNode.style.height = "100%";
        containerRef.current.appendChild(mountNode);

        const initialVideoId = videoIdRef.current;
        loadedVideoIdRef.current = initialVideoId;
        startedVideoIdRef.current = null;
        lastErroredVideoRef.current = null;

        const player = new YT.Player(mountNode, {
          videoId: initialVideoId,
          width: "100%",
          height: "100%",
          playerVars: {
            autoplay: isPlayingRef.current ? 1 : 0,
            controls: 1,
            rel: 0,
            modestbranding: 1,
            playsinline: 1,
            enablejsapi: 1,
            iv_load_policy: 3,
            origin: window.location.origin,
          },
          events: {
            onReady: (event) => {
              if (cancelled) return;
              isReadyRef.current = true;
              setApiStatus("ready");

              applyInstantVolume(event.target, volumeRef.current);

              // Si el videoId cambió mientras cargaba la API, sincronizamos
              if (
                videoIdRef.current &&
                videoIdRef.current !== loadedVideoIdRef.current
              ) {
                loadedVideoIdRef.current = videoIdRef.current;
                if (isPlayingRef.current) {
                  event.target.loadVideoById(videoIdRef.current);
                } else {
                  event.target.cueVideoById(videoIdRef.current);
                }
              } else if (isPlayingRef.current) {
                event.target.playVideo();
              }

              onReadyRef.current?.();
            },
            onStateChange: (event) => {
              if (cancelled) return;
              const state = event.data;

              if (state === YT.PlayerState.ENDED) {
                isTransitioningRef.current = false;
                startedVideoIdRef.current = null;
                onEndedRef.current();
              } else if (state === YT.PlayerState.PLAYING) {
                isTransitioningRef.current = false;
                // Asegurar que el volumen activo se mantenga al empezar un nuevo video
                applyInstantVolume(event.target, volumeRef.current);

                // Notificar exactamente una vez cuando realmente arranca la reproducción de esta canción
                const currentId = videoIdRef.current;
                if (currentId && startedVideoIdRef.current !== currentId) {
                  startedVideoIdRef.current = currentId;
                  onTrackStartedRef.current?.(currentId);
                }

                if (!isPlayingRef.current) {
                  onPlayingChangeRef.current?.(true);
                }
              } else if (state === YT.PlayerState.PAUSED) {
                if (!isTransitioningRef.current && isPlayingRef.current) {
                  onPlayingChangeRef.current?.(false);
                }
              }
            },
            onError: (event) => {
              if (cancelled) return;
              const failedId = videoIdRef.current;
              const code = event.data;

              // Evitar múltiples disparos de error para el mismo video
              if (lastErroredVideoRef.current === failedId) {
                return;
              }
              lastErroredVideoRef.current = failedId;
              clearPendingErrorTimer();

              const reason = getErrorReason(code);
              // Auto-skip rápido en < 1 segundo (350ms)
              errorSkipTimerRef.current = window.setTimeout(() => {
                if (cancelled) return;
                errorSkipTimerRef.current = null;
                onErrorRef.current(failedId, code, reason);
              }, 350);
            },
          },
        });

        playerRef.current = player;
      })
      .catch(() => {
        if (!cancelled) {
          setApiStatus("error");
        }
      });

    return () => {
      cancelled = true;
      isReadyRef.current = false;
      isTransitioningRef.current = false;
      clearPendingErrorTimer();
      cancelVolumeRamp();
      if (transitionTimerRef.current !== null) {
        window.clearTimeout(transitionTimerRef.current);
        transitionTimerRef.current = null;
      }

      if (playerRef.current) {
        try {
          playerRef.current.destroy();
        } catch {
          // Ignorar errores si el iframe ya fue removido
        }
        playerRef.current = null;
      }

      if (containerEl) {
        containerEl.innerHTML = "";
      }
    };
  }, []);

  // Reaccionar a cambios de videoId
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !isReadyRef.current || !videoId) return;
    if (loadedVideoIdRef.current === videoId) return;

    if (errorSkipTimerRef.current !== null) {
      window.clearTimeout(errorSkipTimerRef.current);
      errorSkipTimerRef.current = null;
    }

    loadedVideoIdRef.current = videoId;
    startedVideoIdRef.current = null;
    lastErroredVideoRef.current = null;
    isTransitioningRef.current = true;
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
    }
    transitionTimerRef.current = window.setTimeout(() => {
      isTransitioningRef.current = false;
      transitionTimerRef.current = null;
    }, 1000);

    try {
      if (isPlayingRef.current) {
        player.loadVideoById(videoId);
      } else {
        player.cueVideoById(videoId);
      }
      applyInstantVolume(player, volumeRef.current);
    } catch {
      // Si el player aún no responde, el siguiente ciclo lo sincronizará
    }
  }, [videoId]);

  // Reaccionar a cambios de Play / Pausa
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !isReadyRef.current) return;

    try {
      const state = player.getPlayerState();
      if (isPlaying) {
        if (state !== 1 && state !== 3) {
          player.playVideo();
        }
      } else if (state === 1 || state === 3) {
        player.pauseVideo();
      }
    } catch {
      // Ignorar si el reproductor está en transición
    }
  }, [isPlaying]);

  // Control suave de volumen (interpola saltos grandes y aplica pasos continuos al instante)
  useEffect(() => {
    const player = playerRef.current;
    const targetVol = clampVolume(volume);

    if (!player || !isReadyRef.current) {
      appliedVolumeRef.current = targetVol;
      return;
    }

    if (volumeRafRef.current !== null) {
      window.cancelAnimationFrame(volumeRafRef.current);
      volumeRafRef.current = null;
    }

    const startVol = appliedVolumeRef.current;
    const delta = targetVol - startVol;

    // Si es un ajuste fino o una rampa ya animada desde el padre, aplicamos de inmediato
    if (Math.abs(delta) <= 8) {
      applyInstantVolume(player, targetVol);
      return;
    }

    // Si es un salto brusco (ej. clic en mute o clic directo en el slider), suavizamos en 180ms
    const durationMs = 180;
    const startTime = performance.now();

    const step = (now: number) => {
      const elapsed = now - startTime;
      const progress = Math.min(1, elapsed / durationMs);
      // Ease out cubic
      const eased = 1 - Math.pow(1 - progress, 3);
      const nextVol = startVol + delta * eased;

      applyInstantVolume(player, nextVol);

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

  return (
    <div
      className={`relative aspect-video w-full overflow-hidden rounded-2xl bg-slate-950 border border-slate-800 shadow-2xl ${className}`}
    >
      <div
        ref={containerRef}
        className="h-full w-full [&>iframe]:h-full [&>iframe]:w-full"
      />

      {apiStatus === "loading" && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 bg-slate-950/90 text-slate-300">
          <div className="h-9 w-9 animate-spin rounded-full border-2 border-emerald-500 border-t-transparent" />
          <p className="text-sm font-medium tracking-wide">
            Cargando reproductor de YouTube...
          </p>
        </div>
      )}

      {apiStatus === "error" && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-slate-950/95 p-6 text-center">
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
