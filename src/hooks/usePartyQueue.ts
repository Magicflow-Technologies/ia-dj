"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import rawSongs from "@/data/songs.json";
import {
  extractYouTubeId,
  extractYouTubeStartSeconds,
  getYouTubeTrackKey,
  withYouTubeStartSeconds,
} from "@/lib/youtube";
import {
  ALL_GENRES,
  GENRE_LABELS,
  type Genre,
  type GenrePerformanceStat,
  type PartyMoment,
  type ResolvedSong,
  type Song,
  type SystemLogEntry,
  type SystemLogLevel,
  type VibeAnalysis,
} from "@/types/dj";

const RAW_SONGS: Song[] = rawSongs as Song[];
const CATALOG_STORAGE_KEY = "ai-dj-fiesta:catalog:v2";
const LEGACY_CUSTOM_SONGS_KEY = "ai-dj-fiesta:custom-songs:v1";
const GENRE_TANDA_STORAGE_KEY = "ai-dj-fiesta:genre-tanda-size:v1";

export type GenreTandaSize = 1 | 2 | 3;
const DEFAULT_GENRE_TANDA_SIZE: GenreTandaSize = 2;

const { catalog: BASE_SONGS_CATALOG, invalidSongs: INVALID_URL_SONGS } =
  RAW_SONGS.reduce<{ catalog: ResolvedSong[]; invalidSongs: Song[] }>(
    (acc, song) => {
      const youtubeId = extractYouTubeId(song.url);
      if (youtubeId) {
        const startSeconds =
          typeof song.startSeconds === "number" && song.startSeconds > 0
            ? Math.floor(song.startSeconds)
            : extractYouTubeStartSeconds(song.url);
        acc.catalog.push({ ...song, youtubeId, startSeconds, isCustom: false });
      } else {
        acc.invalidSongs.push(song);
      }
      return acc;
    },
    { catalog: [], invalidSongs: [] }
  );

const MIN_QUEUE_SIZE = 3;
const MAX_LOGS = 40;

export interface AddSongByUrlInput {
  url: string;
  title: string;
  artist: string;
  genre: Genre;
  energy: number;
  moment: PartyMoment;
  startSeconds?: number;
  endSeconds?: number;
  playNext?: boolean;
}

export interface AddSongByUrlResult {
  ok: boolean;
  error?: string;
  song?: ResolvedSong;
}

export interface BulkAddSongsResult {
  added: ResolvedSong[];
  duplicates: {
    title: string;
    artist: string;
    youtubeId: string;
    existingTitle: string;
  }[];
  invalidCount: number;
}

interface QueueState {
  catalog: ResolvedSong[];
  currentSong: ResolvedSong | null;
  queue: ResolvedSong[];
  playedIds: string[];
  failedIds: string[];
  targetEnergy: number;
  genreTandaSize: GenreTandaSize;
  allowedGenres: Genre[];
  aiPreferredGenres: Genre[];
  genreMemory: Partial<Record<Genre, GenrePerformanceStat>>;
  logs: SystemLogEntry[];
  logSeq: number;
}

interface PendingLog {
  message: string;
  level: SystemLogLevel;
}

function formatLogTime(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function appendLogEntries(
  prevLogs: SystemLogEntry[],
  prevSeq: number,
  newItems: PendingLog[]
): { logs: SystemLogEntry[]; logSeq: number } {
  if (newItems.length === 0) {
    return { logs: prevLogs, logSeq: prevSeq };
  }

  const timestamp = formatLogTime();
  let seq = prevSeq;
  const created: SystemLogEntry[] = newItems.map((item) => {
    seq += 1;
    return {
      id: `log-${seq}`,
      timestamp,
      message: item.message,
      level: item.level,
    };
  });

  return {
    logs: [...created.reverse(), ...prevLogs].slice(0, MAX_LOGS),
    logSeq: seq,
  };
}

function parseStoredSongsList(raw: string | null): ResolvedSong[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;

    const valid: ResolvedSong[] = [];
    const seenIds = new Set<string>();
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Partial<ResolvedSong>;
      if (
        typeof obj.id !== "string" ||
        typeof obj.url !== "string" ||
        typeof obj.title !== "string" ||
        typeof obj.artist !== "string" ||
        typeof obj.genre !== "string" ||
        !(ALL_GENRES as readonly string[]).includes(obj.genre)
      ) {
        continue;
      }
      if (seenIds.has(obj.id)) continue;
      const youtubeId = extractYouTubeId(obj.url);
      if (!youtubeId) continue;
      const startSeconds =
        typeof obj.startSeconds === "number" && obj.startSeconds > 0
          ? Math.floor(obj.startSeconds)
          : extractYouTubeStartSeconds(obj.url);
      const endSeconds =
        typeof obj.endSeconds === "number" &&
        Number.isFinite(obj.endSeconds) &&
        obj.endSeconds > startSeconds
          ? Math.floor(obj.endSeconds)
          : undefined;
      seenIds.add(obj.id);
      valid.push({
        id: obj.id,
        url: obj.url,
        youtubeId,
        startSeconds,
        ...(endSeconds !== undefined ? { endSeconds } : {}),
        title: obj.title,
        artist: obj.artist,
        genre: obj.genre as Genre,
        energy: Math.max(1, Math.min(10, Math.round(Number(obj.energy) || 7))),
        moment: (obj.moment ?? "fiesta") as PartyMoment,
        isCustom: Boolean(obj.isCustom),
      });
    }
    return valid;
  } catch {
    return null;
  }
}

function loadStoredCatalog(): {
  catalog: ResolvedSong[] | null;
  migratedCustomCount: number;
} {
  if (typeof window === "undefined") {
    return { catalog: null, migratedCustomCount: 0 };
  }
  try {
    const v2 = parseStoredSongsList(
      window.localStorage.getItem(CATALOG_STORAGE_KEY)
    );
    if (v2 && v2.length > 0) {
      return { catalog: v2, migratedCustomCount: 0 };
    }

    const legacyCustom = parseStoredSongsList(
      window.localStorage.getItem(LEGACY_CUSTOM_SONGS_KEY)
    );
    if (legacyCustom && legacyCustom.length > 0) {
      const baseKeys = new Set(
        BASE_SONGS_CATALOG.map((s) =>
          getYouTubeTrackKey(s.youtubeId, s.startSeconds)
        )
      );
      const uniqueLegacy = legacyCustom
        .filter(
          (s) => !baseKeys.has(getYouTubeTrackKey(s.youtubeId, s.startSeconds))
        )
        .map((s) => ({ ...s, isCustom: true }));
      const merged = [...BASE_SONGS_CATALOG, ...uniqueLegacy];
      saveCatalogToStorage(merged);
      return { catalog: merged, migratedCustomCount: uniqueLegacy.length };
    }
  } catch {
    // Ignorar errores de acceso a localStorage
  }
  return { catalog: null, migratedCustomCount: 0 };
}

function saveCatalogToStorage(catalog: ResolvedSong[]): void {
  if (typeof window === "undefined") return;
  try {
    const serializable = catalog.map(
      ({
        id,
        url,
        startSeconds,
        endSeconds,
        title,
        artist,
        genre,
        energy,
        moment,
        isCustom,
      }) => ({
        id,
        url,
        startSeconds,
        ...(typeof endSeconds === "number" && endSeconds > startSeconds
          ? { endSeconds }
          : {}),
        title,
        artist,
        genre,
        energy,
        moment,
        isCustom: Boolean(isCustom),
      })
    );
    window.localStorage.setItem(
      CATALOG_STORAGE_KEY,
      JSON.stringify(serializable)
    );
  } catch {
    // Ignorar errores de cuota o modo privado en localStorage
  }
}

/**
 * Cuando varias pistas comparten el mismo youtubeId (un mix con diferentes &t=...),
 * asigna automáticamente el tiempo de fin (endSeconds) de cada segmento al inicio
 * de la siguiente pista más cercana del mismo video.
 * Así cada tema del mix se comporta como una canción independiente y conserva su
 * punto de corte incluso si luego eliminas otro segmento del catálogo.
 */
function syncMixEndSeconds(
  catalog: ResolvedSong[],
  affectedYoutubeIds?: Set<string>
): ResolvedSong[] {
  const byVideo = new Map<string, number[]>();
  for (const song of catalog) {
    if (affectedYoutubeIds && !affectedYoutubeIds.has(song.youtubeId)) {
      continue;
    }
    const list = byVideo.get(song.youtubeId);
    if (list) {
      list.push(song.startSeconds);
    } else {
      byVideo.set(song.youtubeId, [song.startSeconds]);
    }
  }

  // Solo procesar videos que tienen 2 o más timestamps distintos
  const sortedTimesByVideo = new Map<string, number[]>();
  for (const [ytId, times] of byVideo.entries()) {
    const uniqueSorted = Array.from(new Set(times)).sort((a, b) => a - b);
    if (uniqueSorted.length >= 2) {
      sortedTimesByVideo.set(ytId, uniqueSorted);
    }
  }

  if (sortedTimesByVideo.size === 0) return catalog;

  return catalog.map((song) => {
    const times = sortedTimesByVideo.get(song.youtubeId);
    if (!times) return song;

    const idx = times.indexOf(song.startSeconds);
    const nextStart =
      idx >= 0 && idx + 1 < times.length ? times[idx + 1] : undefined;

    if (nextStart === undefined) {
      return song;
    }

    // Si aún no tiene endSeconds o el nuevo siguiente corte es anterior al endSeconds actual, ajustarlo
    if (
      song.endSeconds === undefined ||
      song.endSeconds <= song.startSeconds ||
      nextStart < song.endSeconds
    ) {
      return {
        ...song,
        endSeconds: nextStart,
      };
    }

    return song;
  });
}

function loadStoredGenreTandaSize(): GenreTandaSize {
  if (typeof window === "undefined") return DEFAULT_GENRE_TANDA_SIZE;
  try {
    const raw = window.localStorage.getItem(GENRE_TANDA_STORAGE_KEY);
    const num = Number(raw);
    if (num === 1 || num === 2 || num === 3) {
      return num;
    }
  } catch {
    // Ignorar
  }
  return DEFAULT_GENRE_TANDA_SIZE;
}

function saveGenreTandaSize(size: GenreTandaSize): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(GENRE_TANDA_STORAGE_KEY, String(size));
  } catch {
    // Ignorar
  }
}

function stableSpreadHash(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

interface GenreRotationMetrics {
  playCounts: Map<Genre, number>;
  lastIndex: Map<Genre, number>;
  tailGenre: Genre | null;
  consecutiveSameGenre: number;
  getConsecutiveInSet: (genreSet: Set<Genre>) => number;
}

function buildGenreRotationMetrics(
  catalog: ResolvedSong[],
  playedIds: string[],
  queuedSongs: ResolvedSong[] = []
): GenreRotationMetrics {
  const byId = new Map<string, ResolvedSong>();
  for (const s of catalog) {
    byId.set(s.id, s);
  }

  const timeline: ResolvedSong[] = [];
  for (const id of playedIds) {
    const song = byId.get(id);
    if (song) timeline.push(song);
  }
  for (const qSong of queuedSongs) {
    if (timeline[timeline.length - 1]?.id !== qSong.id) {
      timeline.push(qSong);
    }
  }

  const playCounts = new Map<Genre, number>();
  const lastIndex = new Map<Genre, number>();

  timeline.forEach((song, idx) => {
    playCounts.set(song.genre, (playCounts.get(song.genre) ?? 0) + 1);
    lastIndex.set(song.genre, idx);
  });

  const tailGenre =
    timeline.length > 0 ? timeline[timeline.length - 1].genre : null;
  let consecutiveSameGenre = 0;
  if (tailGenre) {
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      if (timeline[i].genre === tailGenre) {
        consecutiveSameGenre += 1;
      } else {
        break;
      }
    }
  }

  const getConsecutiveInSet = (genreSet: Set<Genre>): number => {
    let count = 0;
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
      if (genreSet.has(timeline[i].genre)) {
        count += 1;
      } else {
        break;
      }
    }
    return count;
  };

  return {
    playCounts,
    lastIndex,
    tailGenre,
    consecutiveSameGenre,
    getConsecutiveInSet,
  };
}

function pickBestCandidate(
  candidates: ResolvedSong[],
  targetEnergy: number,
  previousSong: ResolvedSong | null,
  metrics: GenreRotationMetrics,
  preferContinueCurrentGenre = false
): ResolvedSong | null {
  if (candidates.length === 0) return null;

  let minGenrePlays = Infinity;
  for (const song of candidates) {
    const count = metrics.playCounts.get(song.genre) ?? 0;
    if (count < minGenrePlays) minGenrePlays = count;
  }

  const sorted = [...candidates].sort((a, b) => {
    // 1. Si estamos en medio de una tanda (ej. 1/2 o 2/3), priorizar continuar el género de la tanda
    if (preferContinueCurrentGenre && previousSong) {
      const contA = a.genre === previousSong.genre ? 0 : 1;
      const contB = b.genre === previousSong.genre ? 0 : 1;
      if (contA !== contB) return contA - contB;
    } else if (previousSong) {
      // Al rotar, evitar repetir el género inmediatamente anterior si hay otros disponibles
      const sameGenreA = a.genre === previousSong.genre ? 1 : 0;
      const sameGenreB = b.genre === previousSong.genre ? 1 : 0;
      if (sameGenreA !== sameGenreB) return sameGenreA - sameGenreB;
    }

    // 2. Balance entre géneros: priorizar géneros que hayan sonado MENOS veces (garantiza que todos roten)
    const playsA = (metrics.playCounts.get(a.genre) ?? 0) - minGenrePlays;
    const playsB = (metrics.playCounts.get(b.genre) ?? 0) - minGenrePlays;
    if (playsA !== playsB) return playsA - playsB;

    // 3. Recencia: priorizar el género que lleva más tiempo sin sonar (nunca sonado = -1 gana primero)
    const lastA = metrics.lastIndex.get(a.genre) ?? -1;
    const lastB = metrics.lastIndex.get(b.genre) ?? -1;
    if (lastA !== lastB) return lastA - lastB;

    // 4. Cercanía a la energía objetivo dentro del género elegido
    const distA = Math.abs(a.energy - targetEnergy);
    const distB = Math.abs(b.energy - targetEnergy);
    if (distA !== distB) return distA - distB;

    // 5. Evitar repetir mismo artista consecutivo
    if (previousSong) {
      const sameArtistA = a.artist === previousSong.artist ? 1 : 0;
      const sameArtistB = b.artist === previousSong.artist ? 1 : 0;
      if (sameArtistA !== sameArtistB) return sameArtistA - sameArtistB;
    }

    // 6. Desempate distribuido (evita favorecer siempre IDs alfabéticos song-01, song-02...)
    return (
      stableSpreadHash(`${a.id}:${a.title}`) -
      stableSpreadHash(`${b.id}:${b.title}`)
    );
  });

  return sorted[0] ?? null;
}

function selectNextSong(
  catalog: ResolvedSong[],
  excludeIds: Set<string>,
  playedIds: string[],
  failedIds: string[],
  allowedGenres: Genre[],
  targetEnergy: number,
  previousSong: ResolvedSong | null,
  preferredGenres: Genre[] = [],
  genreTandaSize: GenreTandaSize = DEFAULT_GENRE_TANDA_SIZE,
  queuedSongs: ResolvedSong[] = []
): ResolvedSong | null {
  const failedSet = new Set(failedIds);
  const allowedSet = new Set(allowedGenres);
  const playedSet = new Set(playedIds);
  const playedTrackKeySet = new Set(
    catalog
      .filter((song) => playedSet.has(song.id))
      .map((song) => getYouTubeTrackKey(song.youtubeId, song.startSeconds))
  );
  const preferredSet = new Set(
    preferredGenres.filter((g) => allowedSet.has(g))
  );

  // Regla estricta anti-repetición: NUNCA volver a elegir una canción ya reproducida en esta sesión
  // (diferencia pistas de un mismo mix por su tiempo de inicio &t=...)
  const unplayed = catalog.filter(
    (song) =>
      allowedSet.has(song.genre) &&
      !failedSet.has(song.id) &&
      !excludeIds.has(song.id) &&
      !playedSet.has(song.id) &&
      !playedTrackKeySet.has(
        getYouTubeTrackKey(song.youtubeId, song.startSeconds)
      )
  );

  if (unplayed.length === 0) {
    return null;
  }

  const metrics = buildGenreRotationMetrics(catalog, playedIds, queuedSongs);

  // Si la IA recomendó géneros específicos, respetarlos SOLO hasta completar la tanda configurada
  // y luego rotar obligatoriamente fuera de ese bloque para evitar bucles cerrados (ej. Salsa <-> Merengue)
  if (preferredSet.size > 0) {
    const consecutiveInPreferred = metrics.getConsecutiveInSet(preferredSet);

    if (consecutiveInPreferred < genreTandaSize) {
      const unplayedPreferred = unplayed.filter((song) =>
        preferredSet.has(song.genre)
      );
      if (unplayedPreferred.length > 0) {
        const continueSame =
          Boolean(previousSong) &&
          preferredSet.has(previousSong!.genre) &&
          metrics.consecutiveSameGenre < genreTandaSize;
        return pickBestCandidate(
          unplayedPreferred,
          targetEnergy,
          previousSong,
          metrics,
          continueSame
        );
      }
    } else {
      // Tanda completada: forzar rotación hacia otro género activo con temas disponibles
      const outsidePreferred = unplayed.filter(
        (song) => !preferredSet.has(song.genre)
      );
      if (outsidePreferred.length > 0) {
        return pickBestCandidate(
          outsidePreferred,
          targetEnergy,
          previousSong,
          metrics,
          false
        );
      }
    }
  }

  // Rotación normal por tandas de tamaño `genreTandaSize` (1, 2 o 3 canciones por género)
  if (previousSong && metrics.consecutiveSameGenre >= genreTandaSize) {
    const otherGenres = unplayed.filter(
      (song) => song.genre !== previousSong.genre
    );
    if (otherGenres.length > 0) {
      return pickBestCandidate(
        otherGenres,
        targetEnergy,
        previousSong,
        metrics,
        false
      );
    }
  }

  const continueTanda =
    genreTandaSize > 1 &&
    Boolean(previousSong) &&
    metrics.consecutiveSameGenre > 0 &&
    metrics.consecutiveSameGenre < genreTandaSize;

  return pickBestCandidate(
    unplayed,
    targetEnergy,
    previousSong,
    metrics,
    continueTanda
  );
}

function fillQueueToMinimum(
  catalog: ResolvedSong[],
  currentSong: ResolvedSong | null,
  existingQueue: ResolvedSong[],
  playedIds: string[],
  failedIds: string[],
  allowedGenres: Genre[],
  targetEnergy: number,
  extraExcludeIds: string[] = [],
  preferredGenres: Genre[] = [],
  genreTandaSize: GenreTandaSize = DEFAULT_GENRE_TANDA_SIZE
): ResolvedSong[] {
  const playedSet = new Set(playedIds);
  const failedSet = new Set(failedIds);
  const extraExcludeSet = new Set(extraExcludeIds);
  const playedTrackKeySet = new Set(
    catalog
      .filter((song) => playedSet.has(song.id))
      .map((song) => getYouTubeTrackKey(song.youtubeId, song.startSeconds))
  );

  const nextQueue = existingQueue.filter(
    (song) =>
      song.id !== currentSong?.id &&
      !playedSet.has(song.id) &&
      !playedTrackKeySet.has(
        getYouTubeTrackKey(song.youtubeId, song.startSeconds)
      ) &&
      !failedSet.has(song.id) &&
      !extraExcludeSet.has(song.id)
  );

  const excludeIds = new Set<string>(extraExcludeIds);
  if (currentSong) excludeIds.add(currentSong.id);
  for (const song of nextQueue) {
    excludeIds.add(song.id);
  }

  let guard = 0;
  while (nextQueue.length < MIN_QUEUE_SIZE && guard < catalog.length + 2) {
    guard += 1;
    const referenceSong =
      nextQueue.length > 0 ? nextQueue[nextQueue.length - 1] : currentSong;

    const pickedSong = selectNextSong(
      catalog,
      excludeIds,
      playedIds,
      failedIds,
      allowedGenres,
      targetEnergy,
      referenceSong,
      preferredGenres,
      genreTandaSize,
      nextQueue
    );

    if (!pickedSong) {
      break;
    }

    nextQueue.push(pickedSong);
    excludeIds.add(pickedSong.id);
  }

  return nextQueue;
}

function createInitialQueueState(
  initialEnergy = 7,
  initialGenres: Genre[] = [...ALL_GENRES],
  catalog: ResolvedSong[] = BASE_SONGS_CATALOG,
  genreTandaSize: GenreTandaSize = DEFAULT_GENRE_TANDA_SIZE
): QueueState {
  const currentSong = selectNextSong(
    catalog,
    new Set(),
    [],
    [],
    initialGenres,
    initialEnergy,
    null,
    [],
    genreTandaSize
  );

  const playedIds = currentSong ? [currentSong.id] : [];

  const queue = fillQueueToMinimum(
    catalog,
    currentSong,
    [],
    playedIds,
    [],
    initialGenres,
    initialEnergy,
    [],
    [],
    genreTandaSize
  );

  return {
    catalog,
    currentSong,
    queue,
    playedIds,
    failedIds: [],
    targetEnergy: initialEnergy,
    genreTandaSize,
    allowedGenres: initialGenres,
    aiPreferredGenres: [],
    genreMemory: {},
    logs: [],
    logSeq: 0,
  };
}

export function usePartyQueue() {
  const [state, setState] = useState<QueueState>(() =>
    createInitialQueueState(7, [...ALL_GENRES], BASE_SONGS_CATALOG)
  );

  const addLog = useCallback(
    (message: string, level: SystemLogLevel = "info") => {
      setState((prev) => {
        const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
          { message, level },
        ]);
        return {
          ...prev,
          ...logUpdate,
        };
      });
    },
    []
  );

  // Carga inicial en cliente: restaura catálogo editado/personalizado y tamaño de tanda desde localStorage
  useEffect(() => {
    const { catalog: storedCatalog } = loadStoredCatalog();
    const storedTandaSize = loadStoredGenreTandaSize();

    setState((prev) => {
      if (prev.logs.length > 0) return prev;

      const activeCatalog =
        storedCatalog && storedCatalog.length > 0
          ? syncMixEndSeconds(storedCatalog)
          : prev.catalog;

      const rebuilt =
        (storedCatalog && storedCatalog.length > 0) ||
        storedTandaSize !== prev.genreTandaSize
          ? createInitialQueueState(
              prev.targetEnergy,
              prev.allowedGenres,
              activeCatalog,
              storedTandaSize
            )
          : prev;

      const initialEntries: PendingLog[] = [
        {
          message: `Cabina lista: ${activeCatalog.length} pistas cargadas. Energía objetivo ${rebuilt.targetEnergy}/10.`,
          level: "success",
        },
      ];
      for (const bad of INVALID_URL_SONGS) {
        initialEntries.push({
          message: `URL de YouTube inválida omitida: ${bad.title} (${bad.url})`,
          level: "warning",
        });
      }
      const logUpdate = appendLogEntries(
        rebuilt.logs,
        rebuilt.logSeq,
        initialEntries
      );
      return {
        ...rebuilt,
        ...logUpdate,
      };
    });
  }, []);

  const addSongByUrl = useCallback(
    (input: AddSongByUrlInput): AddSongByUrlResult => {
      const cleanUrl = input.url.trim();
      const youtubeId = extractYouTubeId(cleanUrl);
      if (!youtubeId) {
        return {
          ok: false,
          error:
            "La URL no parece un enlace válido de YouTube, YouTube Music o youtu.be.",
        };
      }

      const cleanTitle = input.title.trim();
      const cleanArtist = input.artist.trim();
      if (!cleanTitle || !cleanArtist) {
        return {
          ok: false,
          error: "Ingresa el título y el artista de la canción.",
        };
      }

      const startSeconds = extractYouTubeStartSeconds(cleanUrl);
      const trackKey = getYouTubeTrackKey(youtubeId, startSeconds);
      const duplicate = state.catalog.find(
        (s) => getYouTubeTrackKey(s.youtubeId, s.startSeconds) === trackKey
      );
      if (duplicate) {
        return {
          ok: false,
          error: `Esa canción ya existe en el catálogo (${duplicate.title} — ${duplicate.artist}).`,
        };
      }

      const explicitEnd =
        typeof input.endSeconds === "number" &&
        Number.isFinite(input.endSeconds) &&
        input.endSeconds > startSeconds
          ? Math.floor(input.endSeconds)
          : undefined;

      const newSong: ResolvedSong = {
        id: `custom-${Date.now()}-${youtubeId}-${startSeconds}`,
        url: cleanUrl,
        youtubeId,
        startSeconds,
        ...(explicitEnd !== undefined ? { endSeconds: explicitEnd } : {}),
        title: cleanTitle,
        artist: cleanArtist,
        genre: input.genre,
        energy: Math.max(1, Math.min(10, Math.round(input.energy))),
        moment: input.moment,
        isCustom: true,
      };

      setState((prev) => {
        if (
          prev.catalog.some(
            (s) => getYouTubeTrackKey(s.youtubeId, s.startSeconds) === trackKey
          )
        ) {
          return prev;
        }

        const nextCatalog = syncMixEndSeconds(
          [...prev.catalog, newSong],
          new Set([youtubeId])
        );
        saveCatalogToStorage(nextCatalog);
        const syncedNewSong =
          nextCatalog.find((s) => s.id === newSong.id) ?? newSong;

        const nextAllowedGenres = prev.allowedGenres.includes(
          syncedNewSong.genre
        )
          ? prev.allowedGenres
          : [...prev.allowedGenres, syncedNewSong.genre];

        let nextCurrent = prev.currentSong
          ? nextCatalog.find((s) => s.id === prev.currentSong?.id) ??
            prev.currentSong
          : null;
        let nextQueue = prev.queue.map(
          (q) => nextCatalog.find((s) => s.id === q.id) ?? q
        );
        let nextPlayedIds = [...prev.playedIds];

        if (!nextCurrent) {
          nextCurrent = syncedNewSong;
          nextPlayedIds = [...nextPlayedIds, syncedNewSong.id];
        } else if (input.playNext) {
          nextQueue = [
            syncedNewSong,
            ...nextQueue.filter((s) => s.id !== syncedNewSong.id),
          ];
        }

        const filledQueue = fillQueueToMinimum(
          nextCatalog,
          nextCurrent,
          nextQueue,
          nextPlayedIds,
          prev.failedIds,
          nextAllowedGenres,
          prev.targetEnergy,
          [],
          prev.aiPreferredGenres
        );

        const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
          {
            message: input.playNext
              ? `Nueva pista agregada como siguiente: ${newSong.title} — ${newSong.artist} (${GENRE_LABELS[newSong.genre]})`
              : `Nueva pista agregada al catálogo: ${newSong.title} — ${newSong.artist} (${GENRE_LABELS[newSong.genre]})`,
            level: "success",
          },
        ]);

        return {
          ...prev,
          catalog: nextCatalog,
          currentSong: nextCurrent,
          allowedGenres: nextAllowedGenres,
          queue: filledQueue,
          playedIds: nextPlayedIds,
          ...logUpdate,
        };
      });

      return { ok: true, song: newSong };
    },
    [state.catalog]
  );

  const addSongsBulk = useCallback(
    (inputs: Omit<AddSongByUrlInput, "playNext">[]): BulkAddSongsResult => {
      const existingByTrackKey = new Map<string, ResolvedSong>();
      for (const song of state.catalog) {
        existingByTrackKey.set(
          getYouTubeTrackKey(song.youtubeId, song.startSeconds),
          song
        );
      }

      const added: ResolvedSong[] = [];
      const duplicates: BulkAddSongsResult["duplicates"] = [];
      let invalidCount = 0;
      const seenNewTrackKeys = new Set<string>();
      const baseTs = Date.now();

      inputs.forEach((input, idx) => {
        const cleanUrl = input.url.trim();
        const youtubeId = extractYouTubeId(cleanUrl);
        if (!youtubeId) {
          invalidCount += 1;
          return;
        }

        const startSeconds = extractYouTubeStartSeconds(cleanUrl);
        const trackKey = getYouTubeTrackKey(youtubeId, startSeconds);
        const cleanTitle = input.title.trim() || `Canción ${youtubeId}`;
        const cleanArtist = input.artist.trim() || "Artista Varios";

        const existing = existingByTrackKey.get(trackKey);
        if (existing) {
          duplicates.push({
            title: cleanTitle,
            artist: cleanArtist,
            youtubeId,
            existingTitle: existing.title,
          });
          return;
        }

        if (seenNewTrackKeys.has(trackKey)) {
          duplicates.push({
            title: cleanTitle,
            artist: cleanArtist,
            youtubeId,
            existingTitle: cleanTitle,
          });
          return;
        }

        seenNewTrackKeys.add(trackKey);
        const explicitEnd =
          typeof input.endSeconds === "number" &&
          Number.isFinite(input.endSeconds) &&
          input.endSeconds > startSeconds
            ? Math.floor(input.endSeconds)
            : undefined;
        added.push({
          id: `custom-${baseTs}-${idx}-${youtubeId}-${startSeconds}`,
          url: cleanUrl,
          youtubeId,
          startSeconds,
          ...(explicitEnd !== undefined ? { endSeconds: explicitEnd } : {}),
          title: cleanTitle,
          artist: cleanArtist,
          genre: input.genre,
          energy: Math.max(1, Math.min(10, Math.round(input.energy))),
          moment: input.moment,
          isCustom: true,
        });
      });

      const affectedIds = new Set(added.map((s) => s.youtubeId));
      const previewMerged = syncMixEndSeconds(
        [...state.catalog, ...added],
        affectedIds
      );
      const addedById = new Map(added.map((s) => [s.id, s]));
      const syncedAdded = previewMerged.filter((s) => addedById.has(s.id));

      if (added.length > 0) {
        setState((prev) => {
          const prevTrackKeys = new Set(
            prev.catalog.map((s) =>
              getYouTubeTrackKey(s.youtubeId, s.startSeconds)
            )
          );
          const trulyNew = added.filter(
            (s) =>
              !prevTrackKeys.has(
                getYouTubeTrackKey(s.youtubeId, s.startSeconds)
              )
          );
          if (trulyNew.length === 0) return prev;

          const nextCatalog = syncMixEndSeconds(
            [...prev.catalog, ...trulyNew],
            new Set(trulyNew.map((s) => s.youtubeId))
          );
          saveCatalogToStorage(nextCatalog);

          const nextAllowedSet = new Set<Genre>(prev.allowedGenres);
          for (const song of trulyNew) {
            nextAllowedSet.add(song.genre);
          }
          const nextAllowedGenres = Array.from(nextAllowedSet);

          let nextCurrent = prev.currentSong
            ? nextCatalog.find((s) => s.id === prev.currentSong?.id) ??
              prev.currentSong
            : null;
          const syncedQueue = prev.queue.map(
            (q) => nextCatalog.find((s) => s.id === q.id) ?? q
          );
          let nextPlayedIds = [...prev.playedIds];

          if (!nextCurrent) {
            nextCurrent =
              nextCatalog.find((s) => s.id === trulyNew[0].id) ?? trulyNew[0];
            nextPlayedIds = [...nextPlayedIds, nextCurrent.id];
          }

          const filledQueue = fillQueueToMinimum(
            nextCatalog,
            nextCurrent,
            syncedQueue,
            nextPlayedIds,
            prev.failedIds,
            nextAllowedGenres,
            prev.targetEnergy,
            [],
            prev.aiPreferredGenres
          );

          const dupText =
            duplicates.length > 0
              ? ` (${duplicates.length} ya existían y se omitieron)`
              : "";
          const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
            {
              message: `Importación masiva IA: ${trulyNew.length} canción(es) agregada(s) al catálogo${dupText}.`,
              level: "success",
            },
          ]);

          return {
            ...prev,
            catalog: nextCatalog,
            currentSong: nextCurrent,
            allowedGenres: nextAllowedGenres,
            queue: filledQueue,
            playedIds: nextPlayedIds,
            ...logUpdate,
          };
        });
      }

      return { added: syncedAdded, duplicates, invalidCount };
    },
    [state.catalog]
  );

  const updateSong = useCallback(
    (songId: string, input: AddSongByUrlInput): AddSongByUrlResult => {
      const cleanUrl = input.url.trim();
      const youtubeId = extractYouTubeId(cleanUrl);
      if (!youtubeId) {
        return {
          ok: false,
          error:
            "La URL no parece un enlace válido de YouTube, YouTube Music o youtu.be.",
        };
      }

      const cleanTitle = input.title.trim();
      const cleanArtist = input.artist.trim();
      if (!cleanTitle || !cleanArtist) {
        return {
          ok: false,
          error: "Ingresa el título y el artista de la canción.",
        };
      }

      const startSeconds =
        typeof input.startSeconds === "number" &&
        Number.isFinite(input.startSeconds) &&
        input.startSeconds >= 0
          ? Math.floor(input.startSeconds)
          : extractYouTubeStartSeconds(cleanUrl);
      const syncedUrl =
        typeof input.startSeconds === "number"
          ? withYouTubeStartSeconds(cleanUrl, startSeconds)
          : cleanUrl;
      const trackKey = getYouTubeTrackKey(youtubeId, startSeconds);
      const duplicate = state.catalog.find(
        (s) =>
          s.id !== songId &&
          getYouTubeTrackKey(s.youtubeId, s.startSeconds) === trackKey
      );
      if (duplicate) {
        return {
          ok: false,
          error: `Esa URL ya está asignada a otra canción (${duplicate.title} — ${duplicate.artist}).`,
        };
      }

      let updatedSongRef: ResolvedSong | undefined;

      setState((prev) => {
        const existing = prev.catalog.find((s) => s.id === songId);
        if (!existing) return prev;

        const explicitEnd =
          typeof input.endSeconds === "number" &&
          Number.isFinite(input.endSeconds) &&
          input.endSeconds > startSeconds
            ? Math.floor(input.endSeconds)
            : undefined;

        const updated: ResolvedSong = {
          ...existing,
          url: syncedUrl,
          youtubeId,
          startSeconds,
          endSeconds: explicitEnd,
          title: cleanTitle,
          artist: cleanArtist,
          genre: input.genre,
          energy: Math.max(1, Math.min(10, Math.round(input.energy))),
          moment: input.moment,
        };
        updatedSongRef = updated;

        const nextCatalog = prev.catalog.map((s) =>
          s.id === songId ? updated : s
        );
        saveCatalogToStorage(nextCatalog);

        const nextCurrent =
          prev.currentSong?.id === songId ? updated : prev.currentSong;

        const nextQueue = prev.queue.map((s) =>
          s.id === songId ? updated : s
        );

        // Si cambiaron la URL o el tiempo de inicio por una pista distinta, la rehabilitamos
        const urlChanged =
          getYouTubeTrackKey(existing.youtubeId, existing.startSeconds) !==
          trackKey;
        const nextFailedIds = urlChanged
          ? prev.failedIds.filter((id) => id !== songId)
          : prev.failedIds;
        const nextPlayedIds =
          urlChanged && prev.currentSong?.id !== songId
            ? prev.playedIds.filter((id) => id !== songId)
            : prev.playedIds;

        const filledQueue = fillQueueToMinimum(
          nextCatalog,
          nextCurrent,
          nextQueue,
          nextPlayedIds,
          nextFailedIds,
          prev.allowedGenres,
          prev.targetEnergy,
          [],
          prev.aiPreferredGenres
        );

        const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
          {
            message: `Canción reemplazada/editada: ${updated.title} — ${updated.artist} (${GENRE_LABELS[updated.genre]})`,
            level: "success",
          },
        ]);

        return {
          ...prev,
          catalog: nextCatalog,
          currentSong: nextCurrent,
          queue: filledQueue,
          playedIds: nextPlayedIds,
          failedIds: nextFailedIds,
          ...logUpdate,
        };
      });

      return { ok: true, song: updatedSongRef };
    },
    [state.catalog]
  );

  const deleteSong = useCallback((songId: string) => {
    setState((prev) => {
      const target = prev.catalog.find((s) => s.id === songId);
      if (!target) return prev;

      if (prev.catalog.length <= 1) {
        const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
          {
            message: "Debe quedar al menos una canción en el catálogo.",
            level: "warning",
          },
        ]);
        return {
          ...prev,
          ...logUpdate,
        };
      }

      const nextCatalog = prev.catalog.filter((s) => s.id !== songId);
      saveCatalogToStorage(nextCatalog);

      const nextFailedIds = prev.failedIds.filter((id) => id !== songId);
      let nextPlayedIds = prev.playedIds.filter((id) => id !== songId);
      const playedSet = new Set(nextPlayedIds);

      const cleanedQueue = prev.queue.filter(
        (s) => s.id !== songId && !playedSet.has(s.id)
      );
      let nextCurrent =
        prev.currentSong?.id === songId
          ? cleanedQueue.shift() ?? null
          : prev.currentSong;

      if (!nextCurrent) {
        nextCurrent = selectNextSong(
          nextCatalog,
          new Set(),
          nextPlayedIds,
          nextFailedIds,
          prev.allowedGenres,
          prev.targetEnergy,
          null,
          prev.aiPreferredGenres
        );
      }

      if (nextCurrent && !nextPlayedIds.includes(nextCurrent.id)) {
        nextPlayedIds = [...nextPlayedIds, nextCurrent.id];
      }

      const filledQueue = fillQueueToMinimum(
        nextCatalog,
        nextCurrent,
        cleanedQueue,
        nextPlayedIds,
        nextFailedIds,
        prev.allowedGenres,
        prev.targetEnergy,
        [],
        prev.aiPreferredGenres
      );

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: `Canción eliminada del catálogo: ${target.title}`,
          level: "info",
        },
      ]);

      return {
        ...prev,
        catalog: nextCatalog,
        currentSong: nextCurrent,
        queue: filledQueue,
        playedIds: nextPlayedIds,
        failedIds: nextFailedIds,
        ...logUpdate,
      };
    });
  }, []);

  const queueSongNext = useCallback((songId: string) => {
    setState((prev) => {
      const target = prev.catalog.find((s) => s.id === songId);
      if (!target) return prev;

      if (
        prev.currentSong?.id === songId ||
        prev.playedIds.includes(songId)
      ) {
        const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
          {
            message: `No se puede repetir: "${target.title}" ya sonó en esta fiesta (reinicia la sesión para volver a usarla).`,
            level: "warning",
          },
        ]);
        return {
          ...prev,
          ...logUpdate,
        };
      }

      const nextAllowedGenres = prev.allowedGenres.includes(target.genre)
        ? prev.allowedGenres
        : [...prev.allowedGenres, target.genre];

      const nextQueue = [
        target,
        ...prev.queue.filter((s) => s.id !== songId),
      ];

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: `Puesta como siguiente en cola: ${target.title} — ${target.artist}`,
          level: "success",
        },
      ]);

      return {
        ...prev,
        allowedGenres: nextAllowedGenres,
        queue: nextQueue,
        ...logUpdate,
      };
    });
  }, []);

  const reEnableSong = useCallback((songId: string) => {
    setState((prev) => {
      const target = prev.catalog.find((s) => s.id === songId);
      if (!target) return prev;
      if (prev.currentSong?.id === songId) return prev;
      if (!prev.playedIds.includes(songId)) return prev;

      const nextPlayedIds = prev.playedIds.filter((id) => id !== songId);
      const filledQueue = fillQueueToMinimum(
        prev.catalog,
        prev.currentSong,
        prev.queue,
        nextPlayedIds,
        prev.failedIds,
        prev.allowedGenres,
        prev.targetEnergy,
        [songId],
        prev.aiPreferredGenres,
        prev.genreTandaSize
      );

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: `Canción habilitada nuevamente para más adelante: ${target.title} — ${target.artist}`,
          level: "success",
        },
      ]);

      return {
        ...prev,
        playedIds: nextPlayedIds,
        queue: filledQueue,
        ...logUpdate,
      };
    });
  }, []);

  const restoreDefaultCatalog = useCallback(() => {
    setState((prev) => {
      saveCatalogToStorage(BASE_SONGS_CATALOG);
      const fresh = createInitialQueueState(
        prev.targetEnergy,
        [...ALL_GENRES],
        BASE_SONGS_CATALOG,
        prev.genreTandaSize
      );
      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: `Catálogo restaurado a las ${BASE_SONGS_CATALOG.length} canciones originales.`,
          level: "success",
        },
      ]);
      return {
        ...fresh,
        ...logUpdate,
      };
    });
  }, []);

  const importCatalogJson = useCallback(
    (rawJson: string): { ok: boolean; count?: number; error?: string } => {
      const parsed = parseStoredSongsList(rawJson);
      if (!parsed || parsed.length === 0) {
        return {
          ok: false,
          error:
            "El archivo no contiene un respaldo válido de canciones de AI DJ Fiesta.",
        };
      }

      const synced = syncMixEndSeconds(parsed);
      saveCatalogToStorage(synced);

      setState((prev) => {
        const fresh = createInitialQueueState(
          prev.targetEnergy,
          [...ALL_GENRES],
          synced,
          prev.genreTandaSize
        );
        const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
          {
            message: `Respaldo cargado: ${synced.length} canción(es) restauradas en el catálogo.`,
            level: "success",
          },
        ]);
        return {
          ...fresh,
          ...logUpdate,
        };
      });

      return { ok: true, count: synced.length };
    },
    []
  );

  const nextSong = useCallback((reason: "ended" | "manual" = "manual") => {
    setState((prev) => {
      const pendingLogs: PendingLog[] = [];
      let nextPlayedIds = [...prev.playedIds];
      if (prev.currentSong && !nextPlayedIds.includes(prev.currentSong.id)) {
        nextPlayedIds = [...nextPlayedIds, prev.currentSong.id];
      }

      const playedSet = new Set(nextPlayedIds);
      const failedSet = new Set(prev.failedIds);
      const remainingQueue = prev.queue.filter(
        (song) => !playedSet.has(song.id) && !failedSet.has(song.id)
      );

      let nextCurrent: ResolvedSong | null = remainingQueue.shift() ?? null;

      if (!nextCurrent) {
        nextCurrent = selectNextSong(
          prev.catalog,
          new Set(prev.currentSong ? [prev.currentSong.id] : []),
          nextPlayedIds,
          prev.failedIds,
          prev.allowedGenres,
          prev.targetEnergy,
          prev.currentSong,
          prev.aiPreferredGenres,
          prev.genreTandaSize
        );
      }

      if (nextCurrent && !nextPlayedIds.includes(nextCurrent.id)) {
        nextPlayedIds = [...nextPlayedIds, nextCurrent.id];
      }

      const filledQueue = fillQueueToMinimum(
        prev.catalog,
        nextCurrent,
        remainingQueue,
        nextPlayedIds,
        prev.failedIds,
        prev.allowedGenres,
        prev.targetEnergy,
        [],
        prev.aiPreferredGenres,
        prev.genreTandaSize
      );

      if (nextCurrent) {
        pendingLogs.push({
          message:
            reason === "ended"
              ? `Siguiente automático: ${nextCurrent.title} — ${nextCurrent.artist}`
              : `Saltando a: ${nextCurrent.title} — ${nextCurrent.artist}`,
          level: "info",
        });
      } else {
        pendingLogs.push({
          message:
            "Repertorio completado sin repetir canciones. Agrega nuevas URLs, activa más géneros o reinicia la sesión.",
          level: "warning",
        });
      }

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, pendingLogs);

      return {
        ...prev,
        currentSong: nextCurrent,
        queue: filledQueue,
        playedIds: nextPlayedIds,
        ...logUpdate,
      };
    });
  }, []);

  const handleVideoError = useCallback(
    (youtubeId: string, errorCode: number, reason: string) => {
      setState((prev) => {
        const pendingLogs: PendingLog[] = [];
        const allMatchingSongs = prev.catalog.filter(
          (song) => song.youtubeId === youtubeId
        );
        const primarySong =
          (prev.currentSong?.youtubeId === youtubeId
            ? prev.currentSong
            : null) ??
          allMatchingSongs[0] ??
          prev.currentSong;

        const failedLabel = primarySong
          ? `${primarySong.title} (${primarySong.artist})`
          : youtubeId;

        const failedIdSet = new Set<string>(prev.failedIds);
        for (const song of allMatchingSongs) {
          failedIdSet.add(song.id);
        }
        if (prev.currentSong?.youtubeId === youtubeId) {
          failedIdSet.add(prev.currentSong.id);
        }
        const nextFailedIds = Array.from(failedIdSet);

        const affectedCount = allMatchingSongs.length;
        pendingLogs.push({
          message:
            affectedCount > 1
              ? `Video bloqueado/no disponible (${youtubeId}): omitiendo las ${affectedCount} pistas de este mix (Error ${errorCode}: ${reason})`
              : `Saltando video no disponible: ${failedLabel} (Error ${errorCode}: ${reason})`,
          level: "error",
        });

        let nextPlayedIds = [...prev.playedIds];
        const playedSet = new Set(nextPlayedIds);

        const cleanedQueue = prev.queue.filter(
          (song) =>
            !failedIdSet.has(song.id) &&
            song.youtubeId !== youtubeId &&
            !playedSet.has(song.id)
        );

        let nextCurrent = cleanedQueue.shift() ?? null;

        if (!nextCurrent) {
          nextCurrent = selectNextSong(
            prev.catalog,
            new Set(),
            nextPlayedIds,
            nextFailedIds,
            prev.allowedGenres,
            prev.targetEnergy,
            null,
            prev.aiPreferredGenres,
            prev.genreTandaSize
          );
        }

        if (nextCurrent) {
          if (!nextPlayedIds.includes(nextCurrent.id)) {
            nextPlayedIds = [...nextPlayedIds, nextCurrent.id];
          }
          pendingLogs.push({
            message: `Auto-skip completado -> ${nextCurrent.title} — ${nextCurrent.artist}`,
            level: "warning",
          });
        } else {
          pendingLogs.push({
            message:
              "No quedan videos nuevos disponibles sin repetir en los géneros activos.",
            level: "error",
          });
        }

        const filledQueue = fillQueueToMinimum(
          prev.catalog,
          nextCurrent,
          cleanedQueue,
          nextPlayedIds,
          nextFailedIds,
          prev.allowedGenres,
          prev.targetEnergy,
          [],
          prev.aiPreferredGenres
        );

        const logUpdate = appendLogEntries(prev.logs, prev.logSeq, pendingLogs);

        return {
          ...prev,
          currentSong: nextCurrent,
          queue: filledQueue,
          playedIds: nextPlayedIds,
          failedIds: nextFailedIds,
          ...logUpdate,
        };
      });
    },
    []
  );

  const setTargetEnergy = useCallback((rawEnergy: number) => {
    const clamped = Math.max(1, Math.min(10, Math.round(rawEnergy)));

    setState((prev) => {
      if (prev.targetEnergy === clamped) return prev;

      const filledQueue = fillQueueToMinimum(
        prev.catalog,
        prev.currentSong,
        [],
        prev.playedIds,
        prev.failedIds,
        prev.allowedGenres,
        clamped
      );

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: `Cambiando energía objetivo a ${clamped}/10 (cola recalculada)`,
          level: "info",
        },
      ]);

      return {
        ...prev,
        targetEnergy: clamped,
        aiPreferredGenres: [],
        queue: filledQueue,
        ...logUpdate,
      };
    });
  }, []);

  const toggleGenre = useCallback((genre: Genre) => {
    setState((prev) => {
      const exists = prev.allowedGenres.includes(genre);

      if (exists && prev.allowedGenres.length === 1) {
        const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
          {
            message: "Debe quedar al menos un género activo en la fiesta.",
            level: "warning",
          },
        ]);
        return {
          ...prev,
          ...logUpdate,
        };
      }

      const nextAllowedGenres = exists
        ? prev.allowedGenres.filter((g) => g !== genre)
        : [...prev.allowedGenres, genre];

      const filteredQueue = prev.queue.filter((song) =>
        nextAllowedGenres.includes(song.genre)
      );

      let nextCurrent = prev.currentSong;
      let nextPlayedIds = [...prev.playedIds];

      if (!nextCurrent) {
        nextCurrent = selectNextSong(
          prev.catalog,
          new Set(),
          nextPlayedIds,
          prev.failedIds,
          nextAllowedGenres,
          prev.targetEnergy,
          null
        );
        if (nextCurrent && !nextPlayedIds.includes(nextCurrent.id)) {
          nextPlayedIds = [...nextPlayedIds, nextCurrent.id];
        }
      }

      const nextAiPreferredGenres = prev.aiPreferredGenres.filter((g) =>
        nextAllowedGenres.includes(g)
      );

      const filledQueue = fillQueueToMinimum(
        prev.catalog,
        nextCurrent,
        filteredQueue,
        nextPlayedIds,
        prev.failedIds,
        nextAllowedGenres,
        prev.targetEnergy,
        [],
        nextAiPreferredGenres,
        prev.genreTandaSize
      );

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: `Género ${GENRE_LABELS[genre]} ${
            exists ? "desactivado" : "activado"
          }.`,
          level: "info",
        },
      ]);

      return {
        ...prev,
        currentSong: nextCurrent,
        allowedGenres: nextAllowedGenres,
        aiPreferredGenres: nextAiPreferredGenres,
        queue: filledQueue,
        playedIds: nextPlayedIds,
        ...logUpdate,
      };
    });
  }, []);

  const removeFromQueue = useCallback((songId: string) => {
    setState((prev) => {
      const target = prev.queue.find((song) => song.id === songId);
      if (!target) return prev;

      const remaining = prev.queue.filter((song) => song.id !== songId);

      const filledQueue = fillQueueToMinimum(
        prev.catalog,
        prev.currentSong,
        remaining,
        prev.playedIds,
        prev.failedIds,
        prev.allowedGenres,
        prev.targetEnergy,
        [songId],
        prev.aiPreferredGenres
      );

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: `Quitada de la cola: ${target.title}`,
          level: "info",
        },
      ]);

      return {
        ...prev,
        queue: filledQueue,
        ...logUpdate,
      };
    });
  }, []);

  const playNowFromQueue = useCallback((songId: string) => {
    setState((prev) => {
      const target = prev.queue.find((song) => song.id === songId);
      if (!target) return prev;

      const remaining = prev.queue.filter((song) => song.id !== songId);
      const nextPlayedIds = prev.playedIds.includes(target.id)
        ? prev.playedIds
        : [...prev.playedIds, target.id];

      const filledQueue = fillQueueToMinimum(
        prev.catalog,
        target,
        remaining,
        nextPlayedIds,
        prev.failedIds,
        prev.allowedGenres,
        prev.targetEnergy,
        [],
        prev.aiPreferredGenres
      );

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: `Adelantando pista: ${target.title} — ${target.artist}`,
          level: "success",
        },
      ]);

      return {
        ...prev,
        currentSong: target,
        queue: filledQueue,
        playedIds: nextPlayedIds,
        ...logUpdate,
      };
    });
  }, []);

  const moveUpInQueue = useCallback((songId: string) => {
    setState((prev) => {
      const index = prev.queue.findIndex((song) => song.id === songId);
      if (index <= 0) return prev;

      const nextQueue = [...prev.queue];
      const [item] = nextQueue.splice(index, 1);
      nextQueue.unshift(item);

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: `Priorizada como siguiente en cola: ${item.title}`,
          level: "info",
        },
      ]);

      return {
        ...prev,
        queue: nextQueue,
        ...logUpdate,
      };
    });
  }, []);

  const recordGenreReaction = useCallback(
    (genre: Genre, analysis: VibeAnalysis) => {
      setState((prev) => {
        const existing = prev.genreMemory[genre];
        const ratio =
          analysis.peopleCount > 0
            ? Math.min(1, analysis.dancingCount / analysis.peopleCount)
            : 0;
        const isPeakHit =
          analysis.dancefloorFill === "casi_lleno" ||
          analysis.dancefloorFill === "lleno" ||
          (analysis.peopleCount > 0 &&
            analysis.dancingCount >= Math.ceil(analysis.peopleCount / 2));

        const samples = (existing?.samples ?? 0) + 1;
        const maxDancingCount = Math.max(
          existing?.maxDancingCount ?? 0,
          analysis.dancingCount
        );
        const avgDancingRatio = existing
          ? (existing.avgDancingRatio * existing.samples + ratio) / samples
          : ratio;
        const avgEnergy = existing
          ? (existing.avgEnergy * existing.samples + analysis.detectedEnergy) /
            samples
          : analysis.detectedEnergy;
        const peakHits = (existing?.peakHits ?? 0) + (isPeakHit ? 1 : 0);

        const score = Math.min(
          100,
          Math.round(
            avgDancingRatio * 50 +
              Math.min(1, maxDancingCount / 8) * 20 +
              (avgEnergy / 10) * 15 +
              Math.min(1, peakHits / 2) * 15
          )
        );

        const updatedStat: GenrePerformanceStat = {
          genre,
          samples,
          maxDancingCount,
          avgDancingRatio,
          avgEnergy,
          peakHits,
          score,
          lastUpdated: analysis.timestamp,
        };

        return {
          ...prev,
          genreMemory: {
            ...prev.genreMemory,
            [genre]: updatedStat,
          },
        };
      });
    },
    []
  );

  const applyVibeRecommendation = useCallback((analysis: VibeAnalysis) => {
    setState((prev) => {
      const nextEnergy = Math.max(
        1,
        Math.min(10, Math.round(analysis.recommendedEnergy))
      );

      const validRecommended = analysis.recommendedGenres.filter(
        (g): g is Genre => prev.allowedGenres.includes(g as Genre)
      );

      const filledQueue = fillQueueToMinimum(
        prev.catalog,
        prev.currentSong,
        [],
        prev.playedIds,
        prev.failedIds,
        prev.allowedGenres,
        nextEnergy,
        [],
        validRecommended,
        prev.genreTandaSize
      );

      const genresText =
        validRecommended.length > 0
          ? validRecommended.map((g) => GENRE_LABELS[g]).join(", ")
          : "Todos los activos";

      const nextTrack = filledQueue[0];
      const strategyLabel =
        filledQueue.length === 0
          ? "Regla anti-repetición: no quedan canciones nuevas por encolar en los géneros activos."
          : analysis.queueStrategy === "rescue_next"
          ? `Cola de rescate lista (sin cortar tema actual) -> Próxima: ${
              nextTrack
                ? `${nextTrack.title} (${GENRE_LABELS[nextTrack.genre]})`
                : genresText
            }`
          : `Cola actualizada para mantener ritmo -> Energía ${nextEnergy}/10 • Priorizando: ${genresText}`;

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: strategyLabel,
          level: filledQueue.length === 0 ? "warning" : "success",
        },
      ]);

      return {
        ...prev,
        targetEnergy: nextEnergy,
        aiPreferredGenres: validRecommended,
        queue: filledQueue,
        ...logUpdate,
      };
    });
  }, []);

  const skipToVibeRecommendation = useCallback((analysis: VibeAnalysis) => {
    setState((prev) => {
      const nextEnergy = Math.max(
        1,
        Math.min(10, Math.round(analysis.recommendedEnergy))
      );

      const currentGenre = prev.currentSong?.genre ?? null;
      const validRecommended = analysis.recommendedGenres.filter(
        (g): g is Genre => prev.allowedGenres.includes(g as Genre)
      );

      const differentRecommended = currentGenre
        ? validRecommended.filter((g) => g !== currentGenre)
        : validRecommended;

      const otherAllowedGenres = currentGenre
        ? prev.allowedGenres.filter((g) => g !== currentGenre)
        : prev.allowedGenres;

      const excludeSet = new Set<string>(
        prev.currentSong ? [prev.currentSong.id] : []
      );

      let nextPlayedIds = [...prev.playedIds];
      if (prev.currentSong && !nextPlayedIds.includes(prev.currentSong.id)) {
        nextPlayedIds = [...nextPlayedIds, prev.currentSong.id];
      }

      // Búsqueda en cascada estrictamente SIN REPETIR canciones ya sonadas:
      // 1) Géneros recomendados distintos al actual
      // 2) Cualquier otro género activo distinto al actual
      // 3) Cualquier género activo (aún sin repetir)
      let pickedNext: ResolvedSong | null = null;

      if (differentRecommended.length > 0) {
        pickedNext = selectNextSong(
          prev.catalog,
          excludeSet,
          nextPlayedIds,
          prev.failedIds,
          differentRecommended,
          nextEnergy,
          prev.currentSong,
          differentRecommended
        );
      }

      if (!pickedNext && otherAllowedGenres.length > 0) {
        pickedNext = selectNextSong(
          prev.catalog,
          excludeSet,
          nextPlayedIds,
          prev.failedIds,
          otherAllowedGenres,
          nextEnergy,
          prev.currentSong,
          differentRecommended
        );
      }

      if (!pickedNext) {
        pickedNext = selectNextSong(
          prev.catalog,
          excludeSet,
          nextPlayedIds,
          prev.failedIds,
          prev.allowedGenres,
          nextEnergy,
          prev.currentSong,
          validRecommended
        );
      }

      const preferredForQueue =
        differentRecommended.length > 0 ? differentRecommended : validRecommended;

      // Si ya sonaron TODAS las canciones de los géneros activos, nunca repetimos ninguna
      if (!pickedNext) {
        const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
          {
            message:
              "Regla anti-repetición: no quedan canciones sin reproducir para cambiar de ritmo. Agrega nuevas URLs o activa más géneros.",
            level: "warning",
          },
        ]);
        return {
          ...prev,
          targetEnergy: nextEnergy,
          aiPreferredGenres: preferredForQueue,
          queue: [],
          playedIds: nextPlayedIds,
          ...logUpdate,
        };
      }

      if (!nextPlayedIds.includes(pickedNext.id)) {
        nextPlayedIds = [...nextPlayedIds, pickedNext.id];
      }

      const filledQueue = fillQueueToMinimum(
        prev.catalog,
        pickedNext,
        [],
        nextPlayedIds,
        prev.failedIds,
        prev.allowedGenres,
        nextEnergy,
        [],
        preferredForQueue,
        prev.genreTandaSize
      );

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: `DJ cambió de ritmo -> ${pickedNext.title} — ${pickedNext.artist} (${GENRE_LABELS[pickedNext.genre]}, E${pickedNext.energy})`,
          level: "warning",
        },
      ]);

      return {
        ...prev,
        currentSong: pickedNext,
        targetEnergy: nextEnergy,
        aiPreferredGenres: preferredForQueue,
        queue: filledQueue,
        playedIds: nextPlayedIds,
        ...logUpdate,
      };
    });
  }, []);

  const markFailedYoutubeIds = useCallback(
    (blockedYoutubeIds: string[], okYoutubeIds: string[] = []) => {
      setState((prev) => {
        const blockedSet = new Set(blockedYoutubeIds);
        const okSet = new Set(okYoutubeIds);
        const nextFailedSet = new Set(prev.failedIds);

        for (const song of prev.catalog) {
          if (blockedSet.has(song.youtubeId)) {
            nextFailedSet.add(song.id);
          } else if (okSet.has(song.youtubeId)) {
            nextFailedSet.delete(song.id);
          }
        }

        const nextFailedIds = Array.from(nextFailedSet);
        const cleanedQueue = prev.queue.filter(
          (song) => !nextFailedSet.has(song.id)
        );
        const filledQueue = fillQueueToMinimum(
          prev.catalog,
          prev.currentSong,
          cleanedQueue,
          prev.playedIds,
          nextFailedIds,
          prev.allowedGenres,
          prev.targetEnergy,
          [],
          prev.aiPreferredGenres
        );

        const blockedTracksCount = prev.catalog.filter((s) =>
          blockedSet.has(s.youtubeId)
        ).length;
        const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
          {
            message:
              blockedTracksCount > 0
                ? `Verificación de catálogo: ${blockedTracksCount} pista(s) bloqueadas por YouTube detectadas y marcadas.`
                : `Verificación de catálogo completada: todas las pistas verificadas permiten inserción.`,
            level: blockedTracksCount > 0 ? "warning" : "success",
          },
        ]);

        return {
          ...prev,
          failedIds: nextFailedIds,
          queue: filledQueue,
          ...logUpdate,
        };
      });
    },
    []
  );

  const removeFailedSongs = useCallback(() => {
    setState((prev) => {
      if (prev.failedIds.length === 0) return prev;
      const failedSet = new Set(prev.failedIds);
      const remainingCatalog = prev.catalog.filter(
        (song) => !failedSet.has(song.id)
      );
      if (remainingCatalog.length === 0) {
        const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
          {
            message:
              "No se pueden eliminar todas las canciones: agrega enlaces válidos primero.",
            level: "warning",
          },
        ]);
        return { ...prev, ...logUpdate };
      }

      const removedCount = prev.catalog.length - remainingCatalog.length;
      saveCatalogToStorage(remainingCatalog);

      let nextPlayedIds = prev.playedIds.filter((id) => !failedSet.has(id));
      const playedSet = new Set(nextPlayedIds);
      const cleanedQueue = prev.queue.filter(
        (s) => !failedSet.has(s.id) && !playedSet.has(s.id)
      );
      let nextCurrent =
        prev.currentSong && !failedSet.has(prev.currentSong.id)
          ? prev.currentSong
          : cleanedQueue.shift() ?? null;

      if (!nextCurrent) {
        nextCurrent = selectNextSong(
          remainingCatalog,
          new Set(),
          nextPlayedIds,
          [],
          prev.allowedGenres,
          prev.targetEnergy,
          null,
          prev.aiPreferredGenres
        );
      }

      if (nextCurrent && !nextPlayedIds.includes(nextCurrent.id)) {
        nextPlayedIds = [...nextPlayedIds, nextCurrent.id];
      }

      const filledQueue = fillQueueToMinimum(
        remainingCatalog,
        nextCurrent,
        cleanedQueue,
        nextPlayedIds,
        [],
        prev.allowedGenres,
        prev.targetEnergy,
        [],
        prev.aiPreferredGenres
      );

      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message: `Limpieza completada: ${removedCount} canción(es) bloqueadas por YouTube eliminadas del catálogo.`,
          level: "success",
        },
      ]);

      return {
        ...prev,
        catalog: remainingCatalog,
        currentSong: nextCurrent,
        queue: filledQueue,
        playedIds: nextPlayedIds,
        failedIds: [],
        ...logUpdate,
      };
    });
  }, []);

  const setGenreTandaSize = useCallback((size: GenreTandaSize) => {
    saveGenreTandaSize(size);
    setState((prev) => {
      if (prev.genreTandaSize === size) return prev;
      const filledQueue = fillQueueToMinimum(
        prev.catalog,
        prev.currentSong,
        [],
        prev.playedIds,
        prev.failedIds,
        prev.allowedGenres,
        prev.targetEnergy,
        [],
        prev.aiPreferredGenres,
        size
      );
      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message:
            size === 1
              ? "Rotación de géneros: cambiando de género en cada canción (cola recalculada)."
              : `Rotación de géneros: tandas de máximo ${size} canciones por género (cola recalculada).`,
          level: "info",
        },
      ]);
      return {
        ...prev,
        genreTandaSize: size,
        queue: filledQueue,
        ...logUpdate,
      };
    });
  }, []);

  const resetSession = useCallback(() => {
    setState((prev) => {
      const fresh = createInitialQueueState(
        prev.targetEnergy,
        prev.allowedGenres,
        prev.catalog,
        prev.genreTandaSize
      );
      const logUpdate = appendLogEntries(prev.logs, prev.logSeq, [
        {
          message:
            "Sesión reiniciada: historial de reproducidas, errores y memoria limpiados.",
          level: "success",
        },
      ]);
      return {
        ...fresh,
        ...logUpdate,
      };
    });
  }, []);

  const genreCounts = useMemo(() => {
    const failedSet = new Set(state.failedIds);
    const counts: Record<Genre, number> = {
      cumbia: 0,
      chicha: 0,
      salsa: 0,
      reggaeton: 0,
      merengue: 0,
      pop_latino: 0,
      rock_espanol: 0,
      hora_loca: 0,
      carnavales: 0,
      santiagos: 0,
      techno: 0,
      pachanga: 0,
    };

    for (const song of state.catalog) {
      if (!failedSet.has(song.id)) {
        counts[song.genre] += 1;
      }
    }

    return counts;
  }, [state.catalog, state.failedIds]);

  const customSongs = useMemo(
    () => state.catalog.filter((song) => song.isCustom),
    [state.catalog]
  );

  const sessionMemory = useMemo<GenrePerformanceStat[]>(() => {
    return Object.values(state.genreMemory)
      .filter((item): item is GenrePerformanceStat => Boolean(item))
      .sort((a, b) => b.score - a.score);
  }, [state.genreMemory]);

  const remainingUnplayedCount = useMemo(() => {
    const allowedSet = new Set(state.allowedGenres);
    const playedSet = new Set(state.playedIds);
    const failedSet = new Set(state.failedIds);
    return state.catalog.filter(
      (song) =>
        allowedSet.has(song.genre) &&
        !playedSet.has(song.id) &&
        !failedSet.has(song.id)
    ).length;
  }, [state.catalog, state.allowedGenres, state.playedIds, state.failedIds]);

  const playableAllowedGenres = useMemo<Genre[]>(() => {
    const playedSet = new Set(state.playedIds);
    const failedSet = new Set(state.failedIds);
    const playedTrackKeySet = new Set(
      state.catalog
        .filter((s) => playedSet.has(s.id))
        .map((s) => getYouTubeTrackKey(s.youtubeId, s.startSeconds))
    );
    const genresWithUnplayed = new Set<Genre>();
    for (const song of state.catalog) {
      if (
        !playedSet.has(song.id) &&
        !failedSet.has(song.id) &&
        !playedTrackKeySet.has(
          getYouTubeTrackKey(song.youtubeId, song.startSeconds)
        )
      ) {
        genresWithUnplayed.add(song.genre);
      }
    }
    const filtered = state.allowedGenres.filter((g) =>
      genresWithUnplayed.has(g)
    );
    return filtered.length > 0 ? filtered : state.allowedGenres;
  }, [state.catalog, state.allowedGenres, state.playedIds, state.failedIds]);

  const unexploredGenres = useMemo<Genre[]>(() => {
    const playedSet = new Set(state.playedIds);
    const playedGenres = new Set<Genre>();
    for (const song of state.catalog) {
      if (playedSet.has(song.id)) {
        playedGenres.add(song.genre);
      }
    }
    return playableAllowedGenres.filter((g) => !playedGenres.has(g));
  }, [state.catalog, state.playedIds, playableAllowedGenres]);

  return {
    catalog: state.catalog,
    currentSong: state.currentSong,
    queue: state.queue,
    playedIds: state.playedIds,
    failedIds: state.failedIds,
    remainingUnplayedCount,
    targetEnergy: state.targetEnergy,
    genreTandaSize: state.genreTandaSize,
    allowedGenres: state.allowedGenres,
    playableAllowedGenres,
    unexploredGenres,
    aiPreferredGenres: state.aiPreferredGenres,
    sessionMemory,
    customSongs,
    logs: state.logs,
    catalogCount: state.catalog.length,
    genreCounts,
    addSongByUrl,
    addSongsBulk,
    updateSong,
    deleteSong,
    markFailedYoutubeIds,
    removeFailedSongs,
    queueSongNext,
    reEnableSong,
    restoreDefaultCatalog,
    importCatalogJson,
    nextSong,
    handleVideoError,
    setTargetEnergy,
    setGenreTandaSize,
    toggleGenre,
    removeFromQueue,
    playNowFromQueue,
    moveUpInQueue,
    recordGenreReaction,
    applyVibeRecommendation,
    skipToVibeRecommendation,
    resetSession,
    addLog,
  };
}
