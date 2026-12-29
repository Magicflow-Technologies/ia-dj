"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import rawSongs from "@/data/songs.json";
import { extractYouTubeId } from "@/lib/youtube";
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

const { catalog: BASE_SONGS_CATALOG, invalidSongs: INVALID_URL_SONGS } =
  RAW_SONGS.reduce<{ catalog: ResolvedSong[]; invalidSongs: Song[] }>(
    (acc, song) => {
      const youtubeId = extractYouTubeId(song.url);
      if (youtubeId) {
        acc.catalog.push({ ...song, youtubeId, isCustom: false });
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
  playNext?: boolean;
}

export interface AddSongByUrlResult {
  ok: boolean;
  error?: string;
  song?: ResolvedSong;
}

interface QueueState {
  catalog: ResolvedSong[];
  currentSong: ResolvedSong | null;
  queue: ResolvedSong[];
  playedIds: string[];
  failedIds: string[];
  targetEnergy: number;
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
      seenIds.add(obj.id);
      valid.push({
        id: obj.id,
        url: obj.url,
        youtubeId,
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
      const baseYtIds = new Set(BASE_SONGS_CATALOG.map((s) => s.youtubeId));
      const uniqueLegacy = legacyCustom
        .filter((s) => !baseYtIds.has(s.youtubeId))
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
      ({ id, url, title, artist, genre, energy, moment, isCustom }) => ({
        id,
        url,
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

function pickBestCandidate(
  candidates: ResolvedSong[],
  targetEnergy: number,
  previousSong: ResolvedSong | null
): ResolvedSong | null {
  if (candidates.length === 0) return null;

  const sorted = [...candidates].sort((a, b) => {
    const distA = Math.abs(a.energy - targetEnergy);
    const distB = Math.abs(b.energy - targetEnergy);
    if (distA !== distB) return distA - distB;

    if (previousSong) {
      const sameArtistA = a.artist === previousSong.artist ? 1 : 0;
      const sameArtistB = b.artist === previousSong.artist ? 1 : 0;
      if (sameArtistA !== sameArtistB) return sameArtistA - sameArtistB;

      const sameGenreA = a.genre === previousSong.genre ? 1 : 0;
      const sameGenreB = b.genre === previousSong.genre ? 1 : 0;
      if (sameGenreA !== sameGenreB) return sameGenreA - sameGenreB;
    }

    return a.id.localeCompare(b.id);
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
  preferredGenres: Genre[] = []
): ResolvedSong | null {
  const failedSet = new Set(failedIds);
  const allowedSet = new Set(allowedGenres);
  const playedSet = new Set(playedIds);
  const playedYoutubeSet = new Set(
    catalog
      .filter((song) => playedSet.has(song.id))
      .map((song) => song.youtubeId)
  );
  const preferredSet = new Set(
    preferredGenres.filter((g) => allowedSet.has(g))
  );

  // Regla estricta anti-repetición: NUNCA volver a elegir una canción ya reproducida en esta sesión
  const unplayed = catalog.filter(
    (song) =>
      allowedSet.has(song.genre) &&
      !failedSet.has(song.id) &&
      !excludeIds.has(song.id) &&
      !playedSet.has(song.id) &&
      !playedYoutubeSet.has(song.youtubeId)
  );

  if (unplayed.length === 0) {
    return null;
  }

  if (preferredSet.size > 0) {
    const unplayedPreferred = unplayed.filter((song) =>
      preferredSet.has(song.genre)
    );
    if (unplayedPreferred.length > 0) {
      return pickBestCandidate(unplayedPreferred, targetEnergy, previousSong);
    }
  }

  return pickBestCandidate(unplayed, targetEnergy, previousSong);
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
  preferredGenres: Genre[] = []
): ResolvedSong[] {
  const playedSet = new Set(playedIds);
  const failedSet = new Set(failedIds);
  const extraExcludeSet = new Set(extraExcludeIds);
  const playedYoutubeSet = new Set(
    catalog
      .filter((song) => playedSet.has(song.id))
      .map((song) => song.youtubeId)
  );

  const nextQueue = existingQueue.filter(
    (song) =>
      song.id !== currentSong?.id &&
      !playedSet.has(song.id) &&
      !playedYoutubeSet.has(song.youtubeId) &&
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
      preferredGenres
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
  catalog: ResolvedSong[] = BASE_SONGS_CATALOG
): QueueState {
  const currentSong = selectNextSong(
    catalog,
    new Set(),
    [],
    [],
    initialGenres,
    initialEnergy,
    null
  );

  const playedIds = currentSong ? [currentSong.id] : [];

  const queue = fillQueueToMinimum(
    catalog,
    currentSong,
    [],
    playedIds,
    [],
    initialGenres,
    initialEnergy
  );

  return {
    catalog,
    currentSong,
    queue,
    playedIds,
    failedIds: [],
    targetEnergy: initialEnergy,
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

  // Carga inicial en cliente: restaura catálogo editado/personalizado de localStorage y emite log inicial
  useEffect(() => {
    const { catalog: storedCatalog } = loadStoredCatalog();

    setState((prev) => {
      if (prev.logs.length > 0) return prev;

      const activeCatalog =
        storedCatalog && storedCatalog.length > 0
          ? storedCatalog
          : prev.catalog;

      const rebuilt =
        storedCatalog && storedCatalog.length > 0
          ? createInitialQueueState(
              prev.targetEnergy,
              prev.allowedGenres,
              activeCatalog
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

      const duplicate = state.catalog.find((s) => s.youtubeId === youtubeId);
      if (duplicate) {
        return {
          ok: false,
          error: `Esa canción ya existe en el catálogo (${duplicate.title} — ${duplicate.artist}).`,
        };
      }

      const newSong: ResolvedSong = {
        id: `custom-${Date.now()}-${youtubeId}`,
        url: cleanUrl,
        youtubeId,
        title: cleanTitle,
        artist: cleanArtist,
        genre: input.genre,
        energy: Math.max(1, Math.min(10, Math.round(input.energy))),
        moment: input.moment,
        isCustom: true,
      };

      setState((prev) => {
        if (prev.catalog.some((s) => s.youtubeId === youtubeId)) {
          return prev;
        }

        const nextCatalog = [...prev.catalog, newSong];
        saveCatalogToStorage(nextCatalog);

        const nextAllowedGenres = prev.allowedGenres.includes(newSong.genre)
          ? prev.allowedGenres
          : [...prev.allowedGenres, newSong.genre];

        let nextCurrent = prev.currentSong;
        let nextQueue = [...prev.queue];
        let nextPlayedIds = [...prev.playedIds];

        if (!nextCurrent) {
          nextCurrent = newSong;
          nextPlayedIds = [...nextPlayedIds, newSong.id];
        } else if (input.playNext) {
          nextQueue = [newSong, ...nextQueue.filter((s) => s.id !== newSong.id)];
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

      const duplicate = state.catalog.find(
        (s) => s.id !== songId && s.youtubeId === youtubeId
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

        const updated: ResolvedSong = {
          ...existing,
          url: cleanUrl,
          youtubeId,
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

        // Si cambiaron la URL por una canción distinta, la rehabilitamos (y si no está sonando, la habilitamos como pista nueva)
        const urlChanged = existing.youtubeId !== youtubeId;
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

  const restoreDefaultCatalog = useCallback(() => {
    setState((prev) => {
      saveCatalogToStorage(BASE_SONGS_CATALOG);
      const fresh = createInitialQueueState(
        prev.targetEnergy,
        [...ALL_GENRES],
        BASE_SONGS_CATALOG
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
          prev.aiPreferredGenres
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
        prev.aiPreferredGenres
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
        const matchedSong = prev.catalog.find(
          (song) => song.youtubeId === youtubeId
        );
        const failedSongId = matchedSong?.id ?? prev.currentSong?.id ?? null;
        const failedLabel = matchedSong
          ? `${matchedSong.title} (${matchedSong.artist})`
          : youtubeId;

        const nextFailedIds =
          failedSongId && !prev.failedIds.includes(failedSongId)
            ? [...prev.failedIds, failedSongId]
            : prev.failedIds;

        pendingLogs.push({
          message: `Saltando video no disponible: ${failedLabel} (Error ${errorCode}: ${reason})`,
          level: "error",
        });

        let nextPlayedIds = [...prev.playedIds];
        const playedSet = new Set(nextPlayedIds);

        const cleanedQueue = prev.queue.filter(
          (song) =>
            song.id !== failedSongId &&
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
            prev.aiPreferredGenres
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
        nextAiPreferredGenres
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
        validRecommended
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
        preferredForQueue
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

  const resetSession = useCallback(() => {
    setState((prev) => {
      const fresh = createInitialQueueState(
        prev.targetEnergy,
        prev.allowedGenres,
        prev.catalog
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
      salsa: 0,
      reggaeton: 0,
      merengue: 0,
      pop_latino: 0,
      rock_espanol: 0,
      hora_loca: 0,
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

  return {
    catalog: state.catalog,
    currentSong: state.currentSong,
    queue: state.queue,
    playedIds: state.playedIds,
    failedIds: state.failedIds,
    remainingUnplayedCount,
    targetEnergy: state.targetEnergy,
    allowedGenres: state.allowedGenres,
    aiPreferredGenres: state.aiPreferredGenres,
    sessionMemory,
    customSongs,
    logs: state.logs,
    catalogCount: state.catalog.length,
    genreCounts,
    addSongByUrl,
    updateSong,
    deleteSong,
    queueSongNext,
    restoreDefaultCatalog,
    nextSong,
    handleVideoError,
    setTargetEnergy,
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
