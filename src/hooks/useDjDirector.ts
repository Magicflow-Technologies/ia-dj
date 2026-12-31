"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  DANCEFLOOR_FILL_LABELS,
  type CaptureSnapshot,
  type CheckStage,
  type ResolvedSong,
  type SystemLogLevel,
  type VibeAnalysis,
} from "@/types/dj";

export type DjDirectorStage =
  | "IDLE"
  | "WAITING_SONG_START"
  | "WAITING_CAPTURE"
  | "ANALYZING_CAPTURE"
  | "DONE_FOR_SONG"
  | "SKIPPING_FADEOUT";

export interface CaptureSchedule {
  capture1Sec: number; // segundo acumulado para Foto 1/3 (ej. 15 -> 0:15)
  capture2Sec: number; // segundo acumulado para Foto 2/3 (ej. 60 -> 1:00)
  capture3Sec: number; // segundo acumulado para Foto 3/3 Veredicto (ej. 120 -> 2:00)
}

export const DEFAULT_CAPTURE_SCHEDULE: CaptureSchedule = {
  capture1Sec: 15,
  capture2Sec: 60,
  capture3Sec: 120,
};

export function normalizeCaptureSchedule(
  raw?: Partial<CaptureSchedule> | null
): CaptureSchedule {
  const c1 = Math.max(
    5,
    Math.min(
      300,
      Math.round(
        Number.isFinite(raw?.capture1Sec)
          ? Number(raw?.capture1Sec)
          : DEFAULT_CAPTURE_SCHEDULE.capture1Sec
      )
    )
  );
  const rawC2 = Number.isFinite(raw?.capture2Sec)
    ? Math.round(Number(raw?.capture2Sec))
    : DEFAULT_CAPTURE_SCHEDULE.capture2Sec;
  const c2 = Math.max(c1 + 5, Math.min(480, rawC2));
  const rawC3 = Number.isFinite(raw?.capture3Sec)
    ? Math.round(Number(raw?.capture3Sec))
    : DEFAULT_CAPTURE_SCHEDULE.capture3Sec;
  const c3 = Math.max(c2 + 5, Math.min(600, rawC3));

  return {
    capture1Sec: c1,
    capture2Sec: c2,
    capture3Sec: c3,
  };
}

export function formatScheduleMark(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatScheduleRange(schedule: CaptureSchedule): string {
  return `${formatScheduleMark(schedule.capture1Sec)} → ${formatScheduleMark(
    schedule.capture2Sec
  )} → ${formatScheduleMark(schedule.capture3Sec)}`;
}

export interface TrackStartSignal {
  songId: string;
  youtubeId: string;
  seq: number;
}

export interface UseDjDirectorOptions {
  currentSong: ResolvedSong | null;
  trackStartSignal: TrackStartSignal | null;
  isPlaying: boolean;
  autoDjEnabled: boolean;
  hasVisualSource: boolean;
  captureSchedule?: CaptureSchedule;
  onRunStageAnalysis: (params: {
    checkStage: CheckStage;
    captureNumber: number;
    captureHistory: CaptureSnapshot[];
  }) => Promise<VibeAnalysis | null>;
  onKeepPlayingDecision: (analysis: VibeAnalysis) => void;
  onFadeOutAndSkip: (analysis: VibeAnalysis) => Promise<void>;
  onLog: (message: string, level?: SystemLogLevel) => void;
}

export function formatMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function toSnapshot(
  analysis: VibeAnalysis,
  captureNumber: number,
  checkStage: CheckStage
): CaptureSnapshot {
  return {
    captureNumber,
    checkStage,
    peopleCount: analysis.peopleCount,
    dancingCount: analysis.dancingCount,
    dancefloorFill: analysis.dancefloorFill,
    activity: analysis.activity,
    detectedEnergy: analysis.detectedEnergy,
    vibeSummary: analysis.vibeSummary,
    timestamp: analysis.timestamp,
  };
}

function getCheckStageForCapture(captureInSong: 1 | 2 | 3): CheckStage {
  if (captureInSong === 1) return "capture_1";
  if (captureInSong === 2) return "capture_2";
  return "verdict_3";
}

function getWaitSecondsForCapture(
  captureInSong: 1 | 2 | 3,
  schedule: CaptureSchedule
): number {
  if (captureInSong === 1) return Math.max(5, schedule.capture1Sec);
  if (captureInSong === 2) {
    return Math.max(5, schedule.capture2Sec - schedule.capture1Sec);
  }
  return Math.max(5, schedule.capture3Sec - schedule.capture2Sec);
}

export function useDjDirector({
  currentSong,
  trackStartSignal,
  isPlaying,
  autoDjEnabled,
  hasVisualSource,
  captureSchedule = DEFAULT_CAPTURE_SCHEDULE,
  onRunStageAnalysis,
  onKeepPlayingDecision,
  onFadeOutAndSkip,
  onLog,
}: UseDjDirectorOptions) {
  const safeSchedule = normalizeCaptureSchedule(captureSchedule);
  const scheduleRef = useRef<CaptureSchedule>(safeSchedule);
  scheduleRef.current = safeSchedule;

  const [stage, setStage] = useState<DjDirectorStage>("IDLE");
  const [captureInSong, setCaptureInSong] = useState<1 | 2 | 3>(1);
  const [secondsRemaining, setSecondsRemaining] = useState<number>(
    safeSchedule.capture1Sec
  );
  const [captureHistory, setCaptureHistory] = useState<CaptureSnapshot[]>([]);
  const [verdictReason, setVerdictReason] = useState<string | null>(null);
  const [roomMomentum, setRoomMomentum] = useState<
    "unknown" | "warming" | "fire" | "cooling"
  >("unknown");

  const runTokenRef = useRef<number>(0);
  const stageRef = useRef<DjDirectorStage>("IDLE");
  const captureInSongRef = useRef<1 | 2 | 3>(1);
  const captureHistoryRef = useRef<CaptureSnapshot[]>([]);
  const handledTrackSeqRef = useRef<number | null>(null);
  const handledSongIdRef = useRef<string | null>(null);
  const isExecutingRef = useRef<boolean>(false);

  const onRunStageAnalysisRef = useRef(onRunStageAnalysis);
  const onKeepPlayingDecisionRef = useRef(onKeepPlayingDecision);
  const onFadeOutAndSkipRef = useRef(onFadeOutAndSkip);
  const onLogRef = useRef(onLog);

  stageRef.current = stage;
  captureInSongRef.current = captureInSong;
  captureHistoryRef.current = captureHistory;
  onRunStageAnalysisRef.current = onRunStageAnalysis;
  onKeepPlayingDecisionRef.current = onKeepPlayingDecision;
  onFadeOutAndSkipRef.current = onFadeOutAndSkip;
  onLogRef.current = onLog;

  const songId = currentSong?.id ?? null;
  const songTitle = currentSong?.title ?? "";
  const signalSeq = trackStartSignal?.seq ?? null;
  const signalSongId = trackStartSignal?.songId ?? null;

  // 1. Cuando cambia la canción actual (antes de que YouTube confirme que empezó a reproducir)
  useEffect(() => {
    if (!songId || !autoDjEnabled || !hasVisualSource) {
      if (stageRef.current === "SKIPPING_FADEOUT" && autoDjEnabled) {
        return;
      }
      runTokenRef.current += 1;
      handledSongIdRef.current = null;
      handledTrackSeqRef.current = null;
      isExecutingRef.current = false;
      setStage("IDLE");
      setCaptureInSong(1);
      setSecondsRemaining(scheduleRef.current.capture1Sec);
      setCaptureHistory([]);
      setVerdictReason(null);
      setRoomMomentum("unknown");
      return;
    }

    // Si cambió a una nueva canción y YouTube aún no emite onTrackStarted para ella,
    // esperamos en WAITING_SONG_START hasta que arranque la reproducción real.
    if (handledSongIdRef.current !== songId && signalSongId !== songId) {
      runTokenRef.current += 1;
      isExecutingRef.current = false;
      setStage("WAITING_SONG_START");
      setCaptureInSong(1);
      setSecondsRemaining(scheduleRef.current.capture1Sec);
      setCaptureHistory([]);
      setVerdictReason(null);
      setRoomMomentum("unknown");
    }
  }, [songId, signalSongId, autoDjEnabled, hasVisualSource]);

  // 2. Arranca un único ciclo de 3 fotos SOLO cuando YouTube confirma el inicio real de la canción
  useEffect(() => {
    if (!songId || !autoDjEnabled || !hasVisualSource) return;
    if (signalSeq === null || signalSongId !== songId) return;

    // Ya iniciamos (o completamos) el ciclo para este comienzo de canción: NO reiniciar
    if (
      handledTrackSeqRef.current === signalSeq &&
      handledSongIdRef.current === songId
    ) {
      return;
    }

    runTokenRef.current += 1;
    handledTrackSeqRef.current = signalSeq;
    handledSongIdRef.current = songId;
    isExecutingRef.current = false;

    const firstWait = scheduleRef.current.capture1Sec;
    setStage("WAITING_CAPTURE");
    setCaptureInSong(1);
    setSecondsRemaining(firstWait);
    setCaptureHistory([]);
    setVerdictReason(null);
    setRoomMomentum("unknown");

    onLogRef.current(
      `Director DJ: comenzó "${songTitle}" -> Ciclo 3 fotos iniciado (Foto 1/3 en ${formatScheduleMark(
        firstWait
      )}).`,
      "info"
    );
  }, [songId, songTitle, signalSeq, signalSongId, autoDjEnabled, hasVisualSource]);

  // Si el usuario acorta el cronograma en Configuración mientras corre una espera, ajustar secondsRemaining
  useEffect(() => {
    if (stageRef.current !== "WAITING_CAPTURE") return;
    const maxForCurrent = getWaitSecondsForCapture(
      captureInSongRef.current,
      safeSchedule
    );
    setSecondsRemaining((prev) => Math.min(prev, maxForCurrent));
  }, [
    safeSchedule.capture1Sec,
    safeSchedule.capture2Sec,
    safeSchedule.capture3Sec,
    safeSchedule,
  ]);

  const executeActiveCapture = useCallback(async () => {
    if (isExecutingRef.current) return;
    if (stageRef.current !== "WAITING_CAPTURE") return;

    const myToken = runTokenRef.current;
    const mySongId = handledSongIdRef.current;
    const currCap = captureInSongRef.current;
    const currHistory = captureHistoryRef.current;
    const checkStage = getCheckStageForCapture(currCap);

    isExecutingRef.current = true;
    setStage("ANALYZING_CAPTURE");
    setSecondsRemaining(0);

    try {
      const analysis = await onRunStageAnalysisRef.current({
        checkStage,
        captureNumber: currCap,
        captureHistory: currHistory,
      });

      if (runTokenRef.current !== myToken) return;

      // --- FOTO 1/3 Y FOTO 2/3 (SIEMPRE SIGUE SONANDO) ---
      if (currCap === 1 || currCap === 2) {
        if (analysis) {
          const snap = toSnapshot(analysis, currCap, checkStage);
          setCaptureHistory([...currHistory, snap]);
          setVerdictReason(analysis.reason);
          const isFire =
            analysis.dancefloorFill === "casi_lleno" ||
            analysis.dancefloorFill === "lleno";
          setRoomMomentum(
            isFire ? "fire" : analysis.dancingCount > 0 ? "warming" : "unknown"
          );
          onLogRef.current(
            `Foto ${currCap}/3: ${analysis.dancingCount}/${analysis.peopleCount} bailando (${DANCEFLOOR_FILL_LABELS[analysis.dancefloorFill]}). Sigue sonando -> Foto ${currCap + 1}/3.`,
            "info"
          );
        } else {
          onLogRef.current(
            `Foto ${currCap}/3 sin lectura; la canción sigue sonando -> Foto ${currCap + 1}/3.`,
            "warning"
          );
        }

        const nextCap: 2 | 3 = currCap === 1 ? 2 : 3;
        setCaptureInSong(nextCap);
        setSecondsRemaining(
          getWaitSecondsForCapture(nextCap, scheduleRef.current)
        );
        setStage("WAITING_CAPTURE");
        return;
      }

      // --- FOTO 3/3 (VEREDICTO FINAL DE ESTA CANCIÓN) ---
      if (!analysis) {
        setStage("DONE_FOR_SONG");
        setVerdictReason(
          "Sin lectura en 3/3; dejando terminar la canción hasta la siguiente."
        );
        onLogRef.current(
          "Foto 3/3 sin lectura; ciclo cerrado para esta canción hasta que inicie la siguiente.",
          "warning"
        );
        return;
      }

      const snap = toSnapshot(analysis, 3, "verdict_3");
      setCaptureHistory([...currHistory, snap]);
      setVerdictReason(analysis.reason);

      if (analysis.action === "skip_now") {
        setRoomMomentum("cooling");
        setStage("SKIPPING_FADEOUT");
        onLogRef.current(
          `Foto 3/3 (Veredicto) -> NADIE BAILA (${analysis.dancingCount}/${analysis.peopleCount}). Cambiando canción con fade-out 2s: ${analysis.reason}`,
          "warning"
        );

        await onFadeOutAndSkipRef.current(analysis);

        // Si el catálogo solo tenía 1 canción y no cambió songId, cerramos ciclo para no entrar en bucle
        if (
          runTokenRef.current === myToken &&
          handledSongIdRef.current === mySongId
        ) {
          setStage("DONE_FOR_SONG");
        }
        return;
      }

      // Se tomaron las 3 capturas y hay baile: dejamos terminar la canción SIN iniciar otro ciclo hasta la siguiente
      const isOnFire =
        analysis.dancefloorFill === "casi_lleno" ||
        analysis.dancefloorFill === "lleno" ||
        (analysis.peopleCount > 0 &&
          analysis.dancingCount >= Math.ceil(analysis.peopleCount / 2));

      setRoomMomentum(isOnFire ? "fire" : "warming");
      onKeepPlayingDecisionRef.current(analysis);
      setStage("DONE_FOR_SONG");

      onLogRef.current(
        isOnFire
          ? `Foto 3/3 -> PISTA ENCENDIDA (${analysis.dancingCount}/${analysis.peopleCount}, ${DANCEFLOOR_FILL_LABELS[analysis.dancefloorFill]}). Dejando terminar; nuevo ciclo al iniciar la siguiente canción.`
          : `Foto 3/3 -> GRUPITO BAILANDO (${analysis.dancingCount}/${analysis.peopleCount}). Dejando terminar; nuevo ciclo al iniciar la siguiente canción.`,
        "success"
      );
    } finally {
      isExecutingRef.current = false;
    }
  }, []);

  // Reloj de cuenta regresiva: corre SOLO mientras isPlaying === true y stage === WAITING_CAPTURE.
  // Si el usuario pausa la música, el reloj queda pausado sin perder el progreso ni reiniciar el ciclo.
  useEffect(() => {
    if (stage !== "WAITING_CAPTURE" || !isPlaying) {
      return;
    }

    const intervalId = window.setInterval(() => {
      if (isExecutingRef.current) return;

      setSecondsRemaining((prev) => {
        if (prev <= 1) {
          window.setTimeout(() => {
            void executeActiveCapture();
          }, 0);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      window.clearInterval(intervalId);
    };
  }, [stage, isPlaying, executeActiveCapture]);

  const triggerStageNow = useCallback(() => {
    if (stageRef.current !== "WAITING_CAPTURE") return;
    setSecondsRemaining(0);
    void executeActiveCapture();
  }, [executeActiveCapture]);

  const canFastForward = stage === "WAITING_CAPTURE";

  let statusLabel = "En espera";
  if (stage === "WAITING_SONG_START") {
    statusLabel = isPlaying
      ? "Esperando inicio real del video..."
      : "En espera — Dale Play para iniciar el ciclo";
  } else if (stage === "WAITING_CAPTURE") {
    const targetMark =
      captureInSong === 1
        ? formatScheduleMark(safeSchedule.capture1Sec)
        : captureInSong === 2
        ? formatScheduleMark(safeSchedule.capture2Sec)
        : `${formatScheduleMark(safeSchedule.capture3Sec)} • Veredicto`;
    statusLabel = isPlaying
      ? `Foto ${captureInSong}/3 (${targetMark}) en ${formatMmSs(
          secondsRemaining
        )}`
      : `Pausado en Foto ${captureInSong}/3 (${formatMmSs(secondsRemaining)})`;
  } else if (stage === "ANALYZING_CAPTURE") {
    statusLabel = `Analizando Foto ${captureInSong}/3...`;
  } else if (stage === "DONE_FOR_SONG") {
    statusLabel =
      roomMomentum === "fire"
        ? "Pista encendida (3/3 completo) • Esperando siguiente canción"
        : "3/3 capturas completas • Dejando terminar la canción";
  } else if (stage === "SKIPPING_FADEOUT") {
    statusLabel = "Nadie bailó en 3/3 • Cambiando ritmo";
  }

  return {
    stage,
    captureInSong,
    secondsRemaining,
    statusLabel,
    captureHistory,
    verdictReason,
    roomMomentum,
    canFastForward,
    triggerStageNow,
  };
}
