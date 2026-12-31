"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  ArrowUp,
  Brain,
  CheckCircle2,
  ClipboardPaste,
  Clock,
  Disc3,
  Download,
  FastForward,
  FileSpreadsheet,
  Flame,
  Link2,
  ListMusic,
  Loader2,
  Maximize2,
  Megaphone,
  MessageSquareQuote,
  Mic,
  MicOff,
  Minimize2,
  Pause,
  Pencil,
  Play,
  PlusCircle,
  Radio,
  RotateCcw,
  Save,
  ScanEye,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Square,
  Terminal,
  Trash2,
  Trophy,
  Upload,
  Users,
  Volume2,
  VolumeX,
  Waves,
  X,
} from "lucide-react";
import {
  CameraMonitor,
  type CameraMonitorHandle,
} from "@/components/CameraMonitor";
import {
  DualDeckYouTubePlayer,
  type DualDeckStatus,
} from "@/components/DualDeckYouTubePlayer";
import {
  DEFAULT_CAPTURE_SCHEDULE,
  formatScheduleMark,
  formatScheduleRange,
  normalizeCaptureSchedule,
  useDjDirector,
  type CaptureSchedule,
  type TrackStartSignal,
} from "@/hooks/useDjDirector";
import { useDjVoice } from "@/hooks/useDjVoice";
import {
  usePartyQueue,
  type GenreTandaSize,
} from "@/hooks/usePartyQueue";
import {
  triggerDjTransitionSfx,
  type TransitionHint,
  type TransitionStyle,
} from "@/lib/djSfx";
import {
  extractAllYouTubeUrls,
  extractYouTubeId,
  extractYouTubeStartSeconds,
  formatStartSeconds,
  getYouTubeTrackKey,
  parseTimeToSeconds,
  resolveSongEndSeconds,
} from "@/lib/youtube";
import {
  checkYouTubeEmbedBatch,
  type EmbedCheckResult,
} from "@/lib/youtubeEmbedCheck";
import {
  ACTIVITY_LABELS,
  AGE_GROUP_LABELS,
  ALL_GENRES,
  CHECK_STAGE_LABELS,
  DANCEFLOOR_FILL_LABELS,
  DJ_VOICE_OPTIONS,
  GENRE_LABELS,
  MOMENT_LABELS,
  type AnalyzeVibeRequest,
  type CaptureSnapshot,
  type CheckStage,
  type DjVoiceId,
  type DjVoiceProvider,
  type Genre,
  type PartyMoment,
  type ResolvedSong,
  type SystemLogLevel,
  type VibeAnalysis,
  type VoiceCaptureConfig,
} from "@/types/dj";

const DUCK_TARGET_VOLUME = 20;
const DUCK_HOLD_MS = 3000;
const DUCK_FADE_DOWN_MS = 350;
const DUCK_FADE_UP_MS = 450;
const CROSSFADE_OPTIONS_SEC = [4, 6, 8] as const;
const VOICE_COOLDOWN_OPTIONS_SEC = [15, 30, 60] as const;
const SAMPLE_PERUVIAN_LINE =
  "Oe, los que están ahí sentados con el celular... ya suelten el WhatsApp un ratito pues causa, vengan al medio.";
const TRANSITION_STYLE_OPTIONS: readonly {
  id: TransitionStyle;
  label: string;
  desc: string;
}[] = [
  { id: "clean", label: "Limpio", desc: "Solo crossfade equal-power" },
  { id: "club_sweep", label: "Club Sweep", desc: "Crossfade + sweep suave" },
  {
    id: "dj_pro",
    label: "DJ Pro",
    desc: "Adaptativo: sweep, vinyl brake en rescate e impacto en Hora Loca",
  },
] as const;
const ANNOUNCER_CONTEXT_STORAGE_KEY = "ai-dj-fiesta:announcer-context:v1";
const CAPTURE_SCHEDULE_STORAGE_KEY = "ai-dj-fiesta:capture-schedule:v1";
const VOICE_CAPTURE_CONFIG_STORAGE_KEY = "ai-dj-fiesta:voice-capture-config:v1";
const DEFAULT_VOICE_CAPTURE_CONFIG: VoiceCaptureConfig = {
  capture1: false,
  capture2: false,
  capture3: true,
};
const VOICE_CAPTURE_PRESETS: readonly {
  label: string;
  desc: string;
  config: VoiceCaptureConfig;
}[] = [
  {
    label: "Cada captura (1, 2 y 3)",
    desc: "Habla y genera frase en las 3 fotos",
    config: { capture1: true, capture2: true, capture3: true },
  },
  {
    label: "Las dos primeras (1 y 2)",
    desc: "Habla en Foto 1 y Foto 2; Foto 3 silenciosa",
    config: { capture1: true, capture2: true, capture3: false },
  },
  {
    label: "Solo la 2da foto",
    desc: "Solo genera y habla en la Foto 2",
    config: { capture1: false, capture2: true, capture3: false },
  },
  {
    label: "Solo la última (Foto 3)",
    desc: "Ahorra frases en Foto 1 y 2; habla en Veredicto",
    config: { capture1: false, capture2: false, capture3: true },
  },
  {
    label: "Ninguna (Silencio)",
    desc: "Solo analiza la pista sin generar guiones",
    config: { capture1: false, capture2: false, capture3: false },
  },
] as const;

function shouldSpeakForStage(
  stage: CheckStage,
  cfg: VoiceCaptureConfig
): boolean {
  if (stage === "capture_1") return cfg.capture1;
  if (stage === "capture_2") return cfg.capture2;
  if (stage === "verdict_3" || stage === "monitor_4_plus") return cfg.capture3;
  return true; // Lectura manual ('initial') siempre genera frase
}

function formatVoiceCaptureSummary(cfg: VoiceCaptureConfig): string {
  const active: string[] = [];
  if (cfg.capture1) active.push("Foto 1");
  if (cfg.capture2) active.push("Foto 2");
  if (cfg.capture3) active.push("Foto 3");
  if (active.length === 0) return "Ninguna (silencio)";
  if (active.length === 3) return "Foto 1, 2 y 3";
  if (active.length === 2) return `${active[0]} y ${active[1]}`;
  return `Solo ${active[0]}`;
}
const CAPTURE_SCHEDULE_PRESETS: readonly {
  label: string;
  desc: string;
  schedule: CaptureSchedule;
}[] = [
  {
    label: "Demo rápida",
    desc: "Ideal para pruebas en vivo",
    schedule: { capture1Sec: 10, capture2Sec: 25, capture3Sec: 45 },
  },
  {
    label: "Mix / Pistas cortas",
    desc: "Ideal para cortes de mix (~1:30)",
    schedule: { capture1Sec: 15, capture2Sec: 40, capture3Sec: 70 },
  },
  {
    label: "Estándar (Original)",
    desc: "Ritmo equilibrado para fiesta",
    schedule: DEFAULT_CAPTURE_SCHEDULE,
  },
  {
    label: "Canciones largas",
    desc: "Más paciencia antes del veredicto",
    schedule: { capture1Sec: 25, capture2Sec: 80, capture3Sec: 150 },
  },
] as const;
const ALL_MOMENTS: readonly PartyMoment[] = [
  "previa",
  "calentamiento",
  "fiesta",
  "hora_loca",
  "cierre",
] as const;
const ANNOUNCER_PRESETS = [
  {
    label: "Cumpleaños",
    text: "Es el cumpleaños de Carlitos, le dicen 'El Gato'. Hay torta y vino toda la familia.",
  },
  {
    label: "Aguadito",
    text: "A la 1am sale el aguadito bien caliente, el que no baila no come.",
  },
  {
    label: "Brindis",
    text: "En unos minutos hacemos brindis general en la sala, vayan preparando sus vasos.",
  },
] as const;

function formatAnalysisTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "--:--:--";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function getGenreLabelSafe(genre: string): string {
  return GENRE_LABELS[genre as Genre] ?? genre;
}

function getEnergyLabel(energy: number): string {
  if (energy <= 3) return "Previa / Chill";
  if (energy <= 5) return "Calentamiento";
  if (energy <= 8) return "Fiesta Encendida";
  return "Hora Loca / Explosivo";
}

function getLogDotColor(level: SystemLogLevel): string {
  switch (level) {
    case "success":
      return "bg-emerald-400";
    case "warning":
      return "bg-amber-400";
    case "error":
      return "bg-rose-500";
    default:
      return "bg-slate-400";
  }
}

export default function HomePage() {
  const {
    catalog,
    currentSong,
    queue,
    playedIds,
    failedIds,
    remainingUnplayedCount,
    targetEnergy,
    genreTandaSize,
    allowedGenres,
    playableAllowedGenres,
    unexploredGenres,
    aiPreferredGenres,
    sessionMemory,
    logs,
    catalogCount,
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
  } = usePartyQueue();

  const [activeTab, setActiveTab] = useState<
    "cabina" | "canciones" | "locutor" | "configuracion"
  >("cabina");
  const [captureSchedule, setCaptureSchedule] = useState<CaptureSchedule>(
    DEFAULT_CAPTURE_SCHEDULE
  );
  const [voiceCaptureConfig, setVoiceCaptureConfig] =
    useState<VoiceCaptureConfig>(DEFAULT_VOICE_CAPTURE_CONFIG);
  const [lastSpokenScript, setLastSpokenScript] = useState<{
    comment: string;
    summary: string;
    timestamp: string;
  } | null>(null);
  const [eventName, setEventName] = useState<string>("Año Nuevo 2026");
  const [announcerContext, setAnnouncerContext] = useState<string>("");
  const [isPlaying, setIsPlaying] = useState<boolean>(false);

  // Estado formulario: Agregar canción (Modo IA masivo desde Excel + Modo manual)
  const [songInputMode, setSongInputMode] = useState<"ai_bulk" | "manual">(
    "ai_bulk"
  );
  const [bulkSongsText, setBulkSongsText] = useState<string>("");
  const [isImportingBulk, setIsImportingBulk] = useState<boolean>(false);
  const [isCheckingBulkEmbeds, setIsCheckingBulkEmbeds] =
    useState<boolean>(false);
  const [bulkCheckProgress, setBulkCheckProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [bulkEmbedChecks, setBulkEmbedChecks] = useState<
    Record<string, EmbedCheckResult>
  >({});
  const [isCheckingManualUrl, setIsCheckingManualUrl] =
    useState<boolean>(false);
  const [manualUrlCheck, setManualUrlCheck] = useState<EmbedCheckResult | null>(
    null
  );
  const [isCheckingCatalog, setIsCheckingCatalog] = useState<boolean>(false);
  const [catalogCheckProgress, setCatalogCheckProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [bulkImportResult, setBulkImportResult] = useState<{
    type: "error" | "success";
    message: string;
    added?: ResolvedSong[];
    duplicates?: {
      title: string;
      artist: string;
      youtubeId: string;
      existingTitle: string;
    }[];
    duplicateInBatchCount?: number;
    truncatedCount?: number;
  } | null>(null);

  const [newSongUrl, setNewSongUrl] = useState<string>("");
  const [newSongTitle, setNewSongTitle] = useState<string>("");
  const [newSongArtist, setNewSongArtist] = useState<string>("");
  const [newSongGenre, setNewSongGenre] = useState<Genre>("cumbia");
  const [newSongEnergy, setNewSongEnergy] = useState<number>(8);
  const [newSongMoment, setNewSongMoment] = useState<PartyMoment>("fiesta");
  const [addSongFeedback, setAddSongFeedback] = useState<{
    type: "error" | "success";
    message: string;
  } | null>(null);

  // Estado edición/reemplazo inline y filtros del catálogo completo
  const [catalogSearch, setCatalogSearch] = useState<string>("");
  const [catalogGenreFilter, setCatalogGenreFilter] = useState<Genre | "all">(
    "all"
  );
  const [editingSongId, setEditingSongId] = useState<string | null>(null);
  const [editSongUrl, setEditSongUrl] = useState<string>("");
  const [editSongTitle, setEditSongTitle] = useState<string>("");
  const [editSongArtist, setEditSongArtist] = useState<string>("");
  const [editSongGenre, setEditSongGenre] = useState<Genre>("cumbia");
  const [editSongEnergy, setEditSongEnergy] = useState<number>(8);
  const [editSongMoment, setEditSongMoment] = useState<PartyMoment>("fiesta");
  const [editSongStartInput, setEditSongStartInput] = useState<string>("");
  const [editSongEndInput, setEditSongEndInput] = useState<string>("");
  const [editFeedback, setEditFeedback] = useState<string | null>(null);
  const [backupFeedback, setBackupFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);
  const backupFileInputRef = useRef<HTMLInputElement | null>(null);
  const [baseVolume, setBaseVolume] = useState<number>(85);
  const [effectiveVolume, setEffectiveVolume] = useState<number>(85);
  const [isDucking, setIsDucking] = useState<boolean>(false);
  const [isFadingOutSkip, setIsFadingOutSkip] = useState<boolean>(false);
  const [duckCountdownMs, setDuckCountdownMs] = useState<number>(0);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  // Estado Doble Deck + Transiciones DJ (Opción 1 + Opción 2)
  const [crossfadeSeconds, setCrossfadeSeconds] = useState<number>(6);
  const [transitionStyle, setTransitionStyle] =
    useState<TransitionStyle>("dj_pro");
  const [transitionHint, setTransitionHint] =
    useState<TransitionHint>("normal");
  const [deckStatus, setDeckStatus] = useState<DualDeckStatus>({
    activeDeck: "A",
    isCrossfading: false,
    crossfadeProgress: 0,
    preloadedNextId: null,
  });

  // Estado Fase 3: Voz Peruana del Locutor (Gemini TTS + Navegador $0 + Audio Ducking)
  const [voiceEnabled, setVoiceEnabled] = useState<boolean>(true);
  const [voiceProvider, setVoiceProvider] =
    useState<DjVoiceProvider>("gemini_tts");
  const [voiceId, setVoiceId] = useState<DjVoiceId>("Puck");
  const [voiceVolume, setVoiceVolume] = useState<number>(100);
  const [boothMicFx, setBoothMicFx] = useState<boolean>(true);
  const [voiceCooldownSec, setVoiceCooldownSec] = useState<number>(30);

  // Estado Fase 2 / 2.5: Cámara / Fotos de simulación + Director DJ Reactivo
  const [isCameraActive, setIsCameraActive] = useState<boolean>(false);
  const [simulatedPhotosCount, setSimulatedPhotosCount] = useState<number>(0);
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [autoApplyAi, setAutoApplyAi] = useState<boolean>(true);
  const [lastVibe, setLastVibe] = useState<VibeAnalysis | null>(null);
  const [lastCheckStage, setLastCheckStage] = useState<CheckStage>("initial");
  const [vibeError, setVibeError] = useState<string | null>(null);
  const [trackStartSignal, setTrackStartSignal] =
    useState<TrackStartSignal | null>(null);

  const cameraRef = useRef<CameraMonitorHandle | null>(null);
  const isAnalyzingRef = useRef<boolean>(false);
  const analyzeAbortRef = useRef<AbortController | null>(null);
  const fadeOutTimeoutRef = useRef<number | null>(null);
  const trackStartSeqRef = useRef<number>(0);
  const recentDjCommentsRef = useRef<string[]>([]);
  const currentSongRef = useRef(currentSong);
  currentSongRef.current = currentSong;

  const baseVolumeRef = useRef<number>(85);
  const lastNonZeroVolumeRef = useRef<number>(85);
  const effectiveVolumeRef = useRef<number>(85);
  const duckRafRef = useRef<number | null>(null);
  const duckTimeoutRef = useRef<number | null>(null);
  const duckIntervalRef = useRef<number | null>(null);

  baseVolumeRef.current = baseVolume;
  effectiveVolumeRef.current = effectiveVolume;

  const clearDuckTimers = useCallback(() => {
    if (duckRafRef.current !== null) {
      window.cancelAnimationFrame(duckRafRef.current);
      duckRafRef.current = null;
    }
    if (duckTimeoutRef.current !== null) {
      window.clearTimeout(duckTimeoutRef.current);
      duckTimeoutRef.current = null;
    }
    if (duckIntervalRef.current !== null) {
      window.clearInterval(duckIntervalRef.current);
      duckIntervalRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearDuckTimers();
    };
  }, [clearDuckTimers]);

  // Restaurar contexto personalizado del locutor y tiempos de captura desde localStorage solo en cliente
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(ANNOUNCER_CONTEXT_STORAGE_KEY);
      if (saved) {
        setAnnouncerContext(saved);
      }
      const savedSchedule = window.localStorage.getItem(
        CAPTURE_SCHEDULE_STORAGE_KEY
      );
      if (savedSchedule) {
        const parsed = JSON.parse(savedSchedule) as Partial<CaptureSchedule>;
        setCaptureSchedule(normalizeCaptureSchedule(parsed));
      }
      const savedVoiceCaps = window.localStorage.getItem(
        VOICE_CAPTURE_CONFIG_STORAGE_KEY
      );
      if (savedVoiceCaps) {
        const parsed = JSON.parse(
          savedVoiceCaps
        ) as Partial<VoiceCaptureConfig>;
        setVoiceCaptureConfig({
          capture1: Boolean(parsed.capture1),
          capture2: Boolean(parsed.capture2),
          capture3:
            typeof parsed.capture3 === "boolean" ? parsed.capture3 : true,
        });
      }
    } catch {
      // Ignorar si localStorage no está disponible
    }
  }, []);

  const handleVoiceCaptureConfigChange = useCallback(
    (next: Partial<VoiceCaptureConfig>, logLabel?: string) => {
      setVoiceCaptureConfig((prev) => {
        const updated: VoiceCaptureConfig = {
          capture1:
            typeof next.capture1 === "boolean" ? next.capture1 : prev.capture1,
          capture2:
            typeof next.capture2 === "boolean" ? next.capture2 : prev.capture2,
          capture3:
            typeof next.capture3 === "boolean" ? next.capture3 : prev.capture3,
        };
        try {
          window.localStorage.setItem(
            VOICE_CAPTURE_CONFIG_STORAGE_KEY,
            JSON.stringify(updated)
          );
        } catch {
          // Ignorar si localStorage no está disponible
        }
        const summary = formatVoiceCaptureSummary(updated);
        addLog(
          logLabel
            ? `Voz del locutor (${logLabel}): ${summary}.`
            : `Locutor configurado para hablar en: ${summary}.`,
          "info"
        );
        return updated;
      });
    },
    [addLog]
  );

  const voiceCaptureSummary = formatVoiceCaptureSummary(voiceCaptureConfig);

  const handleCaptureScheduleChange = useCallback(
    (next: Partial<CaptureSchedule>, logMessage?: string) => {
      setCaptureSchedule((prev) => {
        const normalized = normalizeCaptureSchedule({ ...prev, ...next });
        try {
          window.localStorage.setItem(
            CAPTURE_SCHEDULE_STORAGE_KEY,
            JSON.stringify(normalized)
          );
        } catch {
          // Ignorar si localStorage no está disponible
        }
        if (logMessage) {
          addLog(
            `${logMessage} (${formatScheduleRange(normalized)})`,
            "info"
          );
        }
        return normalized;
      });
    },
    [addLog]
  );

  const scheduleRangeLabel = formatScheduleRange(captureSchedule);

  const handleAnnouncerContextChange = useCallback((value: string) => {
    setAnnouncerContext(value);
    try {
      window.localStorage.setItem(ANNOUNCER_CONTEXT_STORAGE_KEY, value);
    } catch {
      // Ignorar si localStorage no está disponible
    }
  }, []);

  const extractedNewSongId = newSongUrl.trim()
    ? extractYouTubeId(newSongUrl)
    : null;
  const extractedNewSongStart = newSongUrl.trim()
    ? extractYouTubeStartSeconds(newSongUrl)
    : 0;
  const extractedEditSongId = editSongUrl.trim()
    ? extractYouTubeId(editSongUrl)
    : null;

  const bulkDetection = useMemo(() => {
    const detected = extractAllYouTubeUrls(bulkSongsText);
    const uniqueKeys = new Set<string>();
    const videoRowCounts = new Map<string, number>();
    for (const item of detected) {
      uniqueKeys.add(item.trackKey);
      videoRowCounts.set(
        item.youtubeId,
        (videoRowCounts.get(item.youtubeId) ?? 0) + 1
      );
    }
    const existingTrackKeys = new Set(
      catalog.map((s) => getYouTubeTrackKey(s.youtubeId, s.startSeconds))
    );
    let alreadyInCatalog = 0;
    const newUniqueVideoIds = new Set<string>();
    const seenNewKeys = new Set<string>();
    for (const item of detected) {
      if (existingTrackKeys.has(item.trackKey)) {
        if (!seenNewKeys.has(`existing:${item.trackKey}`)) {
          seenNewKeys.add(`existing:${item.trackKey}`);
          alreadyInCatalog += 1;
        }
      } else {
        newUniqueVideoIds.add(item.youtubeId);
      }
    }

    const allUniqueVideoIds = Array.from(videoRowCounts.keys());
    const blockedVideos: {
      youtubeId: string;
      rowsCount: number;
      result: EmbedCheckResult;
    }[] = [];
    let checkedOkVideos = 0;
    let blockedRowsCount = 0;

    for (const ytId of allUniqueVideoIds) {
      const check = bulkEmbedChecks[ytId];
      if (!check) continue;
      if (check.status === "blocked") {
        const rowsCount = videoRowCounts.get(ytId) ?? 1;
        blockedVideos.push({ youtubeId: ytId, rowsCount, result: check });
        blockedRowsCount += rowsCount;
      } else if (check.status === "ok") {
        checkedOkVideos += 1;
      }
    }

    const newUrls = Math.max(0, uniqueKeys.size - alreadyInCatalog);
    const newValidUrls = detected.filter(
      (item, idx, arr) =>
        arr.findIndex((x) => x.trackKey === item.trackKey) === idx &&
        !existingTrackKeys.has(item.trackKey) &&
        bulkEmbedChecks[item.youtubeId]?.status !== "blocked"
    ).length;

    return {
      totalUrls: detected.length,
      uniqueUrls: uniqueKeys.size,
      uniqueVideoIds: allUniqueVideoIds,
      newUniqueVideoIds: Array.from(newUniqueVideoIds),
      alreadyInCatalog,
      newUrls,
      newValidUrls,
      blockedVideos,
      blockedRowsCount,
      checkedOkVideos,
    };
  }, [bulkSongsText, catalog, bulkEmbedChecks]);

  const removeBlockedLinesFromText = useCallback(
    (sourceText: string, blockedIdSet: Set<string>): string => {
      if (blockedIdSet.size === 0) return sourceText;
      const lines = sourceText.split(/\r?\n/);
      const kept = lines.filter((line) => {
        const urls = extractAllYouTubeUrls(line);
        if (urls.length === 0) return true;
        return urls.some((u) => !blockedIdSet.has(u.youtubeId));
      });
      return kept.join("\n").trim();
    },
    []
  );

  const handleRemoveBlockedFromBulkText = useCallback(() => {
    const blockedSet = new Set(
      bulkDetection.blockedVideos.map((b) => b.youtubeId)
    );
    if (blockedSet.size === 0) return;
    const cleaned = removeBlockedLinesFromText(bulkSongsText, blockedSet);
    setBulkSongsText(cleaned);
    setBulkImportResult(null);
  }, [bulkDetection.blockedVideos, bulkSongsText, removeBlockedLinesFromText]);

  const handleVerifyBulkUrls = useCallback(async () => {
    const idsToCheck = bulkDetection.uniqueVideoIds;
    if (idsToCheck.length === 0) {
      setBulkImportResult({
        type: "error",
        message:
          "No se detectó ningún enlace válido de YouTube para verificar.",
      });
      return;
    }

    setIsCheckingBulkEmbeds(true);
    setBulkCheckProgress({ completed: 0, total: idsToCheck.length });
    setBulkImportResult(null);

    try {
      const resultsMap = await checkYouTubeEmbedBatch(idsToCheck, {
        onProgress: (completed, total, latest) => {
          setBulkCheckProgress({ completed, total });
          setBulkEmbedChecks((prev) => ({
            ...prev,
            [latest.youtubeId]: latest,
          }));
        },
      });

      const merged: Record<string, EmbedCheckResult> = {};
      resultsMap.forEach((val, key) => {
        merged[key] = val;
      });
      setBulkEmbedChecks((prev) => ({ ...prev, ...merged }));
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "No se pudo verificar los enlaces en YouTube.";
      setBulkImportResult({
        type: "error",
        message: msg,
      });
    } finally {
      setIsCheckingBulkEmbeds(false);
      setBulkCheckProgress(null);
    }
  }, [bulkDetection.uniqueVideoIds]);

  const handleVerifyManualUrl = useCallback(async () => {
    if (!extractedNewSongId) return;
    setIsCheckingManualUrl(true);
    setManualUrlCheck(null);
    try {
      const map = await checkYouTubeEmbedBatch([extractedNewSongId], {
        forceRecheck: true,
      });
      const res = map.get(extractedNewSongId) ?? null;
      setManualUrlCheck(res);
    } finally {
      setIsCheckingManualUrl(false);
    }
  }, [extractedNewSongId]);

  const handleVerifyCatalogUrls = useCallback(async () => {
    const uniqueIds = Array.from(new Set(catalog.map((s) => s.youtubeId)));
    if (uniqueIds.length === 0) return;

    setIsCheckingCatalog(true);
    setCatalogCheckProgress({ completed: 0, total: uniqueIds.length });
    setBackupFeedback(null);

    try {
      const resultsMap = await checkYouTubeEmbedBatch(uniqueIds, {
        onProgress: (completed, total) => {
          setCatalogCheckProgress({ completed, total });
        },
      });

      const blockedIds: string[] = [];
      const okIds: string[] = [];
      resultsMap.forEach((res, ytId) => {
        if (res.status === "blocked") blockedIds.push(ytId);
        else if (res.status === "ok") okIds.push(ytId);
      });

      markFailedYoutubeIds(blockedIds, okIds);
      const affectedSongsCount = catalog.filter((s) =>
        blockedIds.includes(s.youtubeId)
      ).length;

      setBackupFeedback({
        type: blockedIds.length > 0 ? "error" : "success",
        message:
          blockedIds.length > 0
            ? `Verificación lista: se detectaron ${blockedIds.length} video(s) bloqueados (${affectedSongsCount} pista(s) afectadas). Revisa las etiquetas rojas abajo.`
            : `¡Todo limpio! Los ${uniqueIds.length} video(s) únicos del catálogo permiten reproducción incrustada.`,
      });
    } catch {
      setBackupFeedback({
        type: "error",
        message: "No se pudo completar la verificación del catálogo en YouTube.",
      });
    } finally {
      setIsCheckingCatalog(false);
      setCatalogCheckProgress(null);
    }
  }, [catalog, markFailedYoutubeIds]);

  const handleBulkImportWithAi = useCallback(
    async (options?: { skipBlocked?: boolean }) => {
      const trimmed = bulkSongsText.trim();
      if (!trimmed) {
        setBulkImportResult({
          type: "error",
          message:
            "Pega primero tu lista de enlaces y géneros desde Excel o texto.",
        });
        return;
      }

      if (bulkDetection.uniqueUrls === 0) {
        setBulkImportResult({
          type: "error",
          message:
            "No se detectó ningún enlace válido de YouTube, YouTube Music o youtu.be en el texto.",
        });
        return;
      }

      if (bulkDetection.newUrls === 0) {
        setBulkImportResult({
          type: "error",
          message: `Las ${bulkDetection.uniqueUrls} URL(s) detectadas ya están registradas en el catálogo.`,
        });
        return;
      }

      // Paso 1: Validar en YouTube si alguno de los enlaces nuevos está bloqueado antes de guardar
      setIsCheckingBulkEmbeds(true);
      setBulkImportResult(null);

      let checkResultsMap: Map<string, EmbedCheckResult>;
      try {
        const idsToVerify = bulkDetection.newUniqueVideoIds;
        setBulkCheckProgress({ completed: 0, total: idsToVerify.length });
        checkResultsMap = await checkYouTubeEmbedBatch(idsToVerify, {
          onProgress: (completed, total, latest) => {
            setBulkCheckProgress({ completed, total });
            setBulkEmbedChecks((prev) => ({
              ...prev,
              [latest.youtubeId]: latest,
            }));
          },
        });
        const merged: Record<string, EmbedCheckResult> = {};
        checkResultsMap.forEach((val, key) => {
          merged[key] = val;
        });
        setBulkEmbedChecks((prev) => ({ ...prev, ...merged }));
      } catch {
        checkResultsMap = new Map();
      } finally {
        setIsCheckingBulkEmbeds(false);
        setBulkCheckProgress(null);
      }

      const blockedSet = new Set<string>();
      checkResultsMap.forEach((res, ytId) => {
        if (res.status === "blocked") {
          blockedSet.add(ytId);
        }
      });

      if (blockedSet.size > 0 && !options?.skipBlocked) {
        const validNewRemaining = extractAllYouTubeUrls(trimmed).filter(
          (item) => !blockedSet.has(item.youtubeId)
        ).length;
        setBulkImportResult({
          type: "error",
          message:
            validNewRemaining > 0
              ? `Se detectaron ${blockedSet.size} video(s) bloqueados por YouTube antes de guardar. Quítalos o pulsa "Registrar solo las válidas".`
              : `Todos los enlaces nuevos pegados (${blockedSet.size} video(s)) están bloqueados por YouTube para inserción externa. No se guardó nada.`,
        });
        return;
      }

      const textToSend =
        blockedSet.size > 0
          ? removeBlockedLinesFromText(trimmed, blockedSet)
          : trimmed;

      if (!textToSend || extractAllYouTubeUrls(textToSend).length === 0) {
        setBulkImportResult({
          type: "error",
          message:
            "No quedaron enlaces válidos después de descartar los bloqueados por YouTube.",
        });
        return;
      }

      // Paso 2: Enviar solo los enlaces válidos a Gemini y guardar en el catálogo
      setIsImportingBulk(true);
      setBulkImportResult(null);

      try {
        const response = await fetch("/api/import-songs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rawText: textToSend }),
        });

        const data = (await response.json()) as {
          songs?: {
            url: string;
            youtubeId: string;
            title: string;
            artist: string;
            genre: Genre;
            energy: number;
            moment: PartyMoment;
          }[];
          stats?: {
            detectedUrls: number;
            parsedCount: number;
            duplicateInBatchCount: number;
            truncatedCount: number;
          };
          error?: string;
        };

        if (!response.ok || !Array.isArray(data.songs)) {
          throw new Error(
            data.error ||
              `Error HTTP ${response.status} al procesar la lista con IA.`
          );
        }

        const bulkRes = addSongsBulk(
          data.songs.map((s) => ({
            url: s.url,
            title: s.title,
            artist: s.artist,
            genre: s.genre,
            energy: s.energy,
            moment: s.moment,
          }))
        );

        const dupBatch = data.stats?.duplicateInBatchCount ?? 0;
        const truncated = data.stats?.truncatedCount ?? 0;

        if (bulkRes.added.length === 0) {
          setBulkImportResult({
            type: "error",
            message:
              bulkRes.duplicates.length > 0
                ? `Todas las canciones válidas detectadas (${bulkRes.duplicates.length}) ya existían en el catálogo.`
                : "No se pudo registrar ninguna canción nueva.",
            duplicates: bulkRes.duplicates,
            duplicateInBatchCount: dupBatch,
            truncatedCount: truncated,
          });
          return;
        }

        const parts: string[] = [
          `${bulkRes.added.length} canción(es) verificada(s) y registrada(s) por la IA`,
        ];
        if (blockedSet.size > 0) {
          parts.push(`${blockedSet.size} video(s) bloqueado(s) omitido(s)`);
        }
        if (bulkRes.duplicates.length > 0) {
          parts.push(`${bulkRes.duplicates.length} ya existían`);
        }
        if (dupBatch > 0) {
          parts.push(`${dupBatch} repetida(s) en el pegado`);
        }
        if (truncated > 0) {
          parts.push(`${truncated} omitidas por límite de lote`);
        }

        setBulkImportResult({
          type: "success",
          message: `${parts.join(" • ")}.`,
          added: bulkRes.added,
          duplicates: bulkRes.duplicates,
          duplicateInBatchCount: dupBatch,
          truncatedCount: truncated,
        });
        setBulkSongsText("");
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Error inesperado al registrar canciones con IA.";
        setBulkImportResult({
          type: "error",
          message: msg,
        });
        addLog(`Error importación IA: ${msg}`, "error");
      } finally {
        setIsImportingBulk(false);
      }
    },
    [
      bulkSongsText,
      bulkDetection,
      removeBlockedLinesFromText,
      addSongsBulk,
      addLog,
    ]
  );

  const startEditingSong = useCallback(
    (song: ResolvedSong) => {
      setEditingSongId(song.id);
      setEditSongUrl(song.url);
      setEditSongTitle(song.title);
      setEditSongArtist(song.artist);
      setEditSongGenre(song.genre);
      setEditSongEnergy(song.energy);
      setEditSongMoment(song.moment);
      setEditSongStartInput(formatStartSeconds(song.startSeconds));
      const effectiveEnd = resolveSongEndSeconds(song, catalog);
      setEditSongEndInput(
        effectiveEnd !== null ? formatStartSeconds(effectiveEnd) : ""
      );
      setEditFeedback(null);
    },
    [catalog]
  );

  const cancelEditingSong = useCallback(() => {
    setEditingSongId(null);
    setEditFeedback(null);
  }, []);

  const saveEditingSong = useCallback(() => {
    if (!editingSongId) return;

    const trimmedStart = editSongStartInput.trim();
    let parsedStartSeconds = 0;
    if (trimmedStart.length > 0) {
      const parsedStart = parseTimeToSeconds(trimmedStart);
      if (parsedStart === null || parsedStart < 0) {
        setEditFeedback(
          "El tiempo de inicio no es válido. Usa formato mm:ss o segundos (ej. 1:42 o 102)."
        );
        return;
      }
      parsedStartSeconds = parsedStart;
    }

    const trimmedEnd = editSongEndInput.trim();
    let parsedEndSeconds: number | undefined;
    if (trimmedEnd.length > 0) {
      const parsed = parseTimeToSeconds(trimmedEnd);
      if (parsed === null || parsed <= parsedStartSeconds) {
        setEditFeedback(
          `El tiempo de fin debe ser mayor al inicio (${formatStartSeconds(parsedStartSeconds)}), por ejemplo 3:15 o 195.`
        );
        return;
      }
      parsedEndSeconds = parsed;
    }

    const res = updateSong(editingSongId, {
      url: editSongUrl,
      title: editSongTitle,
      artist: editSongArtist,
      genre: editSongGenre,
      energy: editSongEnergy,
      moment: editSongMoment,
      startSeconds: parsedStartSeconds,
      endSeconds: parsedEndSeconds,
    });
    if (!res.ok) {
      setEditFeedback(res.error ?? "No se pudo guardar el reemplazo.");
      return;
    }
    setEditingSongId(null);
    setEditFeedback(null);
  }, [
    editingSongId,
    updateSong,
    editSongUrl,
    editSongTitle,
    editSongArtist,
    editSongGenre,
    editSongEnergy,
    editSongMoment,
    editSongStartInput,
    editSongEndInput,
  ]);

  const handleExportCatalogJson = useCallback(() => {
    try {
      const exportData = catalog.map((song) => {
        const effectiveEnd = resolveSongEndSeconds(song, catalog);
        return {
          id: song.id,
          url: song.url,
          startSeconds: song.startSeconds,
          ...(effectiveEnd !== null ? { endSeconds: effectiveEnd } : {}),
          title: song.title,
          artist: song.artist,
          genre: song.genre,
          energy: song.energy,
          moment: song.moment,
          isCustom: Boolean(song.isCustom),
        };
      });
      const blob = new Blob([JSON.stringify(exportData, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const today = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `ai-dj-catalogo-${today}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setBackupFeedback({
        type: "success",
        message: `Respaldo exportado (${exportData.length} canciones). Cárgalo en tu otra PC con "Cargar JSON".`,
      });
    } catch {
      setBackupFeedback({
        type: "error",
        message: "No se pudo generar el archivo de respaldo JSON.",
      });
    }
  }, [catalog]);

  const handleImportCatalogFile = useCallback(
    async (file: File | null) => {
      if (!file) return;
      try {
        const text = await file.text();
        const res = importCatalogJson(text);
        if (!res.ok) {
          setBackupFeedback({
            type: "error",
            message: res.error ?? "No se pudo cargar el respaldo JSON.",
          });
          return;
        }
        cancelEditingSong();
        setBackupFeedback({
          type: "success",
          message: `¡Respaldo cargado! ${res.count} canciones restauradas en esta máquina.`,
        });
      } catch {
        setBackupFeedback({
          type: "error",
          message: "Error leyendo el archivo JSON seleccionado.",
        });
      }
    },
    [importCatalogJson, cancelEditingSong]
  );

  const currentEffectiveEndSeconds = useMemo(
    () => (currentSong ? resolveSongEndSeconds(currentSong, catalog) : null),
    [currentSong, catalog]
  );

  const filteredCatalog = catalog.filter((song) => {
    if (catalogGenreFilter !== "all" && song.genre !== catalogGenreFilter) {
      return false;
    }
    const q = catalogSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      song.title.toLowerCase().includes(q) ||
      song.artist.toLowerCase().includes(q) ||
      song.url.toLowerCase().includes(q) ||
      song.youtubeId.toLowerCase().includes(q)
    );
  });

  const handleAddSongSubmit = useCallback(
    (playNext: boolean) => {
      const res = addSongByUrl({
        url: newSongUrl,
        title: newSongTitle,
        artist: newSongArtist,
        genre: newSongGenre,
        energy: newSongEnergy,
        moment: newSongMoment,
        playNext,
      });

      if (!res.ok) {
        setAddSongFeedback({
          type: "error",
          message: res.error ?? "No se pudo agregar la canción.",
        });
        return;
      }

      setAddSongFeedback({
        type: "success",
        message: playNext
          ? `¡Agregada como siguiente en cola: ${res.song?.title}!`
          : `¡Agregada al catálogo: ${res.song?.title}!`,
      });
      setNewSongUrl("");
      setNewSongTitle("");
      setNewSongArtist("");
    },
    [
      addSongByUrl,
      newSongUrl,
      newSongTitle,
      newSongArtist,
      newSongGenre,
      newSongEnergy,
      newSongMoment,
    ]
  );

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreenChange);
    };
  }, []);

  const animateVolume = useCallback(
    (from: number, to: number, durationMs: number, onComplete?: () => void) => {
      if (duckRafRef.current !== null) {
        window.cancelAnimationFrame(duckRafRef.current);
        duckRafRef.current = null;
      }

      const startTime = performance.now();

      const step = (now: number) => {
        const elapsed = now - startTime;
        const progress = Math.min(1, elapsed / durationMs);
        // Ease in-out quad
        const eased =
          progress < 0.5
            ? 2 * progress * progress
            : 1 - Math.pow(-2 * progress + 2, 2) / 2;

        const nextVal = Math.round(from + (to - from) * eased);
        setEffectiveVolume(nextVal);

        if (progress < 1) {
          duckRafRef.current = window.requestAnimationFrame(step);
        } else {
          duckRafRef.current = null;
          onComplete?.();
        }
      };

      duckRafRef.current = window.requestAnimationFrame(step);
    },
    []
  );

  const handleVolumeChange = useCallback(
    (nextVol: number) => {
      const clamped = Math.max(0, Math.min(100, Math.round(nextVol)));
      setBaseVolume(clamped);
      if (clamped > 0) {
        lastNonZeroVolumeRef.current = clamped;
      }
      if (!isDucking && !isFadingOutSkip) {
        setEffectiveVolume(clamped);
      }
    },
    [isDucking, isFadingOutSkip]
  );

  const handleToggleMute = useCallback(() => {
    if (baseVolume > 0) {
      lastNonZeroVolumeRef.current = baseVolume;
      handleVolumeChange(0);
      addLog("Audio silenciado (0%)", "info");
    } else {
      const restored = lastNonZeroVolumeRef.current || 80;
      handleVolumeChange(restored);
      addLog(`Audio restaurado (${restored}%)`, "info");
    }
  }, [baseVolume, handleVolumeChange, addLog]);

  const handleTestDucking = useCallback(() => {
    if (isDucking || isFadingOutSkip) return;

    clearDuckTimers();
    const startVol = effectiveVolumeRef.current;
    const duckVol = Math.min(DUCK_TARGET_VOLUME, startVol);

    setIsDucking(true);
    setDuckCountdownMs(DUCK_HOLD_MS);
    addLog(
      `Probando Audio Ducking: bajando suavemente al ${duckVol}% por 3s`,
      "success"
    );

    animateVolume(startVol, duckVol, DUCK_FADE_DOWN_MS, () => {
      const holdStartedAt = performance.now();

      duckIntervalRef.current = window.setInterval(() => {
        const remaining = Math.max(
          0,
          DUCK_HOLD_MS - (performance.now() - holdStartedAt)
        );
        setDuckCountdownMs(remaining);
      }, 100);

      duckTimeoutRef.current = window.setTimeout(() => {
        if (duckIntervalRef.current !== null) {
          window.clearInterval(duckIntervalRef.current);
          duckIntervalRef.current = null;
        }
        setDuckCountdownMs(0);

        const restoreTarget = baseVolumeRef.current;
        animateVolume(duckVol, restoreTarget, DUCK_FADE_UP_MS, () => {
          setIsDucking(false);
          addLog(
            `Audio Ducking finalizado: volumen restaurado al ${restoreTarget}%`,
            "info"
          );
        });
      }, DUCK_HOLD_MS);
    });
  }, [isDucking, isFadingOutSkip, clearDuckTimers, animateVolume, addLog]);

  // Audio Ducking automático disparado por la Voz del Locutor (Fase 3)
  const handleVoiceDuckStart = useCallback(() => {
    clearDuckTimers();
    const startVol = effectiveVolumeRef.current;
    const duckVol = Math.min(DUCK_TARGET_VOLUME, startVol);
    setIsDucking(true);
    setDuckCountdownMs(0);
    animateVolume(startVol, duckVol, 300);
  }, [clearDuckTimers, animateVolume]);

  const handleVoiceDuckEnd = useCallback(() => {
    clearDuckTimers();
    const startVol = effectiveVolumeRef.current;
    const restoreTarget = baseVolumeRef.current;
    animateVolume(startVol, restoreTarget, DUCK_FADE_UP_MS, () => {
      setIsDucking(false);
    });
  }, [clearDuckTimers, animateVolume]);

  const {
    isSpeaking: isVoiceSpeaking,
    isLoadingAudio: isVoiceLoading,
    currentSpokenText,
    lastEngineUsed: lastVoiceEngine,
    speak: speakDjLine,
    stopSpeaking: stopDjVoice,
  } = useDjVoice({
    enabled: voiceEnabled,
    provider: voiceProvider,
    voiceId,
    voiceVolume,
    boothMicFx,
    cooldownSeconds: voiceCooldownSec,
    onDuckStart: handleVoiceDuckStart,
    onDuckEnd: handleVoiceDuckEnd,
    onLog: addLog,
  });

  const handleTogglePlay = useCallback(() => {
    const next = !isPlaying;
    setIsPlaying(next);
    addLog(next ? "Reproducción iniciada" : "Reproducción en pausa", "info");
  }, [isPlaying, addLog]);

  const handleSkipNext = useCallback(() => {
    const nextCandidate = queue[0];
    const hint: TransitionHint =
      nextCandidate?.genre === "hora_loca" || (nextCandidate?.energy ?? 0) >= 9
        ? "hora_loca"
        : "normal";
    setTransitionHint(hint);
    nextSong("manual");
    setIsPlaying(Boolean(nextCandidate) || remainingUnplayedCount > 0);
  }, [queue, remainingUnplayedCount, nextSong]);

  const handleTrackEnded = useCallback(() => {
    const nextCandidate = queue[0];
    const hint: TransitionHint =
      nextCandidate?.genre === "hora_loca" || (nextCandidate?.energy ?? 0) >= 9
        ? "hora_loca"
        : "normal";
    setTransitionHint(hint);
    nextSong("ended");
    setIsPlaying(Boolean(nextCandidate) || remainingUnplayedCount > 0);
  }, [queue, remainingUnplayedCount, nextSong]);

  const handlePlayNowFromQueue = useCallback(
    (songId: string) => {
      const target = queue.find((s) => s.id === songId);
      const hint: TransitionHint =
        target?.genre === "hora_loca" || (target?.energy ?? 0) >= 9
          ? "hora_loca"
          : "normal";
      setTransitionHint(hint);
      playNowFromQueue(songId);
      setIsPlaying(true);
    },
    [queue, playNowFromQueue]
  );

  const handleToggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      addLog("El navegador bloqueó el modo pantalla completa.", "warning");
    }
  }, [addLog]);

  const handlePlayerReady = useCallback(() => {
    addLog(
      "Doble Deck de YouTube listo (Deck A + Deck B con Crossfade Equal-Power).",
      "success"
    );
  }, [addLog]);

  const handlePlayerStateSync = useCallback((playing: boolean) => {
    setIsPlaying(playing);
  }, []);

  const handleTrackStarted = useCallback((trackKeyOrYoutubeId: string) => {
    const active = currentSongRef.current;
    if (!active) return;
    const activeKey = getYouTubeTrackKey(active.youtubeId, active.startSeconds);
    if (
      trackKeyOrYoutubeId !== activeKey &&
      trackKeyOrYoutubeId !== active.youtubeId
    ) {
      return;
    }
    trackStartSeqRef.current += 1;
    setTrackStartSignal({
      songId: active.id,
      youtubeId: active.youtubeId,
      seq: trackStartSeqRef.current,
    });
  }, []);

  const handleCameraActiveChange = useCallback(
    (active: boolean) => {
      setIsCameraActive(active);
      if (active) {
        setVibeError(null);
        addLog("Cámara web activada para lectura de ambiente.", "success");
      } else {
        addLog("Cámara web desactivada.", "info");
      }
    },
    [addLog]
  );

  const handleSimulatedCountChange = useCallback((count: number) => {
    setSimulatedPhotosCount(count);
  }, []);

  const handleCameraError = useCallback(
    (msg: string) => {
      addLog(`Error de cámara: ${msg}`, "error");
    },
    [addLog]
  );

  const runVibeAnalysis = useCallback(
    async (options: {
      imageBase64: string;
      source: "camera" | "photo";
      sourceName?: string;
      checkStage?: CheckStage;
      captureNumber?: number;
      captureHistory?: CaptureSnapshot[];
      previousAnalysis?: VibeAnalysis | null;
      applyToQueue?: boolean;
      generateDjComment?: boolean;
    }): Promise<VibeAnalysis | null> => {
      if (isAnalyzingRef.current) return null;

      const stageToSend: CheckStage = options.checkStage ?? "initial";
      const captureNumberToSend = options.captureNumber ?? 1;
      const shouldGenComment =
        options.generateDjComment ??
        shouldSpeakForStage(stageToSend, voiceCaptureConfig);
      isAnalyzingRef.current = true;
      setIsAnalyzing(true);
      setVibeError(null);

      if (options.source === "photo") {
        addLog(
          `Simulación (${CHECK_STAGE_LABELS[stageToSend]}): enviando "${options.sourceName ?? "imagen"}" a Gemini...`,
          "info"
        );
      }

      analyzeAbortRef.current?.abort();
      const controller = new AbortController();
      analyzeAbortRef.current = controller;

      const payload: AnalyzeVibeRequest = {
        imageBase64: options.imageBase64,
        eventContext: eventName.trim() || "Fiesta latina en casa",
        announcerContext: announcerContext.trim(),
        recentDjComments: recentDjCommentsRef.current,
        generateDjComment: shouldGenComment,
        currentSong: currentSong
          ? {
              title: currentSong.title,
              artist: currentSong.artist,
              genre: currentSong.genre,
              energy: currentSong.energy,
            }
          : null,
        allowedGenres: [...playableAllowedGenres],
        unexploredGenres: [...unexploredGenres],
        previousAnalysis: options.previousAnalysis ?? null,
        captureHistory: options.captureHistory ?? [],
        sessionMemory,
        checkStage: stageToSend,
        captureNumber: captureNumberToSend,
      };

      try {
        const response = await fetch("/api/analyze-vibe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });

        const data = (await response.json()) as
          | VibeAnalysis
          | { error?: string };

        if (!response.ok) {
          const errMsg =
            "error" in data && data.error
              ? data.error
              : `Error HTTP ${response.status} al analizar ambiente.`;
          throw new Error(errMsg);
        }

        const analysis = data as VibeAnalysis;
        setLastVibe(analysis);
        setLastCheckStage(stageToSend);

        if (analysis.djComment.trim()) {
          const cleanComment = analysis.djComment.trim();
          recentDjCommentsRef.current = [
            ...recentDjCommentsRef.current,
            cleanComment,
          ].slice(-6);
          setLastSpokenScript({
            comment: cleanComment,
            summary: analysis.vibeSummary,
            timestamp: analysis.timestamp,
          });
        }

        // Registrar reacción en la Memoria Temporal de Sesión para el género actual
        if (currentSong) {
          recordGenreReaction(currentSong.genre, analysis);
        }

        const recGenresText = analysis.recommendedGenres
          .map(getGenreLabelSafe)
          .join(", ");
        const prefix =
          options.source === "photo"
            ? "Gemini (Foto prueba)"
            : "Gemini 3.5 Flash Lite";

        addLog(
          `${prefix} [${CHECK_STAGE_LABELS[stageToSend]}]: ${analysis.dancingCouples} pareja(s) • ${analysis.dancingCount}/${analysis.peopleCount} bailando (${DANCEFLOOR_FILL_LABELS[analysis.dancefloorFill]}) • E${analysis.detectedEnergy}→E${analysis.recommendedEnergy} • ${recGenresText}`,
          "info"
        );

        const shouldApply = options.applyToQueue ?? autoApplyAi;
        if (shouldApply) {
          applyVibeRecommendation(analysis);
        }

        return analysis;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return null;
        }
        const message =
          err instanceof Error
            ? err.message
            : "Error inesperado al consultar Gemini.";
        setVibeError(message);
        addLog(`Error IA: ${message}`, "error");
        return null;
      } finally {
        isAnalyzingRef.current = false;
        setIsAnalyzing(false);
      }
    },
    [
      eventName,
      announcerContext,
      voiceCaptureConfig,
      currentSong,
      playableAllowedGenres,
      unexploredGenres,
      sessionMemory,
      autoApplyAi,
      recordGenreReaction,
      applyVibeRecommendation,
      addLog,
    ]
  );

  const analyzeVibeNow = useCallback(async () => {
    if (isAnalyzingRef.current) return;

    const frame = cameraRef.current?.captureActiveFrame(false);
    if (!frame) {
      const msg =
        "Enciende la cámara o sube una foto de prueba antes de analizar.";
      setVibeError(msg);
      addLog(msg, "warning");
      return;
    }

    const analysis = await runVibeAnalysis({
      imageBase64: frame.imageBase64,
      source: frame.source,
      sourceName: frame.sourceName,
      checkStage: "initial",
      previousAnalysis: lastVibe,
    });

    if (analysis && voiceEnabled) {
      void speakDjLine(analysis.djComment, {
        energyHint: analysis.recommendedEnergy,
      });
    }
  }, [runVibeAnalysis, lastVibe, voiceEnabled, speakDjLine, addLog]);

  const handleSimulatedPhotoCaptured = useCallback(
    (imageBase64: string, fileName: string) => {
      void runVibeAnalysis({
        imageBase64,
        source: "photo",
        sourceName: fileName,
        checkStage: "initial",
        previousAnalysis: null,
      }).then((analysis) => {
        if (analysis && voiceEnabled) {
          void speakDjLine(analysis.djComment, {
            energyHint: analysis.recommendedEnergy,
          });
        }
      });
    },
    [runVibeAnalysis, voiceEnabled, speakDjLine]
  );

  // Veredicto 3/3 -> mantener pista: actualiza cola y suelta frase del locutor si Foto 3 está activa
  const handleKeepPlayingWithVoice = useCallback(
    (analysis: VibeAnalysis) => {
      applyVibeRecommendation(analysis);
      if (
        voiceEnabled &&
        voiceCaptureConfig.capture3 &&
        analysis.djComment.trim()
      ) {
        void speakDjLine(analysis.djComment, {
          force: true,
          energyHint: analysis.recommendedEnergy,
        });
      }
    },
    [
      applyVibeRecommendation,
      voiceEnabled,
      voiceCaptureConfig.capture3,
      speakDjLine,
    ]
  );

  // Cambio reactivo del DJ (skip_now): Doble Deck con Vinyl Brake + Crossfade + Voz del Locutor
  const handleFadeOutAndSkip = useCallback(
    (analysis: VibeAnalysis): Promise<void> => {
      return new Promise<void>((resolve) => {
        clearDuckTimers();
        if (fadeOutTimeoutRef.current !== null) {
          window.clearTimeout(fadeOutTimeoutRef.current);
          fadeOutTimeoutRef.current = null;
        }

        setIsDucking(false);
        setIsFadingOutSkip(true);
        setTransitionHint("skip_now");

        // Dispara el cambio inmediato en el Deck entrante; DualDeckYouTubePlayer mantiene sonando
        // el Deck saliente mientras el nuevo hace buffering y luego ejecuta Vinyl Brake + Crossfade 2.2s
        skipToVibeRecommendation(analysis);
        setIsPlaying(true);

        // El locutor anuncia el cambio de ritmo encima de la transición solo si Foto 3 está activa
        if (
          voiceEnabled &&
          voiceCaptureConfig.capture3 &&
          analysis.djComment.trim()
        ) {
          void speakDjLine(analysis.djComment, {
            force: true,
            energyHint: analysis.recommendedEnergy,
          });
        }

        fadeOutTimeoutRef.current = window.setTimeout(() => {
          fadeOutTimeoutRef.current = null;
          setIsFadingOutSkip(false);
          resolve();
        }, 2500);
      });
    },
    [
      clearDuckTimers,
      skipToVibeRecommendation,
      voiceEnabled,
      voiceCaptureConfig.capture3,
      speakDjLine,
    ]
  );

  const handleDirectorStageAnalysis = useCallback(
    async (params: {
      checkStage: CheckStage;
      captureNumber: number;
      captureHistory: CaptureSnapshot[];
    }): Promise<VibeAnalysis | null> => {
      const frame = cameraRef.current?.captureActiveFrame(true);
      if (!frame) {
        addLog(
          "Director DJ: sin cámara ni fotos de prueba activas para evaluar.",
          "warning"
        );
        return null;
      }

      const willSpeakOnThisStage = shouldSpeakForStage(
        params.checkStage,
        voiceCaptureConfig
      );

      const analysis = await runVibeAnalysis({
        imageBase64: frame.imageBase64,
        source: frame.source,
        sourceName: frame.sourceName,
        checkStage: params.checkStage,
        captureNumber: params.captureNumber,
        captureHistory: params.captureHistory,
        generateDjComment: willSpeakOnThisStage,
        // En verdict_3 el Director decide si aplica cola (keep_playing) o hace fade-out+skip (skip_now)
        applyToQueue: params.checkStage !== "verdict_3",
      });

      // Para Foto 1/3 y Foto 2/3, si el usuario activó el locutor en esa captura, hablar al instante
      if (
        analysis &&
        willSpeakOnThisStage &&
        voiceEnabled &&
        analysis.djComment.trim() &&
        (params.checkStage === "capture_1" || params.checkStage === "capture_2")
      ) {
        void speakDjLine(analysis.djComment, {
          force: true,
          energyHint: analysis.recommendedEnergy,
        });
      }

      return analysis;
    },
    [runVibeAnalysis, voiceCaptureConfig, voiceEnabled, speakDjLine, addLog]
  );

  const hasVisualSource = isCameraActive || simulatedPhotosCount > 0;

  const {
    stage: directorStage,
    statusLabel: directorStatusLabel,
    captureHistory: directorCaptureHistory,
    verdictReason: directorVerdictReason,
    canFastForward: canFastForwardDirector,
    triggerStageNow: triggerDirectorStageNow,
  } = useDjDirector({
    currentSong,
    trackStartSignal,
    isPlaying,
    autoDjEnabled: autoApplyAi,
    hasVisualSource,
    captureSchedule,
    onRunStageAnalysis: handleDirectorStageAnalysis,
    onKeepPlayingDecision: handleKeepPlayingWithVoice,
    onFadeOutAndSkip: handleFadeOutAndSkip,
    onLog: addLog,
  });

  // Limpiar peticiones y timers de fade-out al desmontar
  useEffect(() => {
    return () => {
      analyzeAbortRef.current?.abort();
      if (fadeOutTimeoutRef.current !== null) {
        window.clearTimeout(fadeOutTimeoutRef.current);
        fadeOutTimeoutRef.current = null;
      }
    };
  }, []);

  const displayedVolume =
    isDucking || isFadingOutSkip ? effectiveVolume : baseVolume;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-50 flex flex-col">
      {/* Barra superior de cabina */}
      <header className="sticky top-0 z-20 border-b border-slate-800/80 bg-slate-950/90 backdrop-blur-md">
        <div className="mx-auto flex w-full max-w-[1600px] items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400">
              <Disc3
                className={`h-5 w-5 ${isPlaying ? "animate-spin" : ""}`}
                style={{ animationDuration: "4s" }}
              />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <h1 className="text-lg font-bold tracking-tight text-white sm:text-xl truncate">
                  AI DJ FIESTA
                </h1>
                <span className="hidden sm:inline-flex items-center rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                  Fase 3 • Voz DJ
                </span>
              </div>
              <p className="text-xs text-slate-400 truncate">
                {eventName.trim() || "Fiesta sin nombre"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {/* Estado en vivo */}
            <div
              className={`flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${
                isVoiceSpeaking
                  ? "border-amber-400/60 bg-amber-500/20 text-amber-200"
                  : isDucking
                  ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                  : isPlaying
                  ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                  : "border-slate-700 bg-slate-900 text-slate-300"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  isVoiceSpeaking
                    ? "bg-amber-300 animate-ping"
                    : isDucking
                    ? "bg-amber-400 animate-pulse"
                    : isPlaying
                    ? "bg-emerald-400 animate-pulse"
                    : "bg-slate-500"
                }`}
              />
              <span>
                {isVoiceSpeaking
                  ? "LOCUTOR AL AIRE"
                  : isDucking
                  ? "DUCKING"
                  : isPlaying
                  ? "EN VIVO"
                  : "EN PAUSA"}
              </span>
            </div>

            {/* Contadores rápidos */}
            <div className="hidden md:flex items-center gap-3 rounded-full border border-slate-800 bg-slate-900/90 px-3.5 py-1 text-xs text-slate-300">
              <span>
                Sonadas:{" "}
                <strong className="text-white tabular-nums">
                  {playedIds.length}/{catalogCount}
                </strong>
              </span>
              {failedIds.length > 0 && (
                <span className="text-rose-400">
                  Omitidas:{" "}
                  <strong className="tabular-nums">{failedIds.length}</strong>
                </span>
              )}
            </div>

            <button
              type="button"
              onClick={resetSession}
              title="Reiniciar historial de sesión"
              className="inline-flex items-center justify-center rounded-lg border border-slate-800 bg-slate-900 p-2 text-slate-300 transition hover:border-slate-700 hover:bg-slate-800 hover:text-white"
            >
              <RotateCcw className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={handleToggleFullscreen}
              title={
                isFullscreen
                  ? "Salir de pantalla completa"
                  : "Pantalla completa para TV/Parlante"
              }
              className="inline-flex items-center justify-center rounded-lg border border-slate-800 bg-slate-900 p-2 text-slate-300 transition hover:border-emerald-500/50 hover:bg-slate-800 hover:text-emerald-300"
            >
              {isFullscreen ? (
                <Minimize2 className="h-4 w-4" />
              ) : (
                <Maximize2 className="h-4 w-4" />
              )}
            </button>
          </div>
        </div>

        {/* Barra de pestañas (mantiene la música y la cámara activas sin recargar) */}
        <nav
          aria-label="Secciones de AI DJ Fiesta"
          className="mx-auto flex w-full max-w-[1600px] items-center gap-1.5 overflow-x-auto border-t border-slate-800/70 px-4 py-2 sm:px-6"
        >
          <button
            type="button"
            onClick={() => setActiveTab("cabina")}
            className={`inline-flex items-center gap-2 whitespace-nowrap rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === "cabina"
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200 shadow-sm"
                : "border-transparent bg-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
            }`}
          >
            <Disc3 className="h-3.5 w-3.5" />
            <span>Cabina en Vivo</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("canciones")}
            className={`inline-flex items-center gap-2 whitespace-nowrap rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === "canciones"
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200 shadow-sm"
                : "border-transparent bg-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
            }`}
          >
            <Link2 className="h-3.5 w-3.5" />
            <span>Agregar Canción por URL</span>
            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-bold text-slate-300 tabular-nums">
              {catalogCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("locutor")}
            className={`inline-flex items-center gap-2 whitespace-nowrap rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === "locutor"
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200 shadow-sm"
                : "border-transparent bg-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
            }`}
          >
            <Megaphone className="h-3.5 w-3.5" />
            <span>Contexto del Locutor</span>
            {announcerContext.trim().length > 0 && (
              <span
                className="h-2 w-2 rounded-full bg-emerald-400"
                title="Contexto personalizado activo"
              />
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("configuracion")}
            className={`inline-flex items-center gap-2 whitespace-nowrap rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === "configuracion"
                ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200 shadow-sm"
                : "border-transparent bg-transparent text-slate-400 hover:bg-slate-900 hover:text-slate-200"
            }`}
          >
            <Settings className="h-3.5 w-3.5" />
            <span>Configuración</span>
            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300 tabular-nums">
              {scheduleRangeLabel}
            </span>
          </button>
        </nav>
      </header>

      {/* PESTAÑA 1: CABINA EN VIVO (siempre montada para no cortar YouTube ni cámara al cambiar de pestaña) */}
      <main
        className={
          activeTab === "cabina"
            ? "mx-auto grid w-full max-w-[1600px] flex-1 grid-cols-1 gap-5 p-4 sm:p-6 lg:grid-cols-12"
            : "hidden"
        }
      >
        {/* COLUMNA PRINCIPAL (IZQUIERDA ~65%) */}
        <section className="flex flex-col gap-4 lg:col-span-8">
          {/* Reproductor Doble Deck de YouTube 16:9 */}
          <div className="relative">
            {currentSong ? (
              <DualDeckYouTubePlayer
                videoId={currentSong.youtubeId}
                startSeconds={currentSong.startSeconds}
                endSeconds={currentEffectiveEndSeconds}
                nextVideoId={queue[0]?.youtubeId ?? null}
                nextStartSeconds={queue[0]?.startSeconds ?? 0}
                volume={effectiveVolume}
                isPlaying={isPlaying}
                crossfadeSeconds={crossfadeSeconds}
                transitionStyle={transitionStyle}
                transitionHint={transitionHint}
                onRequestNaturalNext={handleTrackEnded}
                onError={handleVideoError}
                onPlayingChange={handlePlayerStateSync}
                onTrackStarted={handleTrackStarted}
                onDeckStatusChange={setDeckStatus}
                onReady={handlePlayerReady}
                className={
                  deckStatus.isCrossfading
                    ? "ring-2 ring-emerald-400/60 shadow-[0_0_45px_rgba(16,185,129,0.22)]"
                    : isPlaying
                    ? "ring-1 ring-emerald-500/35 shadow-[0_0_40px_rgba(16,185,129,0.12)]"
                    : ""
                }
              />
            ) : (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-6 text-center">
                <Radio className="h-10 w-10 text-slate-500" />
                <p className="text-base font-semibold text-white">
                  Ya sonaron todas las canciones sin repetir
                </p>
                <p className="max-w-md text-sm text-slate-400">
                  La regla anti-repetición evita volver a poner canciones que ya
                  sonaron en esta fiesta. Agrega nuevas URLs, activa más géneros
                  o reinicia la sesión si deseas comenzar de cero.
                </p>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab("canciones")}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
                  >
                    <PlusCircle className="h-3.5 w-3.5" />
                    <span>Agregar Canción por URL</span>
                  </button>
                  <button
                    type="button"
                    onClick={resetSession}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-4 py-2 text-xs font-semibold text-slate-200 transition hover:border-emerald-500/50"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Reiniciar sesión</span>
                  </button>
                </div>
              </div>
            )}

            {/* Indicador visual no intrusivo de Locutor al Aire / Crossfade / Audio Ducking */}
            {isVoiceSpeaking ? (
              <div className="pointer-events-none absolute inset-x-4 bottom-4 z-20 flex items-center gap-2.5 rounded-xl border border-amber-400/60 bg-slate-950/90 px-4 py-2.5 text-xs text-amber-100 backdrop-blur-md shadow-2xl">
                <Mic className="h-4 w-4 shrink-0 text-amber-300 animate-pulse" />
                <div className="min-w-0">
                  <span className="mr-2 text-[10px] font-bold uppercase tracking-wider text-amber-300">
                    LOCUTOR AL AIRE
                  </span>
                  <span className="italic font-medium">
                    &ldquo;{currentSpokenText}&rdquo;
                  </span>
                </div>
              </div>
            ) : deckStatus.isCrossfading ? (
              <div className="pointer-events-none absolute right-4 top-4 z-20 flex items-center gap-2 rounded-full border border-emerald-400/60 bg-slate-950/90 px-3.5 py-1.5 text-xs font-semibold text-emerald-300 backdrop-blur-md shadow-lg">
                <Waves className="h-3.5 w-3.5 animate-pulse" />
                <span>
                  {isFadingOutSkip
                    ? "VINYL BRAKE + MEZCLA DJ"
                    : `CROSSFADE ${crossfadeSeconds}s • ${Math.round(
                        deckStatus.crossfadeProgress * 100
                      )}%`}
                </span>
              </div>
            ) : isDucking ? (
              <div className="pointer-events-none absolute right-4 top-4 z-20 flex items-center gap-2 rounded-full border border-amber-400/50 bg-slate-950/85 px-3.5 py-1.5 text-xs font-semibold text-amber-300 backdrop-blur-md shadow-lg">
                <Mic className="h-3.5 w-3.5 animate-pulse" />
                <span>
                  DUCKING {effectiveVolume}% •{" "}
                  {(duckCountdownMs / 1000).toFixed(1)}s
                </span>
              </div>
            ) : null}
          </div>

          {/* Barra de estado actual (Now Playing) */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 sm:p-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-400">
                    <Radio className="h-3.5 w-3.5" />
                    Sonando ahora
                  </span>
                  {currentSong && (
                    <>
                      <span className="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-xs font-semibold text-emerald-300">
                        {GENRE_LABELS[currentSong.genre]}
                      </span>
                      <span className="rounded-full bg-slate-800 border border-slate-700 px-2.5 py-0.5 text-xs font-medium text-slate-300">
                        {MOMENT_LABELS[currentSong.moment]}
                      </span>
                      {(currentSong.startSeconds > 0 ||
                        currentEffectiveEndSeconds !== null) && (
                        <span
                          title="Segmento de mix tratado como pista independiente"
                          className="rounded-full bg-sky-500/15 border border-sky-500/35 px-2.5 py-0.5 text-xs font-semibold text-sky-300 tabular-nums"
                        >
                          {formatStartSeconds(currentSong.startSeconds)} →{" "}
                          {currentEffectiveEndSeconds !== null
                            ? formatStartSeconds(currentEffectiveEndSeconds)
                            : "fin"}
                        </span>
                      )}
                    </>
                  )}
                </div>

                <h2 className="truncate text-xl font-bold text-white sm:text-2xl">
                  {currentSong ? currentSong.title : "Sin pista seleccionada"}
                </h2>
                <p className="truncate text-sm font-medium text-slate-300 sm:text-base">
                  {currentSong ? currentSong.artist : "—"}
                </p>
              </div>

              {/* Medidor de energía de la pista actual */}
              {currentSong && (
                <div className="flex shrink-0 flex-col items-start sm:items-end gap-1.5 rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-300">
                    <Flame className="h-4 w-4 text-emerald-400" />
                    <span>Energía de pista</span>
                    <span className="ml-1 text-base font-bold text-white tabular-nums">
                      {currentSong.energy}/10
                    </span>
                  </div>
                  <div
                    className="flex items-center gap-1"
                    aria-label={`Energía ${currentSong.energy} de 10`}
                  >
                    {Array.from({ length: 10 }, (_, idx) => {
                      const active = idx < currentSong.energy;
                      return (
                        <span
                          key={idx}
                          className={`h-2.5 w-3 rounded-sm transition-colors ${
                            active
                              ? idx >= 8
                                ? "bg-emerald-300 shadow-[0_0_8px_rgba(52,211,153,0.7)]"
                                : "bg-emerald-500"
                              : "bg-slate-800"
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Controles de DJ */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 sm:p-5">
            <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
              {/* Botones de transporte */}
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={handleTogglePlay}
                  disabled={!currentSong}
                  className="inline-flex items-center gap-2.5 rounded-xl bg-emerald-500 px-6 py-3 text-sm font-bold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {isPlaying ? (
                    <>
                      <Pause className="h-5 w-5 fill-current" />
                      <span>Pausar</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-5 w-5 fill-current" />
                      <span>Reproducir</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleSkipNext}
                  disabled={!currentSong && queue.length === 0}
                  className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-5 py-3 text-sm font-semibold text-white transition hover:border-emerald-500/50 hover:bg-slate-750 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <SkipForward className="h-4 w-4" />
                  <span>Siguiente canción</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const next = !voiceEnabled;
                    setVoiceEnabled(next);
                    if (!next && isVoiceSpeaking) {
                      stopDjVoice();
                    }
                    addLog(
                      next
                        ? "Voz del Locutor Peruano activada (Audio Ducking automático)."
                        : "Voz del Locutor silenciada.",
                      "info"
                    );
                  }}
                  className={`inline-flex items-center gap-2 rounded-xl border px-4 py-3 text-sm font-semibold transition active:scale-[0.98] ${
                    voiceEnabled
                      ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                      : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {voiceEnabled ? (
                    <Mic className="h-4 w-4 text-emerald-400" />
                  ) : (
                    <MicOff className="h-4 w-4 text-slate-500" />
                  )}
                  <span>{voiceEnabled ? "Voz: ON" : "Voz: OFF"}</span>
                </button>

                <button
                  type="button"
                  onClick={handleTestDucking}
                  disabled={isDucking || !currentSong}
                  className={`inline-flex items-center gap-2 rounded-xl border px-4 py-3 text-sm font-semibold transition active:scale-[0.98] disabled:cursor-not-allowed ${
                    isDucking
                      ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                      : "border-slate-700 bg-slate-900 text-slate-300 hover:border-emerald-500/40 hover:text-emerald-200 disabled:opacity-40"
                  }`}
                >
                  <Waves className="h-4 w-4" />
                  <span>
                    {isDucking && duckCountdownMs > 0
                      ? `Ducking (${(duckCountdownMs / 1000).toFixed(1)}s)`
                      : "Probar Ducking 3s"}
                  </span>
                </button>
              </div>

              {/* Control de volumen */}
              <div className="flex flex-1 items-center gap-3 rounded-xl border border-slate-800 bg-slate-950/70 px-4 py-2.5 xl:max-w-sm">
                <button
                  type="button"
                  onClick={handleToggleMute}
                  aria-label={baseVolume === 0 ? "Activar sonido" : "Silenciar"}
                  className="text-slate-300 transition hover:text-emerald-400"
                >
                  {displayedVolume === 0 ? (
                    <VolumeX className="h-5 w-5 text-rose-400" />
                  ) : (
                    <Volume2 className="h-5 w-5 text-emerald-400" />
                  )}
                </button>

                <input
                  type="range"
                  min={0}
                  max={100}
                  value={baseVolume}
                  onChange={(e) => handleVolumeChange(Number(e.target.value))}
                  aria-label="Volumen maestro"
                  className="dj-slider w-full"
                />

                <div className="w-16 text-right tabular-nums">
                  <span
                    className={`text-sm font-bold ${
                      isDucking ? "text-amber-300" : "text-white"
                    }`}
                  >
                    {displayedVolume}%
                  </span>
                  {isDucking && (
                    <p className="text-[10px] text-slate-400 leading-none">
                      base {baseVolume}%
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Mezclador de Transiciones DJ (Doble Deck Crossfade + SFX Web Audio) */}
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3.5">
              {/* Indicador visual de Crossfader A <-> B */}
              <div className="flex items-center gap-2.5 min-w-[180px]">
                <span
                  className={`text-[11px] font-bold ${
                    deckStatus.activeDeck === "A" && !deckStatus.isCrossfading
                      ? "text-emerald-400"
                      : "text-slate-400"
                  }`}
                >
                  DECK A
                </span>
                <div className="relative h-2 w-24 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className="absolute top-0 h-full w-4 rounded-full bg-emerald-400 shadow-[0_0_10px_rgba(52,211,153,0.8)] transition-[left] duration-75"
                    style={{
                      left: `${Math.round(
                        (deckStatus.isCrossfading
                          ? deckStatus.activeDeck === "A"
                            ? deckStatus.crossfadeProgress
                            : 1 - deckStatus.crossfadeProgress
                          : deckStatus.activeDeck === "A"
                          ? 0
                          : 1) * 80
                      )}%`,
                    }}
                  />
                </div>
                <span
                  className={`text-[11px] font-bold ${
                    deckStatus.activeDeck === "B" && !deckStatus.isCrossfading
                      ? "text-emerald-400"
                      : "text-slate-400"
                  }`}
                >
                  DECK B
                </span>
              </div>

              {/* Controles de duración de Crossfade + Estilo de Efecto DJ */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center rounded-xl border border-slate-800 bg-slate-950 p-1 text-[11px]">
                  <span className="px-2 text-[10px] font-medium text-slate-500">
                    Crossfade:
                  </span>
                  {CROSSFADE_OPTIONS_SEC.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => {
                        setCrossfadeSeconds(sec);
                        addLog(`Crossfade ajustado a ${sec}s.`, "info");
                      }}
                      className={`rounded-lg px-2 py-1 font-semibold tabular-nums transition ${
                        crossfadeSeconds === sec
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>

                <div className="flex items-center rounded-xl border border-slate-800 bg-slate-950 p-1 text-[11px]">
                  {TRANSITION_STYLE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      title={opt.desc}
                      onClick={() => {
                        setTransitionStyle(opt.id);
                        addLog(`Estilo de transición DJ: ${opt.label}`, "info");
                      }}
                      className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                        transitionStyle === opt.id
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    triggerDjTransitionSfx(
                      transitionStyle === "clean"
                        ? "club_sweep"
                        : transitionStyle,
                      transitionStyle === "dj_pro" ? "skip_now" : "normal",
                      baseVolume
                    );
                    addLog("Probando efecto de transición DJ (SFX).", "info");
                  }}
                  title="Escuchar efecto de transición DJ"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-300"
                >
                  <Waves className="h-3.5 w-3.5 text-emerald-400" />
                  <span>Probar SFX</span>
                </button>
              </div>
            </div>
          </div>

          {/* Módulo Fase 2.5: Ojos, Cerebro IA y Director Reactivo */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                  <Brain className="h-4 w-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-white">
                    Visión y Director DJ IA
                  </h3>
                  <p className="text-[11px] text-slate-400">
                    1 ciclo de 3 fotos por canción ({scheduleRangeLabel}) +
                    memoria de sesión (Gemini)
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Indicador clicable del cronograma por ciclo (lleva a Configuración) */}
                <button
                  type="button"
                  onClick={() => setActiveTab("configuracion")}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-950 px-3 py-1.5 text-[11px] font-semibold text-slate-300 tabular-nums transition hover:border-emerald-500/50 hover:text-emerald-200"
                  title={`Cronograma por ciclo: Foto 1 a los ${formatScheduleMark(
                    captureSchedule.capture1Sec
                  )}, Foto 2 a los ${formatScheduleMark(
                    captureSchedule.capture2Sec
                  )}, Foto 3 a los ${formatScheduleMark(
                    captureSchedule.capture3Sec
                  )}. Clic para editar en Configuración.`}
                >
                  <Clock className="h-3.5 w-3.5 text-emerald-400" />
                  <span>{scheduleRangeLabel}</span>
                </button>

                {/* Toggle Auto-DJ Reactivo */}
                <button
                  type="button"
                  onClick={() => {
                    const next = !autoApplyAi;
                    setAutoApplyAi(next);
                    addLog(
                      next
                        ? `Auto-DJ reactivo activado (ciclo ${scheduleRangeLabel} por canción).`
                        : "Auto-DJ reactivo desactivado (modo manual).",
                      "info"
                    );
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                    autoApplyAi
                      ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                      : "border-slate-700 bg-slate-950 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{autoApplyAi ? "Auto-DJ: ON" : "Auto-DJ: OFF"}</span>
                </button>
              </div>
            </div>

            {/* Barra de Estado de la Máquina de Estados del DJ */}
            <div
              className={`rounded-xl border px-3.5 py-2.5 space-y-2 ${
                directorStage === "SKIPPING_FADEOUT"
                  ? "border-rose-500/40 bg-rose-950/30"
                  : directorStage === "DONE_FOR_SONG"
                  ? "border-emerald-500/40 bg-emerald-950/30"
                  : directorStage === "WAITING_CAPTURE" ||
                    directorStage === "ANALYZING_CAPTURE"
                  ? "border-amber-500/35 bg-amber-950/20"
                  : "border-slate-800 bg-slate-950/70"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                      directorStage === "SKIPPING_FADEOUT"
                        ? "bg-rose-400 animate-ping"
                        : directorStage === "DONE_FOR_SONG"
                        ? "bg-emerald-400"
                        : directorStage === "IDLE" ||
                          directorStage === "WAITING_SONG_START"
                        ? "bg-slate-500"
                        : "bg-amber-400 animate-pulse"
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-white tabular-nums">
                        {directorStatusLabel}
                      </span>
                      {directorStage === "IDLE" && (
                        <span className="text-[11px] text-slate-400">
                          {!autoApplyAi
                            ? "Activa Auto-DJ para iniciar el ciclo de 3 capturas."
                            : !hasVisualSource
                            ? "Enciende la cámara o sube 1-4 fotos de prueba."
                            : ""}
                        </span>
                      )}
                    </div>
                    {directorVerdictReason &&
                      directorStage !== "IDLE" &&
                      directorStage !== "WAITING_SONG_START" && (
                        <p className="truncate text-[11px] text-slate-300">
                          {directorVerdictReason}
                        </p>
                      )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={triggerDirectorStageNow}
                  disabled={!canFastForwardDirector || isAnalyzing}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25 active:scale-[0.98] disabled:cursor-not-allowed disabled:border-slate-800 disabled:bg-slate-900 disabled:text-slate-500"
                >
                  <FastForward className="h-3.5 w-3.5" />
                  <span>Adelantar temporizador ahora</span>
                </button>
              </div>

              {/* Progreso de capturas de la canción actual */}
              {directorCaptureHistory.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-800/70 pt-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
                    Capturas del tema:
                  </span>
                  {directorCaptureHistory.map((snap) => (
                    <span
                      key={`${snap.captureNumber}-${snap.timestamp}`}
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                        snap.dancingCount > 0
                          ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                          : "border-slate-700 bg-slate-900 text-slate-300"
                      }`}
                    >
                      <span>#{snap.captureNumber}</span>
                      <span>
                        {snap.dancingCount}/{snap.peopleCount} bailando
                      </span>
                      <span className="text-slate-400">
                        ({DANCEFLOOR_FILL_LABELS[snap.dancefloorFill]})
                      </span>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
              {/* Subcolumna izquierda: Cámara / Secuencia de 3 fotos y disparo manual */}
              <div className="space-y-2.5 md:col-span-5">
                <CameraMonitor
                  ref={cameraRef}
                  isAnalyzing={isAnalyzing}
                  autoAnalyzeSingleUpload={directorStage === "IDLE"}
                  onActiveChange={handleCameraActiveChange}
                  onSimulatedCountChange={handleSimulatedCountChange}
                  onError={handleCameraError}
                  onSimulatedPhotoCaptured={handleSimulatedPhotoCaptured}
                />

                <button
                  type="button"
                  onClick={() => void analyzeVibeNow()}
                  disabled={!hasVisualSource || isAnalyzing}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-xs font-bold text-slate-950 shadow-lg shadow-emerald-500/15 transition hover:bg-emerald-400 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {isAnalyzing ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>Analizando con Gemini...</span>
                    </>
                  ) : (
                    <>
                      <ScanEye className="h-4 w-4" />
                      <span>Analizar ambiente ahora</span>
                    </>
                  )}
                </button>
              </div>

              {/* Subcolumna derecha: Radar de Ambiente y Guion del Animador */}
              <div className="flex flex-col justify-between gap-3 md:col-span-7">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                    Radar de Ambiente
                  </span>
                  {lastVibe && (
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      Última lectura: {formatAnalysisTime(lastVibe.timestamp)}
                    </span>
                  )}
                </div>

                {vibeError && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200">
                    {vibeError}
                  </div>
                )}

                {lastVibe ? (
                  <div className="space-y-3">
                    {/* Métricas clave */}
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
                        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          <Users className="h-3 w-3 text-emerald-400" />
                          <span>Bailando</span>
                        </div>
                        <p className="mt-1 text-lg font-bold text-white tabular-nums">
                          {lastVibe.dancingCount}
                          <span className="text-xs font-normal text-slate-400">
                            /{lastVibe.peopleCount}
                          </span>
                        </p>
                        <p className="truncate text-[11px] text-emerald-300/90 font-medium">
                          {lastVibe.dancingCouples > 0
                            ? `${lastVibe.dancingCouples} ${
                                lastVibe.dancingCouples === 1
                                  ? "pareja"
                                  : "parejas"
                              } • ${DANCEFLOOR_FILL_LABELS[lastVibe.dancefloorFill]}`
                            : "Sin parejas bailando"}
                        </p>
                      </div>

                      <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
                        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          <Activity className="h-3 w-3 text-emerald-400" />
                          <span>Público</span>
                        </div>
                        <p className="mt-1 text-sm font-bold text-white truncate">
                          {ACTIVITY_LABELS[lastVibe.activity]}
                        </p>
                        <p className="truncate text-[11px] text-slate-400">
                          {AGE_GROUP_LABELS[lastVibe.ageGroup]}
                        </p>
                      </div>

                      <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-2.5">
                        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                          <Flame className="h-3 w-3 text-amber-400" />
                          <span>Detectada</span>
                        </div>
                        <p className="mt-1 text-lg font-bold text-white tabular-nums">
                          {lastVibe.detectedEnergy}
                          <span className="text-xs font-normal text-slate-500">
                            /10
                          </span>
                        </p>
                        <p className="text-[11px] text-slate-400">Ambiente</p>
                      </div>

                      <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/30 p-2.5">
                        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                          <Sparkles className="h-3 w-3" />
                          <span>Objetivo IA</span>
                        </div>
                        <p className="mt-1 text-lg font-bold text-emerald-300 tabular-nums">
                          {lastVibe.recommendedEnergy}
                          <span className="text-xs font-normal text-emerald-400/70">
                            /10
                          </span>
                        </p>
                        <p className="text-[11px] text-emerald-200/80">
                          Recomendada
                        </p>
                      </div>
                    </div>

                    {/* Resumen de lo visto + decisión del DJ + géneros sugeridos */}
                    <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                          <Clock className="h-3 w-3 text-emerald-400" />
                          {CHECK_STAGE_LABELS[lastCheckStage]}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                            lastVibe.action === "skip_now"
                              ? "border-rose-500/50 bg-rose-500/15 text-rose-300"
                              : lastVibe.queueStrategy === "rescue_next"
                              ? "border-amber-500/50 bg-amber-500/15 text-amber-300"
                              : "border-emerald-500/50 bg-emerald-500/15 text-emerald-300"
                          }`}
                        >
                          {lastVibe.action === "skip_now"
                            ? "Cambiar ritmo ya"
                            : lastVibe.queueStrategy === "rescue_next"
                            ? "Dejar sonar • Rescate en sig. pista"
                            : "Dejar sonar • Mantener ritmo"}
                        </span>
                      </div>

                      <p className="text-xs leading-relaxed text-slate-200">
                        <span className="font-semibold text-emerald-400">
                          Lectura:{" "}
                        </span>
                        {lastVibe.vibeSummary}
                      </p>

                      <p className="text-xs leading-relaxed text-slate-300">
                        <span className="font-semibold text-amber-300">
                          Criterio DJ:{" "}
                        </span>
                        {lastVibe.reason}
                      </p>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[11px] font-medium text-slate-400">
                            Géneros sugeridos:
                          </span>
                          {lastVibe.recommendedGenres.map((genre) => (
                            <span
                              key={genre}
                              className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-200"
                            >
                              {getGenreLabelSafe(genre)}
                            </span>
                          ))}
                        </div>

                        {!autoApplyAi && (
                          <button
                            type="button"
                            onClick={() => applyVibeRecommendation(lastVibe)}
                            className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/50 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 transition hover:bg-emerald-500/25"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Aplicar a la cola</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Guion y control directo de voz del Locutor Peruano */}
                    <div className="rounded-xl border border-emerald-500/40 bg-gradient-to-r from-emerald-950/60 via-slate-950 to-slate-950 p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                        <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                          <MessageSquareQuote className="h-3.5 w-3.5" />
                          <span>Locutor Peruano (Guion)</span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {lastVoiceEngine && (
                            <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-medium text-slate-300">
                              {lastVoiceEngine === "gemini_tts"
                                ? `Gemini TTS (${voiceId})`
                                : "Navegador $0"}
                            </span>
                          )}
                          {isVoiceSpeaking || isVoiceLoading ? (
                            <button
                              type="button"
                              onClick={stopDjVoice}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-500/45 bg-rose-500/15 px-2.5 py-1 text-[11px] font-semibold text-rose-200 transition hover:bg-rose-500/25"
                            >
                              {isVoiceLoading ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Square className="h-3 w-3 fill-current" />
                              )}
                              <span>
                                {isVoiceLoading ? "Generando voz..." : "Detener"}
                              </span>
                            </button>
                          ) : lastVibe.djComment.trim() ? (
                            <button
                              type="button"
                              onClick={() =>
                                void speakDjLine(lastVibe.djComment, {
                                  force: true,
                                  energyHint: lastVibe.recommendedEnergy,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-bold text-slate-950 transition hover:bg-emerald-400"
                            >
                              <Volume2 className="h-3 w-3" />
                              <span>Hablar ahora</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setActiveTab("configuracion")}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-300 transition hover:border-emerald-500/50 hover:text-emerald-200"
                            >
                              <Settings className="h-3 w-3" />
                              <span>Configurar</span>
                            </button>
                          )}
                        </div>
                      </div>
                      {lastVibe.djComment.trim() ? (
                        <p className="text-sm font-semibold italic text-white leading-snug">
                          &ldquo;{lastVibe.djComment}&rdquo;
                        </p>
                      ) : (
                        <p className="text-xs text-slate-400 leading-snug">
                          Captura silenciosa (no se generó frase para no gastar
                          guiones). Habla en:{" "}
                          <strong className="text-emerald-300">
                            {voiceCaptureSummary}
                          </strong>
                          .
                        </p>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="flex h-full min-h-[190px] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-5 text-center">
                    <Sparkles className="h-7 w-7 text-emerald-500/70" />
                    <p className="text-sm font-semibold text-slate-200">
                      Esperando primera lectura del ambiente
                    </p>
                    <p className="max-w-md text-xs text-slate-400">
                      Enciende la cámara y pulsa{" "}
                      <strong className="text-white">
                        Analizar ambiente ahora
                      </strong>
                      , o usa{" "}
                      <strong className="text-white">
                        Subir foto de prueba
                      </strong>{" "}
                      para que Gemini 3.5 Flash Lite detecte personas, energía,
                      géneros ideales y redacte la frase del animador.
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* Memoria Temporal de Sesión: géneros que más personas levantaron a bailar */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/75 px-3.5 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                  <Trophy className="h-3.5 w-3.5 text-amber-400" />
                  <span>Memoria de sesión (ritmos que más prenden)</span>
                </div>
                <span className="text-[10px] text-slate-500">
                  Temporal mientras dura esta fiesta
                </span>
              </div>

              {sessionMemory.length === 0 ? (
                <p className="mt-1.5 text-[11px] text-slate-400">
                  Aún aprendiendo qué géneros levantan más a tus invitados. Se
                  actualiza automáticamente en cada captura.
                </p>
              ) : (
                <div className="mt-2 flex flex-wrap gap-2">
                  {sessionMemory.map((stat, idx) => (
                    <div
                      key={stat.genre}
                      className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 text-[11px] ${
                        idx === 0
                          ? "border-amber-400/45 bg-amber-500/10 text-amber-200"
                          : "border-slate-800 bg-slate-900/90 text-slate-300"
                      }`}
                    >
                      <span className="font-bold">
                        #{idx + 1} {GENRE_LABELS[stat.genre]}
                      </span>
                      <span className="text-[10px] opacity-80 tabular-nums">
                        {Math.round(stat.avgDancingRatio * 100)}% baile • máx{" "}
                        {stat.maxDancingCount}
                      </span>
                      <span className="rounded bg-slate-950/70 px-1.5 py-0.5 text-[10px] font-bold tabular-nums">
                        {stat.score} pts
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* PANEL LATERAL (DERECHA ~35%) */}
        <aside className="flex flex-col gap-4 lg:col-span-4">
          {/* 1. Configuración de Fiesta */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 sm:p-5 space-y-5">
            <div className="flex items-center gap-2 text-white">
              <SlidersHorizontal className="h-4 w-4 text-emerald-400" />
              <h3 className="text-sm font-bold uppercase tracking-wider">
                Configuración de Fiesta
              </h3>
            </div>

            {/* Nombre del evento */}
            <div className="space-y-1.5">
              <label
                htmlFor="event-name"
                className="block text-xs font-medium text-slate-300"
              >
                Nombre del evento
              </label>
              <input
                id="event-name"
                type="text"
                value={eventName}
                onChange={(e) => setEventName(e.target.value)}
                placeholder="Ej. Año Nuevo 2026"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm font-medium text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              />
            </div>

            {/* Slider de Energía Objetivo */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label
                  htmlFor="target-energy"
                  className="text-xs font-medium text-slate-300"
                >
                  Energía Objetivo
                </label>
                <div className="flex items-center gap-2">
                  <span className="rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                    {getEnergyLabel(targetEnergy)}
                  </span>
                  <span className="text-sm font-bold text-white tabular-nums">
                    {targetEnergy}/10
                  </span>
                </div>
              </div>

              <input
                id="target-energy"
                type="range"
                min={1}
                max={10}
                step={1}
                value={targetEnergy}
                onChange={(e) => setTargetEnergy(Number(e.target.value))}
                className="dj-slider w-full"
              />

              <div className="flex justify-between text-[10px] font-medium text-slate-500 px-0.5">
                <span>1 Relax</span>
                <span>5 Calentamiento</span>
                <span>10 Hora Loca</span>
              </div>
            </div>

            {/* Chips de géneros */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-300">
                  Géneros permitidos
                </span>
                <span className="text-[11px] text-slate-400">
                  {allowedGenres.length}/{ALL_GENRES.length} activos
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                {ALL_GENRES.map((genre) => {
                  const active = allowedGenres.includes(genre);
                  const aiPrioritized = aiPreferredGenres.includes(genre);
                  const count = genreCounts[genre];
                  return (
                    <button
                      key={genre}
                      type="button"
                      onClick={() => toggleGenre(genre)}
                      title={
                        aiPrioritized
                          ? "Priorizado actualmente por Gemini IA"
                          : undefined
                      }
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                        active
                          ? aiPrioritized
                            ? "border-emerald-400 bg-emerald-500/25 text-white ring-1 ring-emerald-400/50 hover:bg-emerald-500/35"
                            : "border-emerald-500/60 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                          : "border-slate-800 bg-slate-950/70 text-slate-500 hover:border-slate-700 hover:text-slate-300"
                      }`}
                    >
                      {aiPrioritized && active && (
                        <Sparkles className="h-3 w-3 text-emerald-300" />
                      )}
                      <span>{GENRE_LABELS[genre]}</span>
                      <span
                        className={`rounded-full px-1.5 py-0.2 text-[10px] tabular-nums ${
                          active
                            ? "bg-emerald-500/25 text-emerald-200"
                            : "bg-slate-800 text-slate-500"
                        }`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* 2. Próximas en cola */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-4 sm:p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-white">
                <ListMusic className="h-4 w-4 text-emerald-400" />
                <h3 className="text-sm font-bold uppercase tracking-wider">
                  Próximas en cola
                </h3>
              </div>
              <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-xs font-semibold text-slate-300 tabular-nums">
                {queue.length} en espera • {remainingUnplayedCount} nuevas
              </span>
            </div>

            {queue.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/50 p-4 text-center space-y-2.5">
                <p className="text-xs text-slate-300 font-medium">
                  No quedan canciones sin repetir en los géneros activos.
                </p>
                <p className="text-[11px] text-slate-500">
                  Ninguna canción se repite durante la fiesta. Agrega más URLs,
                  activa otros géneros o reinicia la sesión.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => setActiveTab("canciones")}
                    className="rounded-lg bg-emerald-500/15 border border-emerald-500/40 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 transition hover:bg-emerald-500/25"
                  >
                    + Agregar URLs
                  </button>
                  <button
                    type="button"
                    onClick={resetSession}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-300 transition hover:text-white"
                  >
                    Reiniciar sesión
                  </button>
                </div>
              </div>
            ) : (
              <ul className="space-y-2.5">
                {queue.map((song, index) => (
                  <li
                    key={song.id}
                    className="group flex items-center justify-between gap-3 rounded-xl border border-slate-800/90 bg-slate-950/70 p-3 transition hover:border-emerald-500/35 hover:bg-slate-950"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 border border-slate-800 text-xs font-bold text-emerald-400 tabular-nums">
                        {index + 1}
                      </span>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-semibold text-white">
                          {song.title}
                        </p>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-400">
                          <span className="truncate max-w-[140px]">
                            {song.artist}
                          </span>
                          <span className="text-slate-600">•</span>
                          <span className="text-emerald-300/90 font-medium">
                            {GENRE_LABELS[song.genre]}
                          </span>
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-200 tabular-nums">
                            E{song.energy}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handlePlayNowFromQueue(song.id)}
                        title="Adelantar y reproducir ahora"
                        className="rounded-lg border border-transparent p-1.5 text-slate-400 transition hover:border-emerald-500/40 hover:bg-emerald-500/15 hover:text-emerald-300"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                      </button>

                      {index > 0 && (
                        <button
                          type="button"
                          onClick={() => moveUpInQueue(song.id)}
                          title="Poner como siguiente"
                          className="rounded-lg border border-transparent p-1.5 text-slate-400 transition hover:border-slate-700 hover:bg-slate-800 hover:text-white"
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => removeFromQueue(song.id)}
                        title="Quitar de la cola"
                        className="rounded-lg border border-transparent p-1.5 text-slate-400 transition hover:border-rose-500/40 hover:bg-rose-500/15 hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* 3. Log de sistema */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-4 flex flex-col gap-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-slate-300">
                <Terminal className="h-3.5 w-3.5 text-emerald-400" />
                <h3 className="text-xs font-bold uppercase tracking-wider">
                  Log de sistema
                </h3>
              </div>
              <span className="text-[11px] text-slate-500 tabular-nums">
                {logs.length} eventos
              </span>
            </div>

            <div className="h-40 overflow-y-auto rounded-xl border border-slate-800/80 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed">
              {logs.length === 0 ? (
                <p className="text-slate-500">Inicializando cabina...</p>
              ) : (
                <ul className="space-y-1.5">
                  {logs.map((entry) => (
                    <li
                      key={entry.id}
                      className="flex items-start gap-2 text-slate-300"
                    >
                      <span
                        className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${getLogDotColor(
                          entry.level
                        )}`}
                      />
                      <span className="shrink-0 text-slate-500 tabular-nums">
                        [{entry.timestamp}]
                      </span>
                      <span
                        className={
                          entry.level === "error"
                            ? "text-rose-300"
                            : entry.level === "warning"
                            ? "text-amber-300"
                            : entry.level === "success"
                            ? "text-emerald-300"
                            : "text-slate-300"
                        }
                      >
                        {entry.message}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </aside>
      </main>

      {/* PESTAÑA 2: AGREGAR CANCIÓN POR URL */}
      {activeTab === "canciones" && (
        <section className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 p-4 sm:p-6">
          {/* Barra compacta de reproducción en vivo para no perder control */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/80 px-4 py-3">
            <div className="flex items-center gap-3 min-w-0">
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  isPlaying ? "bg-emerald-400 animate-pulse" : "bg-slate-500"
                }`}
              />
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                  Sonando en cabina
                </p>
                <p className="truncate text-sm font-semibold text-white">
                  {currentSong
                    ? `${currentSong.title} — ${currentSong.artist}`
                    : "Sin pista seleccionada"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleTogglePlay}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
              >
                {isPlaying ? (
                  <>
                    <Pause className="h-3.5 w-3.5 fill-current" />
                    <span>Pausar</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Reproducir</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={handleSkipNext}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-emerald-500/50"
              >
                <SkipForward className="h-3.5 w-3.5" />
                <span>Siguiente</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("cabina")}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-emerald-300 transition hover:border-emerald-500/50"
              >
                Volver a Cabina
              </button>
            </div>
          </div>

          {/* Formulario principal: Importar desde Excel con IA o Agregar 1 canción manual */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-white">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                  {songInputMode === "ai_bulk" ? (
                    <Sparkles className="h-4 w-4" />
                  ) : (
                    <Link2 className="h-4 w-4" />
                  )}
                </div>
                <div>
                  <h2 className="text-base font-bold uppercase tracking-wider">
                    {songInputMode === "ai_bulk"
                      ? "Importar Canciones con IA (Excel / Lista)"
                      : "Agregar Canción por URL"}
                  </h2>
                  <p className="text-xs text-slate-400">
                    {songInputMode === "ai_bulk"
                      ? "Copia tus columnas de Excel (URL + Género, en cualquier orden) y pégalas aquí. La IA extrae título, artista, energía y momento automáticamente."
                      : "Pega cualquier enlace de YouTube, YouTube Music o youtu.be (ignora parámetros &si= o &list=)"}
                  </p>
                </div>
              </div>
              <span className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-xs font-semibold text-slate-200 tabular-nums">
                {catalogCount} canciones en catálogo
              </span>
            </div>

            {/* Selector de modo: Pegar lista con IA vs Manual */}
            <div className="grid grid-cols-1 gap-2 rounded-xl border border-slate-800 bg-slate-950/80 p-1.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => {
                  setSongInputMode("ai_bulk");
                  setAddSongFeedback(null);
                }}
                className={`inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                  songInputMode === "ai_bulk"
                    ? "bg-emerald-500 text-slate-950 shadow-sm"
                    : "text-slate-300 hover:bg-slate-900 hover:text-white"
                }`}
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                <span>Pegar lista con IA (Excel / Rápido)</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSongInputMode("manual");
                  setBulkImportResult(null);
                }}
                className={`inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                  songInputMode === "manual"
                    ? "bg-emerald-500 text-slate-950 shadow-sm"
                    : "text-slate-300 hover:bg-slate-900 hover:text-white"
                }`}
              >
                <Link2 className="h-3.5 w-3.5" />
                <span>Manual (1 canción)</span>
              </button>
            </div>

            {songInputMode === "ai_bulk" ? (
              <div className="space-y-4">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="tab-bulk-songs-textarea"
                      className="text-xs font-semibold text-slate-200"
                    >
                      Pega tu lista de URLs y géneros (directo desde Excel, Sheets o notas)
                    </label>
                    {bulkSongsText.trim().length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold tabular-nums ${
                            bulkDetection.newUrls > 0
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {bulkDetection.uniqueUrls > 0
                            ? `${bulkDetection.uniqueUrls} URL(s) detectada(s) • ${bulkDetection.newUrls} nueva(s)`
                            : "Sin enlaces de YouTube detectados"}
                        </span>
                        {bulkDetection.alreadyInCatalog > 0 && (
                          <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-400 tabular-nums">
                            {bulkDetection.alreadyInCatalog} ya en catálogo
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <textarea
                    id="tab-bulk-songs-textarea"
                    rows={7}
                    value={bulkSongsText}
                    disabled={isImportingBulk || isCheckingBulkEmbeds}
                    onChange={(e) => {
                      setBulkSongsText(e.target.value);
                      if (bulkImportResult) setBulkImportResult(null);
                    }}
                    placeholder={`Pega tus filas directo desde Excel (Ctrl+V). Ejemplos soportados:\nhttps://www.youtube.com/watch?v=w_LWtxTDr44\tCumbia\nhttps://youtu.be/YXnjy5YlDwk\tSalsa\nReggaeton\thttps://music.youtube.com/watch?v=6BTjG-dhf5s\n\nTambién puedes pegar con encabezados (ej. "CUMBIA:" y debajo sus enlaces) o columnas extra de título/artista.`}
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 font-mono text-xs leading-relaxed text-white placeholder:font-sans placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 disabled:opacity-60"
                  />

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                    <span>
                      Antes de guardar, el sistema verifica automáticamente en
                      silencio si algún enlace está bloqueado por YouTube para
                      inserción externa.
                    </span>
                  </div>
                </div>

                {/* Botones de acción IA + Verificador */}
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={
                      isImportingBulk ||
                      isCheckingBulkEmbeds ||
                      bulkDetection.newUrls === 0
                    }
                    onClick={() => void handleBulkImportWithAi()}
                    className="inline-flex flex-1 min-w-[220px] items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-bold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {isCheckingBulkEmbeds ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>
                          Verificando en YouTube
                          {bulkCheckProgress
                            ? ` (${bulkCheckProgress.completed}/${bulkCheckProgress.total})`
                            : "..."}
                        </span>
                      </>
                    ) : isImportingBulk ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Leyendo YouTube y registrando con IA...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-4 w-4" />
                        <span>
                          {bulkDetection.newUrls > 0
                            ? `Verificar y registrar ${bulkDetection.newUrls} canción(es) con IA`
                            : "Verificar y registrar con IA"}
                        </span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={
                      isImportingBulk ||
                      isCheckingBulkEmbeds ||
                      bulkDetection.uniqueVideoIds.length === 0
                    }
                    onClick={() => void handleVerifyBulkUrls()}
                    title="Probar en silencio si los enlaces pegados están bloqueados en YouTube antes de importar"
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/10 px-4 py-3 text-xs font-bold text-sky-200 transition hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    <span>
                      Probar bloqueos ({bulkDetection.uniqueVideoIds.length})
                    </span>
                  </button>

                  {bulkSongsText.trim().length > 0 &&
                    !isImportingBulk &&
                    !isCheckingBulkEmbeds && (
                      <button
                        type="button"
                        onClick={() => {
                          setBulkSongsText("");
                          setBulkImportResult(null);
                        }}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-xs font-semibold text-slate-300 transition hover:border-rose-500/40 hover:text-rose-200"
                      >
                        <ClipboardPaste className="h-3.5 w-3.5" />
                        <span>Limpiar</span>
                      </button>
                    )}
                </div>

                {/* Alerta de URLs bloqueadas detectadas antes de guardar */}
                {bulkDetection.blockedVideos.length > 0 && (
                  <div className="rounded-xl border border-rose-500/45 bg-rose-500/10 p-4 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex items-start gap-2 text-xs font-semibold text-rose-200">
                        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
                        <span>
                          Se detectaron{" "}
                          <strong>
                            {bulkDetection.blockedVideos.length} video(s)
                            bloqueado(s) por YouTube
                          </strong>{" "}
                          (afectan {bulkDetection.blockedRowsCount} fila(s) del
                          texto pegado). Esos enlaces no se pueden reproducir
                          incrustados.
                        </span>
                      </div>
                    </div>

                    <ul className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                      {bulkDetection.blockedVideos.map(
                        ({ youtubeId, rowsCount, result }) => (
                          <li
                            key={youtubeId}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/25 bg-slate-950/75 px-3 py-2 text-xs"
                          >
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <span className="font-mono font-bold text-rose-300">
                                {youtubeId}
                              </span>
                              <span className="text-slate-300">
                                {result.reason ??
                                  "Bloqueado para inserción externa"}
                              </span>
                              {result.errorCode && (
                                <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                                  Error {result.errorCode}
                                </span>
                              )}
                            </div>
                            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300 tabular-nums">
                              {rowsCount} fila(s)
                            </span>
                          </li>
                        )
                      )}
                    </ul>

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={handleRemoveBlockedFromBulkText}
                        disabled={isImportingBulk || isCheckingBulkEmbeds}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/50 bg-rose-500/20 px-3.5 py-2 text-xs font-bold text-rose-100 transition hover:bg-rose-500/30 disabled:opacity-45"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Quitar bloqueadas del texto</span>
                      </button>

                      {bulkDetection.newValidUrls > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            void handleBulkImportWithAi({ skipBlocked: true })
                          }
                          disabled={isImportingBulk || isCheckingBulkEmbeds}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-45"
                        >
                          <Sparkles className="h-3.5 w-3.5" />
                          <span>
                            Registrar solo las {bulkDetection.newValidUrls}{" "}
                            válida(s) con IA
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Confirmación rápida si se probaron todos los videos y ninguno está bloqueado */}
                {bulkDetection.uniqueVideoIds.length > 0 &&
                  bulkDetection.blockedVideos.length === 0 &&
                  bulkDetection.checkedOkVideos ===
                    bulkDetection.uniqueVideoIds.length &&
                  !bulkImportResult && (
                    <div className="flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-xs font-semibold text-emerald-200">
                      <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-400" />
                      <span>
                        Todos los videos verificados (
                        {bulkDetection.checkedOkVideos}/
                        {bulkDetection.uniqueVideoIds.length}) permiten
                        reproducción incrustada en YouTube.
                      </span>
                    </div>
                  )}

                {/* Resultado de la importación con IA */}
                {bulkImportResult && (
                  <div
                    className={`rounded-xl border p-4 space-y-3 ${
                      bulkImportResult.type === "error"
                        ? "border-rose-500/40 bg-rose-500/10 text-rose-200"
                        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-100"
                    }`}
                  >
                    <div className="flex items-start gap-2 text-xs font-semibold">
                      {bulkImportResult.type === "success" && (
                        <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                      )}
                      <span>{bulkImportResult.message}</span>
                    </div>

                    {bulkImportResult.added &&
                      bulkImportResult.added.length > 0 && (
                        <ul className="max-h-56 space-y-1.5 overflow-y-auto pr-1">
                          {bulkImportResult.added.map((song) => (
                            <li
                              key={song.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/20 bg-slate-950/70 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0 truncate">
                                <span className="font-semibold text-white">
                                  {song.title}
                                </span>{" "}
                                <span className="text-slate-400">
                                  — {song.artist}
                                </span>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                                  {GENRE_LABELS[song.genre]}
                                </span>
                                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-slate-200 tabular-nums">
                                  E{song.energy}
                                </span>
                                {(song.startSeconds > 0 ||
                                  song.endSeconds !== undefined) && (
                                  <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300 tabular-nums">
                                    {formatStartSeconds(song.startSeconds)}→
                                    {song.endSeconds !== undefined
                                      ? formatStartSeconds(song.endSeconds)
                                      : "fin"}
                                  </span>
                                )}
                                <span className="text-[10px] text-slate-400">
                                  {MOMENT_LABELS[song.moment]}
                                </span>
                              </div>
                            </li>
                          ))}
                        </ul>
                      )}

                    {bulkImportResult.duplicates &&
                      bulkImportResult.duplicates.length > 0 && (
                        <p className="text-[11px] text-slate-300/90">
                          Omitidas por duplicadas:{" "}
                          {bulkImportResult.duplicates
                            .slice(0, 5)
                            .map((d) => d.existingTitle)
                            .join(", ")}
                          {bulkImportResult.duplicates.length > 5
                            ? ` y ${bulkImportResult.duplicates.length - 5} más`
                            : ""}
                          .
                        </p>
                      )}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-4">
                {/* URL */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="tab-new-song-url"
                      className="text-xs font-semibold text-slate-200"
                    >
                      URL de YouTube / YouTube Music
                    </label>
                    {newSongUrl.trim().length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            extractedNewSongId
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-rose-500/15 text-rose-300"
                          }`}
                        >
                          {extractedNewSongId
                            ? extractedNewSongStart > 0
                              ? `ID extraído: ${extractedNewSongId} • inicio ${formatStartSeconds(extractedNewSongStart)}`
                              : `ID extraído: ${extractedNewSongId}`
                            : "URL no reconocida"}
                        </span>
                        {extractedNewSongId && (
                          <button
                            type="button"
                            disabled={isCheckingManualUrl}
                            onClick={() => void handleVerifyManualUrl()}
                            className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-sky-200 transition hover:bg-sky-500/20 disabled:opacity-50"
                          >
                            {isCheckingManualUrl ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <ShieldCheck className="h-3 w-3" />
                            )}
                            <span>
                              {isCheckingManualUrl
                                ? "Probando..."
                                : "Probar bloqueo"}
                            </span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <input
                    id="tab-new-song-url"
                    type="url"
                    value={newSongUrl}
                    onChange={(e) => {
                      setNewSongUrl(e.target.value);
                      setAddSongFeedback(null);
                      setManualUrlCheck(null);
                    }}
                    placeholder="https://music.youtube.com/watch?v=... o https://youtu.be/..."
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                  />
                  {manualUrlCheck &&
                    manualUrlCheck.youtubeId === extractedNewSongId && (
                      <p
                        className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                          manualUrlCheck.status === "ok"
                            ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                            : manualUrlCheck.status === "blocked"
                            ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                            : "border-amber-500/40 bg-amber-500/10 text-amber-200"
                        }`}
                      >
                        {manualUrlCheck.status === "ok" ? (
                          <>
                            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              Verificado: este enlace sí permite reproducción
                              incrustada.
                            </span>
                          </>
                        ) : manualUrlCheck.status === "blocked" ? (
                          <>
                            <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                            <span>
                              Bloqueado por YouTube (
                              {manualUrlCheck.reason ??
                                "no permite inserción"}
                              ). Busca otra versión.
                            </span>
                          </>
                        ) : (
                          <span>
                            No se pudo confirmar ({manualUrlCheck.reason}).
                          </span>
                        )}
                      </p>
                    )}
                </div>

                {/* Título y Artista */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="tab-new-song-title"
                      className="text-xs font-semibold text-slate-200"
                    >
                      Título de la canción
                    </label>
                    <input
                      id="tab-new-song-title"
                      type="text"
                      value={newSongTitle}
                      onChange={(e) => {
                        setNewSongTitle(e.target.value);
                        setAddSongFeedback(null);
                      }}
                      placeholder="Ej. Que Levante La Mano"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label
                      htmlFor="tab-new-song-artist"
                      className="text-xs font-semibold text-slate-200"
                    >
                      Artista o grupo
                    </label>
                    <input
                      id="tab-new-song-artist"
                      type="text"
                      value={newSongArtist}
                      onChange={(e) => {
                        setNewSongArtist(e.target.value);
                        setAddSongFeedback(null);
                      }}
                      placeholder="Ej. Grupo 5"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-4 py-2.5 text-sm text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                </div>

                {/* Género, Momento y Energía */}
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="tab-new-song-genre"
                      className="text-xs font-semibold text-slate-200"
                    >
                      Género
                    </label>
                    <select
                      id="tab-new-song-genre"
                      value={newSongGenre}
                      onChange={(e) => setNewSongGenre(e.target.value as Genre)}
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none"
                    >
                      {ALL_GENRES.map((g) => (
                        <option key={g} value={g}>
                          {GENRE_LABELS[g]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="tab-new-song-moment"
                      className="text-xs font-semibold text-slate-200"
                    >
                      Momento de la fiesta
                    </label>
                    <select
                      id="tab-new-song-moment"
                      value={newSongMoment}
                      onChange={(e) =>
                        setNewSongMoment(e.target.value as PartyMoment)
                      }
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none"
                    >
                      {ALL_MOMENTS.map((m) => (
                        <option key={m} value={m}>
                          {MOMENT_LABELS[m]}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="tab-new-song-energy"
                      className="text-xs font-semibold text-slate-200"
                    >
                      Energía (1 a 10)
                    </label>
                    <select
                      id="tab-new-song-energy"
                      value={newSongEnergy}
                      onChange={(e) => setNewSongEnergy(Number(e.target.value))}
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white tabular-nums focus:border-emerald-500 focus:outline-none"
                    >
                      {Array.from({ length: 10 }, (_, idx) => idx + 1).map(
                        (n) => (
                          <option key={n} value={n}>
                            Energía {n}/10
                          </option>
                        )
                      )}
                    </select>
                  </div>
                </div>

                {addSongFeedback && (
                  <p
                    className={`rounded-xl border px-4 py-2.5 text-xs font-medium ${
                      addSongFeedback.type === "error"
                        ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                        : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                    }`}
                  >
                    {addSongFeedback.message}
                  </p>
                )}

                {/* Botones */}
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button
                    type="button"
                    onClick={() => handleAddSongSubmit(false)}
                    className="inline-flex flex-1 min-w-[180px] items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-950 px-5 py-3 text-sm font-semibold text-slate-100 transition hover:border-emerald-500/50 hover:text-emerald-200"
                  >
                    <PlusCircle className="h-4 w-4 text-emerald-400" />
                    <span>Agregar al catálogo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleAddSongSubmit(true)}
                    className="inline-flex flex-1 min-w-[180px] items-center justify-center gap-2 rounded-xl bg-emerald-500 px-5 py-3 text-sm font-bold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-400"
                  >
                    <Play className="h-4 w-4 fill-current" />
                    <span>Agregar y poner siguiente</span>
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Catálogo completo (las 15 canciones base + agregadas, todas editables/reemplazables) */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold uppercase tracking-wider text-white">
                  Catálogo de Canciones ({catalog.length})
                </h3>
                <p className="text-xs text-slate-400">
                  Incluye las 15 canciones base y las que agregues. Puedes
                  reemplazar la URL, editar datos o eliminar cualquiera.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={backupFileInputRef}
                  type="file"
                  accept="application/json,.json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0] ?? null;
                    void handleImportCatalogFile(file);
                    e.target.value = "";
                  }}
                />
                <button
                  type="button"
                  disabled={isCheckingCatalog || catalog.length === 0}
                  onClick={() => void handleVerifyCatalogUrls()}
                  title="Probar en silencio todos los videos del catálogo para detectar bloqueados antes de la fiesta"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {isCheckingCatalog ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>
                        Probando
                        {catalogCheckProgress
                          ? ` (${catalogCheckProgress.completed}/${catalogCheckProgress.total})`
                          : "..."}
                      </span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="h-3.5 w-3.5" />
                      <span>Probar catálogo</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleExportCatalogJson}
                  title="Descargar respaldo JSON para llevar tu catálogo a otra laptop"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/20"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Exportar JSON</span>
                </button>
                <button
                  type="button"
                  onClick={() => backupFileInputRef.current?.click()}
                  title="Cargar un respaldo JSON exportado desde otra máquina"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:text-emerald-200"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Cargar JSON</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    cancelEditingSong();
                    restoreDefaultCatalog();
                    setBackupFeedback(null);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-300 transition hover:border-amber-500/50 hover:text-amber-200"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>Restaurar 15 originales</span>
                </button>
              </div>
            </div>

            {backupFeedback && (
              <p
                className={`rounded-xl border px-3.5 py-2 text-xs font-medium ${
                  backupFeedback.type === "error"
                    ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                    : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                }`}
              >
                {backupFeedback.message}
              </p>
            )}

            {failedIds.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
                <span>
                  <strong>{failedIds.length} pista(s)</strong> fueron bloqueadas
                  por YouTube para inserción externa (derechos de autor) y se
                  saltarán automáticamente. Puedes reemplazar sus URLs o
                  eliminarlas.
                </span>
                <button
                  type="button"
                  onClick={removeFailedSongs}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/50 bg-rose-500/20 px-3 py-1.5 text-xs font-bold text-rose-100 transition hover:bg-rose-500/30"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Eliminar bloqueadas ({failedIds.length})</span>
                </button>
              </div>
            )}

            {/* Buscador + filtros de género */}
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative flex-1 max-w-sm">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  placeholder="Buscar por título, artista o URL..."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-xs text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCatalogGenreFilter("all")}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                    catalogGenreFilter === "all"
                      ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-200"
                      : "border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Todos ({catalog.length})
                </button>
                {ALL_GENRES.map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setCatalogGenreFilter(g)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                      catalogGenreFilter === g
                        ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-200"
                        : "border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {GENRE_LABELS[g]}
                  </button>
                ))}
              </div>
            </div>

            {filteredCatalog.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 bg-slate-950/60 p-6 text-center text-xs text-slate-400">
                No se encontraron canciones con ese filtro.
              </div>
            ) : (
              <ul className="space-y-2.5">
                {filteredCatalog.map((song, idx) => {
                  const isEditing = editingSongId === song.id;
                  const isCurrentlyPlaying = currentSong?.id === song.id;
                  const hasAlreadyPlayed =
                    !isCurrentlyPlaying && playedIds.includes(song.id);
                  const isBlockedVideo = failedIds.includes(song.id);
                  const effectiveEndSeconds = resolveSongEndSeconds(
                    song,
                    catalog
                  );
                  const isMixSegment =
                    song.startSeconds > 0 || effectiveEndSeconds !== null;

                  return (
                    <li
                      key={song.id}
                      className={`rounded-xl border px-4 py-3 transition ${
                        isEditing
                          ? "border-emerald-500/60 bg-slate-950"
                          : isCurrentlyPlaying
                          ? "border-emerald-500/40 bg-emerald-950/20"
                          : "border-slate-800 bg-slate-950/80 hover:border-slate-700"
                      }`}
                    >
                      {isEditing ? (
                        <div className="space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold uppercase tracking-wider text-emerald-300">
                              Reemplazar / Editar canción #{idx + 1}
                            </span>
                            {editSongUrl.trim().length > 0 && (
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  extractedEditSongId
                                    ? "bg-emerald-500/15 text-emerald-300"
                                    : "bg-rose-500/15 text-rose-300"
                                }`}
                              >
                                {extractedEditSongId
                                  ? `ID válido: ${extractedEditSongId}`
                                  : "URL no reconocida"}
                              </span>
                            )}
                          </div>

                          <input
                            type="url"
                            value={editSongUrl}
                            onChange={(e) => {
                              const nextUrl = e.target.value;
                              setEditSongUrl(nextUrl);
                              const detectedStart =
                                extractYouTubeStartSeconds(nextUrl);
                              if (detectedStart > 0) {
                                setEditSongStartInput(
                                  formatStartSeconds(detectedStart)
                                );
                              }
                              setEditFeedback(null);
                            }}
                            placeholder="Nueva URL de YouTube / YouTube Music / youtu.be"
                            className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                          />

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <input
                              type="text"
                              value={editSongTitle}
                              onChange={(e) => {
                                setEditSongTitle(e.target.value);
                                setEditFeedback(null);
                              }}
                              placeholder="Título"
                              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                            />
                            <input
                              type="text"
                              value={editSongArtist}
                              onChange={(e) => {
                                setEditSongArtist(e.target.value);
                                setEditFeedback(null);
                              }}
                              placeholder="Artista"
                              className="w-full rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                            />
                          </div>

                          <div className="grid grid-cols-3 gap-2">
                            <select
                              value={editSongGenre}
                              onChange={(e) =>
                                setEditSongGenre(e.target.value as Genre)
                              }
                              className="rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                            >
                              {ALL_GENRES.map((g) => (
                                <option key={g} value={g}>
                                  {GENRE_LABELS[g]}
                                </option>
                              ))}
                            </select>

                            <select
                              value={editSongMoment}
                              onChange={(e) =>
                                setEditSongMoment(e.target.value as PartyMoment)
                              }
                              className="rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white focus:border-emerald-500 focus:outline-none"
                            >
                              {ALL_MOMENTS.map((m) => (
                                <option key={m} value={m}>
                                  {MOMENT_LABELS[m]}
                                </option>
                              ))}
                            </select>

                            <select
                              value={editSongEnergy}
                              onChange={(e) =>
                                setEditSongEnergy(Number(e.target.value))
                              }
                              className="rounded-xl border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-white tabular-nums focus:border-emerald-500 focus:outline-none"
                            >
                              {Array.from({ length: 10 }, (_, i) => i + 1).map(
                                (n) => (
                                  <option key={n} value={n}>
                                    Energía {n}/10
                                  </option>
                                )
                              )}
                            </select>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2">
                              <label className="text-[11px] font-medium text-slate-300">
                                Inicio (mm:ss o seg):
                              </label>
                              <input
                                type="text"
                                value={editSongStartInput}
                                onChange={(e) => {
                                  setEditSongStartInput(e.target.value);
                                  setEditFeedback(null);
                                }}
                                placeholder="Ej. 0:00 o 3:18"
                                className="w-32 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-white tabular-nums placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                              />
                            </div>

                            <div className="flex items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2">
                              <label className="text-[11px] font-medium text-slate-300">
                                Fin de corte (opcional):
                              </label>
                              <input
                                type="text"
                                value={editSongEndInput}
                                onChange={(e) => {
                                  setEditSongEndInput(e.target.value);
                                  setEditFeedback(null);
                                }}
                                placeholder="Ej. 4:49 o vacío = fin"
                                className="w-32 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-white tabular-nums placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
                              />
                            </div>
                          </div>

                          {editFeedback && (
                            <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-[11px] text-rose-300">
                              {editFeedback}
                            </p>
                          )}

                          <div className="flex flex-wrap items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={cancelEditingSong}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:text-white"
                            >
                              <X className="h-3.5 w-3.5" />
                              <span>Cancelar</span>
                            </button>
                            <button
                              type="button"
                              onClick={saveEditingSong}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
                            >
                              <Save className="h-3.5 w-3.5" />
                              <span>Guardar reemplazo</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-[11px] font-bold text-slate-500 tabular-nums">
                                #{idx + 1}
                              </span>
                              <p className="truncate text-sm font-semibold text-white">
                                {song.title}{" "}
                                <span className="font-normal text-slate-400">
                                  — {song.artist}
                                </span>
                              </p>
                              {isCurrentlyPlaying && (
                                <span className="rounded-full bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                                  Sonando
                                </span>
                              )}
                              {isBlockedVideo && (
                                <span
                                  title="El propietario en YouTube bloqueó la reproducción incrustada de este video. Reemplaza la URL por otra versión."
                                  className="rounded-full bg-rose-500/20 border border-rose-500/40 px-2 py-0.5 text-[10px] font-bold text-rose-300"
                                >
                                  Bloqueado por YouTube
                                </span>
                              )}
                              {hasAlreadyPlayed && (
                                <span
                                  title="Ya sonó en esta fiesta (no se repetirá hasta reiniciar sesión)"
                                  className="rounded-full bg-slate-800/90 border border-slate-700 px-2 py-0.5 text-[10px] font-semibold text-slate-400"
                                >
                                  Ya sonó
                                </span>
                              )}
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                  song.isCustom
                                    ? "bg-amber-500/15 text-amber-300"
                                    : "bg-slate-800 text-slate-400"
                                }`}
                              >
                                {song.isCustom ? "Tuya" : "Base"}
                              </span>
                            </div>

                            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
                              <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                                {GENRE_LABELS[song.genre]}
                              </span>
                              <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] font-bold text-slate-200 tabular-nums">
                                E{song.energy}/10
                              </span>
                              {isMixSegment && (
                                <span
                                  title={
                                    effectiveEndSeconds !== null
                                      ? `Segmento independiente: inicia en ${formatStartSeconds(song.startSeconds)} y mezcla a la siguiente al llegar a ${formatStartSeconds(effectiveEndSeconds)}`
                                      : `Inicia en ${formatStartSeconds(song.startSeconds)} hasta el final del video`
                                  }
                                  className="rounded bg-sky-500/15 border border-sky-500/30 px-2 py-0.5 text-[11px] font-semibold text-sky-300 tabular-nums"
                                >
                                  {formatStartSeconds(song.startSeconds)} →{" "}
                                  {effectiveEndSeconds !== null
                                    ? formatStartSeconds(effectiveEndSeconds)
                                    : "fin"}
                                </span>
                              )}
                              <span className="text-[11px] text-slate-500">
                                {MOMENT_LABELS[song.moment]}
                              </span>
                              <span className="text-slate-700">•</span>
                              <a
                                href={song.url}
                                target="_blank"
                                rel="noreferrer"
                                className="truncate max-w-[300px] text-[11px] text-slate-400 underline-offset-2 hover:text-emerald-300 hover:underline"
                                title={song.url}
                              >
                                {song.url}
                              </a>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {hasAlreadyPlayed ? (
                              <button
                                type="button"
                                onClick={() => reEnableSong(song.id)}
                                title="Quitar de 'Ya sonó' para que pueda volver a reproducirse más adelante"
                                className="inline-flex items-center gap-1 rounded-lg border border-sky-500/45 bg-sky-500/15 px-2.5 py-1.5 text-xs font-semibold text-sky-200 transition hover:bg-sky-500/25"
                              >
                                <RotateCcw className="h-3 w-3" />
                                <span>Habilitar</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => queueSongNext(song.id)}
                                disabled={isCurrentlyPlaying}
                                title={
                                  isCurrentlyPlaying
                                    ? "Esta canción está sonando ahora"
                                    : "Poner como siguiente en cola"
                                }
                                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                                  isCurrentlyPlaying
                                    ? "cursor-not-allowed border-slate-800 bg-slate-950/60 text-slate-600"
                                    : "border-slate-700 bg-slate-900 text-slate-200 hover:border-emerald-500/50 hover:text-emerald-300"
                                }`}
                              >
                                <Play className="h-3 w-3 fill-current" />
                                <span>Siguiente</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => startEditingSong(song)}
                              title="Reemplazar URL o editar canción"
                              className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2.5 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/20"
                            >
                              <Pencil className="h-3 w-3" />
                              <span>Reemplazar</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (editingSongId === song.id) {
                                  cancelEditingSong();
                                }
                                deleteSong(song.id);
                              }}
                              title="Eliminar del catálogo"
                              className="inline-flex items-center justify-center rounded-lg border border-rose-500/30 bg-rose-500/10 p-1.5 text-rose-300 transition hover:bg-rose-500/20"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </section>
      )}

      {/* PESTAÑA 3: CONTEXTO PERSONALIZADO DEL LOCUTOR PERUANO */}
      {activeTab === "locutor" && (
        <section className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 p-4 sm:p-6">
          {/* Barra compacta de reproducción en vivo */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/80 px-4 py-3">
            <div className="flex items-center gap-3 min-w-0">
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  isPlaying ? "bg-emerald-400 animate-pulse" : "bg-slate-500"
                }`}
              />
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                  {directorStatusLabel}
                </p>
                <p className="truncate text-sm font-semibold text-white">
                  {currentSong
                    ? `${currentSong.title} — ${currentSong.artist}`
                    : "Sin pista seleccionada"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleTogglePlay}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
              >
                {isPlaying ? (
                  <>
                    <Pause className="h-3.5 w-3.5 fill-current" />
                    <span>Pausar</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Reproducir</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("cabina")}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-emerald-300 transition hover:border-emerald-500/50"
              >
                Volver a Cabina
              </button>
            </div>
          </div>

          {/* Tarjeta principal: Contexto personalizado del Locutor */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-white">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                  <Megaphone className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold uppercase tracking-wider">
                    Contexto Personalizado del Locutor
                  </h2>
                  <p className="text-xs text-slate-400">
                    Estilo peruano bien coloquial, irónico y chacotero de casa
                    (inspirado en Jorge Luna) — cruza estos datos con lo que ve
                    en la sala sin sonar formal ni repetir muletillas
                  </p>
                </div>
              </div>
              <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-300">
                Guardado automático
              </span>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="tab-announcer-context"
                className="block text-xs font-semibold text-slate-200"
              >
                ¿Qué debe saber el locutor sobre esta fiesta?
              </label>
              <textarea
                id="tab-announcer-context"
                rows={6}
                maxLength={600}
                value={announcerContext}
                onChange={(e) => handleAnnouncerContextChange(e.target.value)}
                placeholder="Ej. Es el cumpleaños de Lucho (cumple 30), le dicen 'El Gato'. Vino su familia de Arequipa, a la 1am sale el aguadito bien caliente y el que no baila no repite torta..."
                className="w-full resize-none rounded-xl border border-slate-700 bg-slate-950 px-4 py-3 text-sm leading-relaxed text-white placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-medium text-slate-400">
                    Plantillas rápidas:
                  </span>
                  {ANNOUNCER_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => handleAnnouncerContextChange(preset.text)}
                      className="rounded-full border border-slate-700 bg-slate-950 px-3 py-1 text-xs font-semibold text-slate-300 transition hover:border-emerald-500/50 hover:text-emerald-200"
                    >
                      + {preset.label}
                    </button>
                  ))}
                  {announcerContext.trim().length > 0 && (
                    <button
                      type="button"
                      onClick={() => handleAnnouncerContextChange("")}
                      className="rounded-full border border-rose-500/35 bg-rose-500/10 px-3 py-1 text-xs font-semibold text-rose-300 transition hover:bg-rose-500/20"
                    >
                      Limpiar texto
                    </button>
                  )}
                </div>
                <span className="text-xs text-slate-500 tabular-nums">
                  {announcerContext.length}/600
                </span>
              </div>
            </div>
          </div>

          {/* Configuración de Voz del Locutor Peruano (Fase 3) */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-white">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                  <Mic className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold uppercase tracking-wider">
                    Voz del Locutor y Audio Ducking
                  </h2>
                  <p className="text-xs text-slate-400">
                    Baja la música automáticamente al 20% cuando habla y vuelve
                    a subir al terminar
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => {
                  const next = !voiceEnabled;
                  setVoiceEnabled(next);
                  if (!next && isVoiceSpeaking) stopDjVoice();
                }}
                className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                  voiceEnabled
                    ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                    : "border-slate-700 bg-slate-950 text-slate-400"
                }`}
              >
                {voiceEnabled ? (
                  <Mic className="h-3.5 w-3.5 text-emerald-400" />
                ) : (
                  <MicOff className="h-3.5 w-3.5" />
                )}
                <span>{voiceEnabled ? "Voz activada" : "Voz desactivada"}</span>
              </button>
            </div>

            {/* Selector de motor: Gemini Flash Lite TTS vs Navegador $0 */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => setVoiceProvider("gemini_tts")}
                className={`rounded-xl border p-3.5 text-left transition ${
                  voiceProvider === "gemini_tts"
                    ? "border-emerald-400 bg-emerald-500/15"
                    : "border-slate-800 bg-slate-950/70 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-white">
                    Gemini 3.8 Flash Lite TTS
                  </span>
                  <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                    Recomendada
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  Acento peruano criollo expresivo usando tu misma API Key de
                  Gemini (costo mínimo + respaldo automático).
                </p>
              </button>

              <button
                type="button"
                onClick={() => setVoiceProvider("browser_free")}
                className={`rounded-xl border p-3.5 text-left transition ${
                  voiceProvider === "browser_free"
                    ? "border-emerald-400 bg-emerald-500/15"
                    : "border-slate-800 bg-slate-950/70 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-white">
                    Voz del Navegador (Web Speech)
                  </span>
                  <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                    $0 • Sin API
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-slate-400">
                  100% gratis sin consumir API. En Microsoft Edge en Windows usa
                  voces naturales de Perú gratis.
                </p>
              </button>
            </div>

            {/* Selección de voz (para Gemini TTS) */}
            {voiceProvider === "gemini_tts" && (
              <div className="space-y-2">
                <span className="block text-xs font-semibold text-slate-200">
                  Voz del animador
                </span>
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                  {DJ_VOICE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setVoiceId(opt.id)}
                      className={`rounded-xl border p-3 text-left transition ${
                        voiceId === opt.id
                          ? "border-emerald-400 bg-emerald-500/15 text-white"
                          : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700"
                      }`}
                    >
                      <p className="text-xs font-bold">{opt.label}</p>
                      <p className="mt-0.5 text-[10px] text-emerald-300/90">
                        {opt.gender}
                      </p>
                      <p className="mt-1 text-[11px] text-slate-400">
                        {opt.style}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Volumen de voz, Cooldown y Efecto Micrófono DJ */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300">
                    Volumen de voz
                  </span>
                  <span className="font-bold text-white tabular-nums">
                    {voiceVolume}%
                  </span>
                </div>
                <input
                  type="range"
                  min={30}
                  max={100}
                  value={voiceVolume}
                  onChange={(e) => setVoiceVolume(Number(e.target.value))}
                  className="dj-slider w-full"
                />
              </div>

              <div className="space-y-1.5 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                <span className="block text-xs font-medium text-slate-300">
                  Pausa mínima entre frases
                </span>
                <div className="flex items-center gap-1.5">
                  {VOICE_COOLDOWN_OPTIONS_SEC.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setVoiceCooldownSec(sec)}
                      className={`flex-1 rounded-lg border py-1.5 text-xs font-semibold tabular-nums transition ${
                        voiceCooldownSec === sec
                          ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-200"
                          : "border-slate-800 bg-slate-900 text-slate-400 hover:text-white"
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                <span className="text-xs font-medium text-slate-300">
                  Filtro Micrófono DJ
                </span>
                <button
                  type="button"
                  onClick={() => setBoothMicFx((prev) => !prev)}
                  className={`mt-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                    boothMicFx
                      ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-200"
                      : "border-slate-700 bg-slate-900 text-slate-400"
                  }`}
                >
                  {boothMicFx ? "Cabina Club: ON" : "Audio plano: OFF"}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3">
              <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                <span>
                  Habla automáticamente en:{" "}
                  <strong className="text-emerald-300">
                    {voiceCaptureSummary}
                  </strong>
                  .
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab("configuracion")}
                  className="text-emerald-300 underline underline-offset-2 hover:text-emerald-200"
                >
                  Cambiar en Configuración
                </button>
              </div>

              <div className="flex items-center gap-2">
                {isVoiceSpeaking || isVoiceLoading ? (
                  <button
                    type="button"
                    onClick={stopDjVoice}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/50 bg-rose-500/15 px-4 py-2 text-xs font-bold text-rose-200 transition hover:bg-rose-500/25"
                  >
                    {isVoiceLoading ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Square className="h-3.5 w-3.5 fill-current" />
                    )}
                    <span>
                      {isVoiceLoading ? "Sintetizando..." : "Detener voz"}
                    </span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void speakDjLine(
                        lastVibe?.djComment?.trim() ||
                          lastSpokenScript?.comment ||
                          SAMPLE_PERUVIAN_LINE,
                        { force: true, energyHint: targetEnergy }
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    <span>Probar voz ahora (con Ducking)</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Vista previa del último guion del Locutor Peruano */}
          <div className="rounded-2xl border border-emerald-500/35 bg-gradient-to-r from-emerald-950/50 via-slate-900 to-slate-900 p-5 sm:p-6 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-emerald-300">
                <MessageSquareQuote className="h-4 w-4" />
                <h3 className="text-sm font-bold uppercase tracking-wider">
                  Último guion generado por el Locutor Peruano
                </h3>
              </div>

              <button
                type="button"
                onClick={() => void analyzeVibeNow()}
                disabled={!hasVisualSource || isAnalyzing}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {isAnalyzing ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>Generando...</span>
                  </>
                ) : (
                  <>
                    <ScanEye className="h-3.5 w-3.5" />
                    <span>Probar locutor con foto/cámara</span>
                  </>
                )}
              </button>
            </div>

            {lastSpokenScript ? (
              <div className="space-y-2">
                <p className="text-base font-semibold italic text-white leading-relaxed">
                  &ldquo;{lastSpokenScript.comment}&rdquo;
                </p>
                <p className="text-xs text-slate-400">
                  Basado en: {lastSpokenScript.summary} (
                  {formatAnalysisTime(lastSpokenScript.timestamp)})
                </p>
              </div>
            ) : (
              <p className="text-xs text-slate-400">
                Aún no se ha generado ningún guion. Enciende la cámara o sube
                una foto en la pestaña <strong className="text-white">Cabina en Vivo</strong> y pulsa{" "}
                <strong className="text-white">Probar locutor con foto/cámara</strong>.
              </p>
            )}
          </div>
        </section>
      )}

      {/* PESTAÑA 4: CONFIGURACIÓN DEL SISTEMA */}
      {activeTab === "configuracion" && (
        <section className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-5 p-4 sm:p-6">
          {/* Barra compacta de reproducción en vivo */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-slate-900/80 px-4 py-3">
            <div className="flex items-center gap-3 min-w-0">
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  isPlaying ? "bg-emerald-400 animate-pulse" : "bg-slate-500"
                }`}
              />
              <div className="min-w-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                  {directorStatusLabel}
                </p>
                <p className="truncate text-sm font-semibold text-white">
                  {currentSong
                    ? `${currentSong.title} — ${currentSong.artist}`
                    : "Sin pista seleccionada"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handleTogglePlay}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
              >
                {isPlaying ? (
                  <>
                    <Pause className="h-3.5 w-3.5 fill-current" />
                    <span>Pausar</span>
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Reproducir</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("cabina")}
                className="rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-emerald-300 transition hover:border-emerald-500/50"
              >
                Volver a Cabina
              </button>
            </div>
          </div>

          {/* Tarjeta principal: Cronograma de capturas del Director DJ IA */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-white">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                  <Clock className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold uppercase tracking-wider">
                    Tiempos de Captura — Director DJ IA
                  </h2>
                  <p className="text-xs text-slate-400">
                    Define en qué segundo de cada canción se toman las 3 fotos
                    de análisis y el veredicto final (guardado automático)
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() =>
                  handleCaptureScheduleChange(
                    DEFAULT_CAPTURE_SCHEDULE,
                    "Tiempos de captura restaurados a valores originales"
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-300 transition hover:border-amber-500/50 hover:text-amber-200"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Restaurar 0:15 → 1:00 → 2:00</span>
              </button>
            </div>

            {/* Vista visual del cronograma activo */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400">
                    Foto 1/3 • Inicio
                  </span>
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-bold text-emerald-300 tabular-nums">
                    {formatScheduleMark(captureSchedule.capture1Sec)}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Espera{" "}
                  <strong className="text-slate-200 tabular-nums">
                    {captureSchedule.capture1Sec}s
                  </strong>{" "}
                  desde que arranca la pista (nunca corta la canción).
                </p>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-3.5 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-sky-400">
                    Foto 2/3 • Seguimiento
                  </span>
                  <span className="rounded-full bg-sky-500/15 px-2 py-0.5 text-xs font-bold text-sky-300 tabular-nums">
                    {formatScheduleMark(captureSchedule.capture2Sec)}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Espera{" "}
                  <strong className="text-slate-200 tabular-nums">
                    +{captureSchedule.capture2Sec - captureSchedule.capture1Sec}s
                  </strong>{" "}
                  tras la Foto 1 (sigue sonando).
                </p>
              </div>

              <div className="rounded-xl border border-amber-500/30 bg-amber-950/15 p-3.5 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
                    Foto 3/3 • Veredicto
                  </span>
                  <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-xs font-bold text-amber-200 tabular-nums">
                    {formatScheduleMark(captureSchedule.capture3Sec)}
                  </span>
                </div>
                <p className="text-[11px] text-slate-400">
                  Espera{" "}
                  <strong className="text-slate-200 tabular-nums">
                    +{captureSchedule.capture3Sec - captureSchedule.capture2Sec}s
                  </strong>{" "}
                  tras la Foto 2 (decide si mantiene o cambia).
                </p>
              </div>
            </div>

            {/* Preajustes rápidos */}
            <div className="space-y-2">
              <span className="block text-xs font-semibold text-slate-200">
                Preajustes rápidos
              </span>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {CAPTURE_SCHEDULE_PRESETS.map((preset) => {
                  const isActive =
                    captureSchedule.capture1Sec ===
                      preset.schedule.capture1Sec &&
                    captureSchedule.capture2Sec ===
                      preset.schedule.capture2Sec &&
                    captureSchedule.capture3Sec ===
                      preset.schedule.capture3Sec;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() =>
                        handleCaptureScheduleChange(
                          preset.schedule,
                          `Preajuste aplicado: ${preset.label}`
                        )
                      }
                      className={`rounded-xl border p-3 text-left transition ${
                        isActive
                          ? "border-emerald-400 bg-emerald-500/15 text-white"
                          : "border-slate-800 bg-slate-950/70 text-slate-300 hover:border-slate-700"
                      }`}
                    >
                      <p className="text-xs font-bold">{preset.label}</p>
                      <p className="mt-0.5 text-[11px] font-semibold text-emerald-300 tabular-nums">
                        {formatScheduleRange(preset.schedule)}
                      </p>
                      <p className="mt-1 text-[10px] text-slate-400">
                        {preset.desc}
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Controles manuales precisos por cada captura */}
            <div className="space-y-4 border-t border-slate-800/80 pt-4">
              <span className="block text-xs font-semibold text-slate-200">
                Ajuste manual personalizado (en segundos acumulados desde el
                inicio de la canción)
              </span>

              {/* Foto 1 */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="cfg-capture-1"
                    className="text-xs font-semibold text-slate-200"
                  >
                    Foto 1/3 (Primera lectura)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="cfg-capture-1"
                      type="number"
                      min={5}
                      max={300}
                      value={captureSchedule.capture1Sec}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          handleCaptureScheduleChange({ capture1Sec: val });
                        }
                      }}
                      className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-right text-xs font-bold text-white tabular-nums focus:border-emerald-500 focus:outline-none"
                    />
                    <span className="text-xs text-slate-400">seg</span>
                    <span className="w-12 text-right text-xs font-bold text-emerald-300 tabular-nums">
                      ({formatScheduleMark(captureSchedule.capture1Sec)})
                    </span>
                  </div>
                </div>
                <input
                  type="range"
                  min={5}
                  max={120}
                  step={5}
                  value={Math.min(120, captureSchedule.capture1Sec)}
                  onChange={(e) =>
                    handleCaptureScheduleChange({
                      capture1Sec: Number(e.target.value),
                    })
                  }
                  className="dj-slider w-full"
                />
              </div>

              {/* Foto 2 */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="cfg-capture-2"
                    className="text-xs font-semibold text-slate-200"
                  >
                    Foto 2/3 (Seguimiento — mínimo{" "}
                    {captureSchedule.capture1Sec + 5}s)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="cfg-capture-2"
                      type="number"
                      min={captureSchedule.capture1Sec + 5}
                      max={480}
                      value={captureSchedule.capture2Sec}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          handleCaptureScheduleChange({ capture2Sec: val });
                        }
                      }}
                      className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-right text-xs font-bold text-white tabular-nums focus:border-emerald-500 focus:outline-none"
                    />
                    <span className="text-xs text-slate-400">seg</span>
                    <span className="w-12 text-right text-xs font-bold text-sky-300 tabular-nums">
                      ({formatScheduleMark(captureSchedule.capture2Sec)})
                    </span>
                  </div>
                </div>
                <input
                  type="range"
                  min={captureSchedule.capture1Sec + 5}
                  max={240}
                  step={5}
                  value={Math.min(240, captureSchedule.capture2Sec)}
                  onChange={(e) =>
                    handleCaptureScheduleChange({
                      capture2Sec: Number(e.target.value),
                    })
                  }
                  className="dj-slider w-full"
                />
              </div>

              {/* Foto 3 */}
              <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="cfg-capture-3"
                    className="text-xs font-semibold text-slate-200"
                  >
                    Foto 3/3 (Veredicto — mínimo{" "}
                    {captureSchedule.capture2Sec + 5}s)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="cfg-capture-3"
                      type="number"
                      min={captureSchedule.capture2Sec + 5}
                      max={600}
                      value={captureSchedule.capture3Sec}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val)) {
                          handleCaptureScheduleChange({ capture3Sec: val });
                        }
                      }}
                      className="w-20 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-right text-xs font-bold text-white tabular-nums focus:border-emerald-500 focus:outline-none"
                    />
                    <span className="text-xs text-slate-400">seg</span>
                    <span className="w-12 text-right text-xs font-bold text-amber-300 tabular-nums">
                      ({formatScheduleMark(captureSchedule.capture3Sec)})
                    </span>
                  </div>
                </div>
                <input
                  type="range"
                  min={captureSchedule.capture2Sec + 5}
                  max={300}
                  step={5}
                  value={Math.min(300, captureSchedule.capture3Sec)}
                  onChange={(e) =>
                    handleCaptureScheduleChange({
                      capture3Sec: Number(e.target.value),
                    })
                  }
                  className="dj-slider w-full"
                />
              </div>
            </div>
          </div>

          {/* Tarjeta 2: ¿En qué capturas habla el Locutor IA? */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-white">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                  <Mic className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold uppercase tracking-wider">
                    Intervenciones del Locutor por Captura
                  </h2>
                  <p className="text-xs text-slate-400">
                    Elige en qué fotos genera frase y habla. En las capturas
                    desactivadas la IA no genera texto del locutor para no
                    gastar frases ni repetir bromas.
                  </p>
                </div>
              </div>
              <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-300">
                Activo: {voiceCaptureSummary}
              </span>
            </div>

            {/* 3 Toggles independientes por foto */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {(
                [
                  {
                    key: "capture1" as const,
                    label: "Foto 1/3",
                    mark: formatScheduleMark(captureSchedule.capture1Sec),
                    role: "Primera lectura",
                  },
                  {
                    key: "capture2" as const,
                    label: "Foto 2/3",
                    mark: formatScheduleMark(captureSchedule.capture2Sec),
                    role: "Seguimiento",
                  },
                  {
                    key: "capture3" as const,
                    label: "Foto 3/3 • Veredicto",
                    mark: formatScheduleMark(captureSchedule.capture3Sec),
                    role: "Decisión final",
                  },
                ] as const
              ).map((item) => {
                const active = voiceCaptureConfig[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() =>
                      handleVoiceCaptureConfigChange({ [item.key]: !active })
                    }
                    className={`rounded-xl border p-3.5 text-left transition ${
                      active
                        ? "border-emerald-400 bg-emerald-500/15 text-white shadow-sm"
                        : "border-slate-800 bg-slate-950/75 text-slate-400 hover:border-slate-700 hover:text-slate-200"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold">{item.label}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${
                          active
                            ? "bg-emerald-500/25 text-emerald-200"
                            : "bg-slate-800 text-slate-500"
                        }`}
                      >
                        {item.mark}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400">
                      {item.role}
                    </p>
                    <div className="mt-2.5 flex items-center gap-1.5 text-[11px] font-semibold">
                      {active ? (
                        <>
                          <Mic className="h-3.5 w-3.5 text-emerald-400" />
                          <span className="text-emerald-300">
                            Genera frase y habla
                          </span>
                        </>
                      ) : (
                        <>
                          <MicOff className="h-3.5 w-3.5 text-slate-500" />
                          <span className="text-slate-500">
                            Silenciosa (sin texto)
                          </span>
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Preajustes rápidos en 1 clic */}
            <div className="space-y-2">
              <span className="block text-xs font-semibold text-slate-200">
                Preajustes rápidos
              </span>
              <div className="flex flex-wrap gap-2">
                {VOICE_CAPTURE_PRESETS.map((preset) => {
                  const isActive =
                    voiceCaptureConfig.capture1 === preset.config.capture1 &&
                    voiceCaptureConfig.capture2 === preset.config.capture2 &&
                    voiceCaptureConfig.capture3 === preset.config.capture3;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      title={preset.desc}
                      onClick={() =>
                        handleVoiceCaptureConfigChange(
                          preset.config,
                          preset.label
                        )
                      }
                      className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                        isActive
                          ? "border-emerald-400 bg-emerald-500/20 text-white"
                          : "border-slate-800 bg-slate-950/75 text-slate-300 hover:border-slate-700 hover:text-white"
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Tarjeta 3: Rotación de Géneros (Tandas DJ) */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-2.5 text-white">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                  <ListMusic className="h-4 w-4" />
                </div>
                <div>
                  <h2 className="text-base font-bold uppercase tracking-wider">
                    Rotación de Géneros (Tandas DJ)
                  </h2>
                  <p className="text-xs text-slate-400">
                    Evita quedarse pegado en 1 o 2 ritmos: completa una tanda
                    corta y rota automáticamente a los géneros pendientes con
                    canciones disponibles (Cumbia, Salsa, Merengue, Chicha,
                    etc.).
                  </p>
                </div>
              </div>
              <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-3 py-1 text-xs font-semibold text-emerald-300 tabular-nums">
                {genreTandaSize === 1
                  ? "1 tema por género"
                  : `Tandas de ${genreTandaSize} temas`}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {(
                [
                  {
                    size: 1 as GenreTandaSize,
                    label: "Cambiar cada canción (1)",
                    desc: "Máxima variedad: rota a otro género en cada pista.",
                  },
                  {
                    size: 2 as GenreTandaSize,
                    label: "Tandas de 2 canciones",
                    desc: "Recomendado: aprovecha la vibra 2 temas y rota a un ritmo fresco.",
                  },
                  {
                    size: 3 as GenreTandaSize,
                    label: "Tandas de 3 canciones",
                    desc: "Bloques más largos por género antes de rotar.",
                  },
                ] as const
              ).map((opt) => {
                const active = genreTandaSize === opt.size;
                return (
                  <button
                    key={opt.size}
                    type="button"
                    onClick={() => setGenreTandaSize(opt.size)}
                    className={`rounded-xl border p-3.5 text-left transition ${
                      active
                        ? "border-emerald-400 bg-emerald-500/15 text-white shadow-sm"
                        : "border-slate-800 bg-slate-950/75 text-slate-300 hover:border-slate-700 hover:text-white"
                    }`}
                  >
                    <p className="text-xs font-bold">{opt.label}</p>
                    <p className="mt-1 text-[11px] text-slate-400">
                      {opt.desc}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Tarjeta secundaria: Mezcla y Transiciones DJ */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/90 p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-white">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-500/30 bg-emerald-500/15 text-emerald-400">
                <SlidersHorizontal className="h-4 w-4" />
              </div>
              <div>
                <h2 className="text-base font-bold uppercase tracking-wider">
                  Mezcla y Transiciones DJ
                </h2>
                <p className="text-xs text-slate-400">
                  Ajusta la duración del crossfade entre pistas y el estilo de
                  efectos de transición
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                <span className="block text-xs font-semibold text-slate-200">
                  Duración del Crossfade
                </span>
                <div className="flex items-center gap-2">
                  {CROSSFADE_OPTIONS_SEC.map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setCrossfadeSeconds(sec)}
                      className={`flex-1 rounded-lg border py-2 text-xs font-bold tabular-nums transition ${
                        crossfadeSeconds === sec
                          ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-200"
                          : "border-slate-800 bg-slate-900 text-slate-400 hover:text-white"
                      }`}
                    >
                      {sec} segundos
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2 rounded-xl border border-slate-800 bg-slate-950/70 p-3.5">
                <span className="block text-xs font-semibold text-slate-200">
                  Estilo de Transición DJ
                </span>
                <div className="flex items-center gap-2">
                  {TRANSITION_STYLE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      title={opt.desc}
                      onClick={() => setTransitionStyle(opt.id)}
                      className={`flex-1 rounded-lg border py-2 text-xs font-bold transition ${
                        transitionStyle === opt.id
                          ? "border-emerald-500/60 bg-emerald-500/20 text-emerald-200"
                          : "border-slate-800 bg-slate-900 text-slate-400 hover:text-white"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
