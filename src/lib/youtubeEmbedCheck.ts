"use client";

import {
  loadYouTubeIframeAPI,
  type YTNamespace,
  type YTPlayerInstance,
} from "@/lib/youtube";

export type EmbedCheckStatus = "ok" | "blocked" | "unknown";

export interface EmbedCheckResult {
  youtubeId: string;
  status: EmbedCheckStatus;
  errorCode?: number;
  reason?: string;
}

const YT_EMBED_ERROR_REASONS: Record<number, string> = {
  2: "ID de video inválido",
  5: "Error del reproductor HTML5",
  100: "Video no encontrado o privado",
  101: "Inserción bloqueada por el propietario",
  150: "Inserción bloqueada por derechos de autor",
};

const PROBE_TIMEOUT_MS = 6500;
const MAX_CONCURRENT_PROBES = 2;

// Caché en memoria durante la sesión para no volver a probar los mismos videoId
const embedResultCache = new Map<string, EmbedCheckResult>();

export function getCachedEmbedCheck(
  youtubeId: string
): EmbedCheckResult | null {
  return embedResultCache.get(youtubeId) ?? null;
}

export function clearEmbedCheckCache(): void {
  embedResultCache.clear();
}

function getEmbedErrorReason(code: number): string {
  return (
    YT_EMBED_ERROR_REASONS[code] ??
    `No se puede reproducir incrustado (código ${code})`
  );
}

/**
 * Prueba en silencio un videoId individual usando un reproductor oficial de YouTube
 * fuera de pantalla (200x200px, muteado) para detectar bloqueos reales de inserción (101/150/100).
 */
function probeSingleVideoId(
  YT: YTNamespace,
  youtubeId: string
): Promise<EmbedCheckResult> {
  return new Promise<EmbedCheckResult>((resolve) => {
    const wrapper = document.createElement("div");
    wrapper.style.position = "fixed";
    wrapper.style.left = "-9999px";
    wrapper.style.top = "-9999px";
    wrapper.style.width = "200px";
    wrapper.style.height = "200px";
    wrapper.style.opacity = "0";
    wrapper.style.pointerEvents = "none";
    wrapper.setAttribute("aria-hidden", "true");

    const mountNode = document.createElement("div");
    mountNode.style.width = "100%";
    mountNode.style.height = "100%";
    wrapper.appendChild(mountNode);
    document.body.appendChild(wrapper);

    let player: YTPlayerInstance | null = null;
    let settled = false;
    let timerId: number | null = null;

    const finish = (result: EmbedCheckResult) => {
      if (settled) return;
      settled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
        timerId = null;
      }
      if (player) {
        try {
          player.pauseVideo();
          player.destroy();
        } catch {
          // Ignorar errores al destruir el iframe temporal
        }
        player = null;
      }
      if (wrapper.parentNode) {
        wrapper.parentNode.removeChild(wrapper);
      }
      if (result.status !== "unknown") {
        embedResultCache.set(youtubeId, result);
      }
      resolve(result);
    };

    timerId = window.setTimeout(() => {
      finish({
        youtubeId,
        status: "unknown",
        reason: "Tiempo de espera agotado al verificar en YouTube",
      });
    }, PROBE_TIMEOUT_MS);

    try {
      player = new YT.Player(mountNode, {
        videoId: youtubeId,
        width: 200,
        height: 200,
        playerVars: {
          autoplay: 1,
          mute: 1,
          controls: 0,
          rel: 0,
          playsinline: 1,
          enablejsapi: 1,
          iv_load_policy: 3,
          origin: window.location.origin,
        },
        events: {
          onReady: (event) => {
            if (settled) return;
            try {
              event.target.mute();
              event.target.setVolume(0);
              event.target.playVideo();
            } catch {
              // Ignorar si ya transicionó
            }
          },
          onStateChange: (event) => {
            if (settled) return;
            if (event.data === YT.PlayerState.PLAYING) {
              try {
                event.target.pauseVideo();
              } catch {
                // Ignorar
              }
              finish({
                youtubeId,
                status: "ok",
              });
            }
          },
          onError: (event) => {
            if (settled) return;
            const code = event.data;
            finish({
              youtubeId,
              status: "blocked",
              errorCode: code,
              reason: getEmbedErrorReason(code),
            });
          },
        },
      });
    } catch {
      finish({
        youtubeId,
        status: "unknown",
        reason: "No se pudo inicializar el verificador de YouTube",
      });
    }
  });
}

/**
 * Verifica un conjunto de videoIds únicos en silencio usando YouTube IFrame API.
 * Reutiliza la caché de sesión para IDs ya verificados.
 */
export async function checkYouTubeEmbedBatch(
  youtubeIds: string[],
  options?: {
    forceRecheck?: boolean;
    onProgress?: (
      completed: number,
      total: number,
      latest: EmbedCheckResult
    ) => void;
  }
): Promise<Map<string, EmbedCheckResult>> {
  const uniqueIds = Array.from(new Set(youtubeIds.filter(Boolean)));
  const results = new Map<string, EmbedCheckResult>();
  if (uniqueIds.length === 0) return results;

  const toProbe: string[] = [];
  let completed = 0;

  for (const id of uniqueIds) {
    const cached = options?.forceRecheck ? null : embedResultCache.get(id);
    if (cached) {
      results.set(id, cached);
      completed += 1;
      options?.onProgress?.(completed, uniqueIds.length, cached);
    } else {
      toProbe.push(id);
    }
  }

  if (toProbe.length === 0) {
    return results;
  }

  const YT = await loadYouTubeIframeAPI();
  let cursor = 0;

  async function worker() {
    while (cursor < toProbe.length) {
      const idx = cursor;
      cursor += 1;
      const ytId = toProbe[idx];
      const res = await probeSingleVideoId(YT, ytId);
      results.set(ytId, res);
      completed += 1;
      options?.onProgress?.(completed, uniqueIds.length, res);
    }
  }

  const workerCount = Math.min(MAX_CONCURRENT_PROBES, toProbe.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));

  return results;
}
