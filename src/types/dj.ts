export type Genre =
  | "cumbia"
  | "chicha"
  | "salsa"
  | "reggaeton"
  | "merengue"
  | "pop_latino"
  | "rock_espanol"
  | "hora_loca"
  | "carnavales"
  | "santiagos"
  | "techno"
  | "pachanga";

export type PartyMoment =
  | "previa"
  | "calentamiento"
  | "fiesta"
  | "hora_loca"
  | "cierre";

export interface Song {
  id: string;
  url: string;
  title: string;
  artist: string;
  genre: Genre;
  energy: number; // 1 a 10
  moment: PartyMoment;
  startSeconds?: number;
  endSeconds?: number;
}

export interface ResolvedSong extends Song {
  youtubeId: string;
  startSeconds: number;
  endSeconds?: number;
  isCustom?: boolean;
}

export type AgeGroup = "ninos" | "jovenes" | "adultos" | "mixto" | "vacio";

export type PartyActivity =
  | "bailando"
  | "conversando"
  | "comiendo"
  | "sentados"
  | "vacio";

export type DancefloorFill =
  | "vacio"
  | "pocos"
  | "medio"
  | "casi_lleno"
  | "lleno";

export type CheckStage =
  | "initial"
  | "capture_1"
  | "capture_2"
  | "verdict_3"
  | "monitor_4_plus";

export type DjAction = "keep_playing" | "skip_now";

export type QueueStrategy = "maintain_streak" | "rescue_next" | "switch_now";

export interface CaptureSnapshot {
  captureNumber: number;
  checkStage: CheckStage;
  peopleCount: number;
  dancingCount: number;
  dancefloorFill: DancefloorFill;
  activity: PartyActivity;
  detectedEnergy: number;
  vibeSummary: string;
  timestamp: string;
}

export interface GenrePerformanceStat {
  genre: Genre;
  samples: number;
  maxDancingCount: number;
  avgDancingRatio: number; // 0 a 1
  avgEnergy: number; // 1 a 10
  peakHits: number; // veces con >=50% bailando o pista casi llena/llena
  score: number; // 0 a 100
  lastUpdated: string;
}

export interface VibeAnalysis {
  peopleCount: number;
  dancingCouples: number; // mínimo 1 pareja junta bailando para considerar baile real
  dancingCount: number;
  dancefloorFill: DancefloorFill;
  ageGroup: AgeGroup;
  activity: PartyActivity;
  detectedEnergy: number; // 1 a 10
  recommendedEnergy: number; // 1 a 10
  recommendedGenres: string[]; // subconjunto de allowedGenres
  vibeSummary: string; // resumen corto de 1 línea de lo que vio la cámara
  djComment: string; // frase corta para el animador (se usará en voz en Fase 3)
  action: DjAction;
  queueStrategy: QueueStrategy;
  reason: string;
  timestamp: string;
}

export interface VoiceCaptureConfig {
  capture1: boolean; // Foto 1/3
  capture2: boolean; // Foto 2/3
  capture3: boolean; // Foto 3/3 (Veredicto)
}

export interface AnalyzeVibeRequest {
  imageBase64: string;
  eventContext: string;
  announcerContext?: string;
  recentDjComments?: string[];
  generateDjComment?: boolean;
  currentSong: {
    title: string;
    artist: string;
    genre: string;
    energy: number;
  } | null;
  allowedGenres: string[];
  unexploredGenres?: string[];
  previousAnalysis?: VibeAnalysis | null;
  captureHistory?: CaptureSnapshot[];
  sessionMemory?: GenrePerformanceStat[];
  checkStage?: CheckStage;
  captureNumber?: number;
}

export type SystemLogLevel = "info" | "warning" | "error" | "success";

export interface SystemLogEntry {
  id: string;
  timestamp: string;
  message: string;
  level: SystemLogLevel;
}

export const ALL_GENRES: readonly Genre[] = [
  "cumbia",
  "chicha",
  "salsa",
  "reggaeton",
  "merengue",
  "pop_latino",
  "rock_espanol",
  "hora_loca",
  "carnavales",
  "santiagos",
  "techno",
  "pachanga",
] as const;

export const GENRE_LABELS: Record<Genre, string> = {
  cumbia: "Cumbia",
  chicha: "Chicha",
  salsa: "Salsa",
  reggaeton: "Reggaetón",
  merengue: "Merengue",
  pop_latino: "Pop Latino",
  rock_espanol: "Rock Español",
  hora_loca: "Hora Loca",
  carnavales: "Carnavales",
  santiagos: "Santiagos",
  techno: "Techno",
  pachanga: "Pachanga",
};

export const MOMENT_LABELS: Record<PartyMoment, string> = {
  previa: "Previa",
  calentamiento: "Calentamiento",
  fiesta: "Fiesta",
  hora_loca: "Hora Loca",
  cierre: "Cierre",
};

export const AGE_GROUP_LABELS: Record<AgeGroup, string> = {
  ninos: "Niños",
  jovenes: "Jóvenes",
  adultos: "Adultos",
  mixto: "Mixto / Familiar",
  vacio: "Sin personas",
};

export const ACTIVITY_LABELS: Record<PartyActivity, string> = {
  bailando: "Bailando",
  conversando: "Conversando",
  comiendo: "Comiendo",
  sentados: "Sentados",
  vacio: "Sala vacía",
};

export const DANCEFLOOR_FILL_LABELS: Record<DancefloorFill, string> = {
  vacio: "Vacía",
  pocos: "Grupito",
  medio: "Media pista",
  casi_lleno: "Casi llena",
  lleno: "Pista llena",
};

export const CHECK_STAGE_LABELS: Record<CheckStage, string> = {
  initial: "Lectura manual",
  capture_1: "Captura 1/3",
  capture_2: "Captura 2/3",
  verdict_3: "Captura 3/3 (Veredicto)",
  monitor_4_plus: "Monitoreo 4ta+ foto",
};

export type DjVoiceProvider = "gemini_tts" | "browser_free";

export type DjVoiceId = "Puck" | "Fenrir" | "Aoede" | "Kore";

export interface DjVoiceOption {
  id: DjVoiceId;
  label: string;
  gender: string;
  style: string;
}

export const DJ_VOICE_OPTIONS: readonly DjVoiceOption[] = [
  {
    id: "Puck",
    label: "Puck (Animador Criollo)",
    gender: "Masculina",
    style: "Pícara, ágil y fiestera",
  },
  {
    id: "Fenrir",
    label: "Fenrir (Cabina Club)",
    gender: "Masculina",
    style: "Grave, potente de discoteca",
  },
  {
    id: "Aoede",
    label: "Aoede (Animadora)",
    gender: "Femenina",
    style: "Alegre, fresca y expresiva",
  },
  {
    id: "Kore",
    label: "Kore (Locutora Pro)",
    gender: "Femenina",
    style: "Clara, carismática y firme",
  },
] as const;

