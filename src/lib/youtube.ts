const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

const ALLOWED_YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
  "youtu.be",
  "www.youtu.be",
]);

function normalizeUrlInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

/**
 * Extrae el ID de 11 caracteres de cualquier URL de YouTube soportada:
 * - https://music.youtube.com/watch?v=ID&si=...
 * - https://www.youtube.com/watch?v=ID&list=...&index=...
 * - https://youtu.be/ID?si=...
 * - https://www.youtube.com/embed/ID
 * - https://www.youtube.com/shorts/ID
 * - https://www.youtube.com/live/ID
 * También acepta directamente un ID válido de 11 caracteres.
 */
export function extractYouTubeId(input: string): string | null {
  if (typeof input !== "string") return null;

  const trimmed = input.trim();
  if (!trimmed) return null;

  // Permite pasar directamente un ID válido de 11 caracteres
  if (YOUTUBE_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(normalizeUrlInput(trimmed));
  } catch {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_YOUTUBE_HOSTS.has(host)) {
    return null;
  }

  // Formato corto: youtu.be/<id>?si=...
  if (host === "youtu.be" || host === "www.youtu.be") {
    const candidate = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
    return YOUTUBE_ID_REGEX.test(candidate) ? candidate : null;
  }

  // Formato estándar y YouTube Music: /watch?v=<id>&list=...&si=...
  const vParam = parsed.searchParams.get("v");
  if (vParam && YOUTUBE_ID_REGEX.test(vParam)) {
    return vParam;
  }

  // Formatos alternativos por ruta: /embed/<id>, /shorts/<id>, /live/<id>, /v/<id>
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (
    segments.length >= 2 &&
    (segments[0] === "embed" ||
      segments[0] === "shorts" ||
      segments[0] === "live" ||
      segments[0] === "v")
  ) {
    const candidate = segments[1];
    return YOUTUBE_ID_REGEX.test(candidate) ? candidate : null;
  }

  return null;
}

export function extractYouTubeStartSeconds(input: string): number {
  if (typeof input !== "string") return 0;
  const trimmed = input.trim();
  if (!trimmed) return 0;

  let parsed: URL;
  try {
    parsed = new URL(normalizeUrlInput(trimmed));
  } catch {
    return 0;
  }

  const rawParam =
    parsed.searchParams.get("t") ??
    parsed.searchParams.get("start") ??
    parsed.hash.replace(/^#/, "").match(/(?:^|&)t=([^&]+)/i)?.[1] ??
    null;

  if (!rawParam) return 0;

  const clean = rawParam.trim().toLowerCase();
  if (/^\d+s?$/.test(clean)) {
    const secs = parseInt(clean, 10);
    return Number.isFinite(secs) && secs > 0 ? secs : 0;
  }

  const hmsMatch = clean.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (hmsMatch && (hmsMatch[1] || hmsMatch[2] || hmsMatch[3])) {
    const h = hmsMatch[1] ? parseInt(hmsMatch[1], 10) : 0;
    const m = hmsMatch[2] ? parseInt(hmsMatch[2], 10) : 0;
    const s = hmsMatch[3] ? parseInt(hmsMatch[3], 10) : 0;
    const total = h * 3600 + m * 60 + s;
    return Number.isFinite(total) && total > 0 ? total : 0;
  }

  return 0;
}

export function getYouTubeTrackKey(
  youtubeId: string,
  startSeconds = 0
): string {
  const safeStart =
    Number.isFinite(startSeconds) && startSeconds > 0
      ? Math.floor(startSeconds)
      : 0;
  return `${youtubeId}@${safeStart}`;
}

export function formatStartSeconds(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Actualiza (o agrega/quita) el parámetro `t=<seg>s` en una URL de YouTube
 * para mantener la URL sincronizada con `startSeconds`.
 */
export function withYouTubeStartSeconds(
  rawUrl: string,
  startSeconds: number
): string {
  const safeStart =
    Number.isFinite(startSeconds) && startSeconds > 0
      ? Math.floor(startSeconds)
      : 0;
  try {
    const parsed = new URL(normalizeUrlInput(rawUrl));
    parsed.searchParams.delete("start");
    if (safeStart > 0) {
      parsed.searchParams.set("t", `${safeStart}s`);
    } else {
      parsed.searchParams.delete("t");
    }
    return parsed.toString();
  } catch {
    return rawUrl.trim();
  }
}

/**
 * Convierte un texto de tiempo ("1:31", "01:02:05", "91", "91s", "1m31s") a segundos.
 */
export function parseTimeToSeconds(raw: string): number | null {
  const clean = raw.trim().toLowerCase();
  if (!clean) return null;

  if (/^\d+s?$/.test(clean)) {
    const secs = parseInt(clean, 10);
    return Number.isFinite(secs) && secs >= 0 ? secs : null;
  }

  if (/^\d+:\d{1,2}(?::\d{1,2})?$/.test(clean)) {
    const parts = clean.split(":").map((p) => parseInt(p, 10));
    if (parts.some((n) => !Number.isFinite(n))) return null;
    if (parts.length === 2) {
      return parts[0] * 60 + parts[1];
    }
    if (parts.length === 3) {
      return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }
  }

  const hmsMatch = clean.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/);
  if (hmsMatch && (hmsMatch[1] || hmsMatch[2] || hmsMatch[3])) {
    const h = hmsMatch[1] ? parseInt(hmsMatch[1], 10) : 0;
    const m = hmsMatch[2] ? parseInt(hmsMatch[2], 10) : 0;
    const s = hmsMatch[3] ? parseInt(hmsMatch[3], 10) : 0;
    const total = h * 3600 + m * 60 + s;
    return Number.isFinite(total) && total >= 0 ? total : null;
  }

  return null;
}

/**
 * Determina el segundo de fin efectivo de una pista:
 * - Si la pista tiene un endSeconds válido (> startSeconds), lo usa.
 * - Si comparte el mismo youtubeId con otras pistas del catálogo que inician después,
 *   usa automáticamente el startSeconds de la siguiente pista más cercana.
 * - Si no hay ninguna pista posterior del mismo video, devuelve null (reproduce hasta el final natural).
 */
export function resolveSongEndSeconds(
  song: { youtubeId: string; startSeconds: number; endSeconds?: number },
  catalog: readonly { youtubeId: string; startSeconds: number }[]
): number | null {
  const explicitEnd =
    typeof song.endSeconds === "number" &&
    Number.isFinite(song.endSeconds) &&
    song.endSeconds > song.startSeconds
      ? Math.floor(song.endSeconds)
      : null;

  if (explicitEnd !== null) {
    return explicitEnd;
  }

  let nextTimestamp: number | null = null;

  for (const other of catalog) {
    if (other.youtubeId !== song.youtubeId) continue;
    if (other.startSeconds > song.startSeconds) {
      if (nextTimestamp === null || other.startSeconds < nextTimestamp) {
        nextTimestamp = other.startSeconds;
      }
    }
  }

  return nextTimestamp;
}

export interface DetectedYouTubeUrl {
  url: string;
  youtubeId: string;
  startSeconds: number;
  trackKey: string;
}

const URL_TOKEN_REGEX =
  /(?:https?:\/\/)?(?:www\.|m\.|music\.)?(?:youtube\.com|youtube-nocookie\.com|youtu\.be)\/[^\s,;|\t"'<>()[\]]+/gi;

/**
 * Extrae todas las URLs válidas de YouTube encontradas en un bloque de texto
 * (por ejemplo, celdas copiadas desde Excel, Google Sheets o notas).
 * Preserva el tiempo de inicio (&t= / &start=) para diferenciar pistas dentro de un mismo mix.
 */
export function extractAllYouTubeUrls(rawText: string): DetectedYouTubeUrl[] {
  if (typeof rawText !== "string" || !rawText.trim()) return [];

  const matches = rawText.match(URL_TOKEN_REGEX) ?? [];
  const results: DetectedYouTubeUrl[] = [];

  for (const rawMatch of matches) {
    const cleaned = rawMatch.replace(/[.,;:!?)\]]+$/, "").trim();
    const youtubeId = extractYouTubeId(cleaned);
    if (!youtubeId) continue;

    const normalizedUrl = /^https?:\/\//i.test(cleaned)
      ? cleaned
      : `https://${cleaned}`;
    const startSeconds = extractYouTubeStartSeconds(normalizedUrl);

    results.push({
      url: normalizedUrl,
      youtubeId,
      startSeconds,
      trackKey: getYouTubeTrackKey(youtubeId, startSeconds),
    });
  }

  return results;
}

export interface YTPlayerOptions {
  videoId: string;
  width?: string | number;
  height?: string | number;
  playerVars?: {
    autoplay?: 0 | 1;
    controls?: 0 | 1;
    rel?: 0 | 1;
    modestbranding?: 0 | 1;
    playsinline?: 0 | 1;
    enablejsapi?: 0 | 1;
    origin?: string;
    iv_load_policy?: 1 | 3;
    start?: number;
    mute?: 0 | 1;
  };
  events?: {
    onReady?: (event: { target: YTPlayerInstance }) => void;
    onStateChange?: (event: { target: YTPlayerInstance; data: number }) => void;
    onError?: (event: { target: YTPlayerInstance; data: number }) => void;
  };
}

export interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  loadVideoById: (
    videoIdOrOptions:
      | string
      | { videoId: string; startSeconds?: number; endSeconds?: number }
  ) => void;
  cueVideoById: (
    videoIdOrOptions:
      | string
      | { videoId: string; startSeconds?: number; endSeconds?: number }
  ) => void;
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  setVolume: (volume: number) => void;
  getVolume: () => number;
  getCurrentTime: () => number;
  getDuration: () => number;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  getPlayerState: () => number;
  destroy: () => void;
}

export interface YTNamespace {
  Player: new (
    element: HTMLElement | string,
    options: YTPlayerOptions
  ) => YTPlayerInstance;
  PlayerState: {
    UNSTARTED: -1;
    ENDED: 0;
    PLAYING: 1;
    PAUSED: 2;
    BUFFERING: 3;
    CUED: 5;
  };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiLoaderPromise: Promise<YTNamespace> | null = null;

/**
 * Loader singleton de YouTube IFrame Player API (seguro en React Strict Mode).
 */
export function loadYouTubeIframeAPI(): Promise<YTNamespace> {
  if (typeof window === "undefined") {
    return Promise.reject(new Error("YouTube IFrame API requiere navegador"));
  }

  if (window.YT && typeof window.YT.Player === "function") {
    return Promise.resolve(window.YT);
  }

  if (ytApiLoaderPromise) {
    return ytApiLoaderPromise;
  }

  ytApiLoaderPromise = new Promise<YTNamespace>((resolve, reject) => {
    const previousCallback = window.onYouTubeIframeAPIReady;

    window.onYouTubeIframeAPIReady = () => {
      if (previousCallback) {
        try {
          previousCallback();
        } catch {
          // Ignorar errores de callbacks previos
        }
      }
      if (window.YT && typeof window.YT.Player === "function") {
        resolve(window.YT);
      } else {
        ytApiLoaderPromise = null;
        reject(new Error("YouTube IFrame API no expuso YT.Player"));
      }
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://www.youtube.com/iframe_api"]'
    );

    if (!existingScript) {
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.onerror = () => {
        ytApiLoaderPromise = null;
        reject(new Error("No se pudo cargar https://www.youtube.com/iframe_api"));
      };
      document.head.appendChild(script);
    }
  });

  return ytApiLoaderPromise;
}

