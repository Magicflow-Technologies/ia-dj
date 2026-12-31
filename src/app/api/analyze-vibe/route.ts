import fs from "fs";
import path from "path";
import { NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import type {
  AgeGroup,
  AnalyzeVibeRequest,
  CheckStage,
  DancefloorFill,
  DjAction,
  GenrePerformanceStat,
  PartyActivity,
  QueueStrategy,
  VibeAnalysis,
} from "@/types/dj";

export const runtime = "nodejs";

const DJ_SKILL_PATH = path.join(process.cwd(), "src", "skills", "dj-brain.md");

const VALID_AGE_GROUPS: readonly AgeGroup[] = [
  "ninos",
  "jovenes",
  "adultos",
  "mixto",
  "vacio",
] as const;

const VALID_ACTIVITIES: readonly PartyActivity[] = [
  "bailando",
  "conversando",
  "comiendo",
  "sentados",
  "vacio",
] as const;

const VALID_DANCEFLOOR_FILLS: readonly DancefloorFill[] = [
  "vacio",
  "pocos",
  "medio",
  "casi_lleno",
  "lleno",
] as const;

const VALID_CHECK_STAGES: readonly CheckStage[] = [
  "initial",
  "capture_1",
  "capture_2",
  "verdict_3",
  "monitor_4_plus",
] as const;

const VALID_ACTIONS: readonly DjAction[] = ["keep_playing", "skip_now"] as const;

const VALID_QUEUE_STRATEGIES: readonly QueueStrategy[] = [
  "maintain_streak",
  "rescue_next",
  "switch_now",
] as const;

const MAX_BASE64_LENGTH = 6_000_000;
const MAX_DJ_COMMENT_WORDS = 24;
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const RETRY_DELAYS_MS = [1200, 2500] as const;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getErrorStatusCode(err: unknown): number | null {
  if (err && typeof err === "object" && "status" in err) {
    const status = Number((err as { status?: unknown }).status);
    if (Number.isFinite(status)) return status;
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (msg.includes('"code":503') || msg.includes("UNAVAILABLE")) return 503;
  if (msg.includes('"code":429') || msg.includes("RESOURCE_EXHAUSTED")) return 429;
  if (msg.includes('"code":500') || msg.includes("INTERNAL")) return 500;
  return null;
}

function isTransientGeminiError(err: unknown): boolean {
  const code = getErrorStatusCode(err);
  if (code === 503 || code === 500 || code === 502 || code === 504) {
    return true;
  }
  const msg = (
    err instanceof Error ? err.message : String(err ?? "")
  ).toLowerCase();
  return (
    msg.includes("high demand") ||
    msg.includes("overloaded") ||
    msg.includes("temporarily unavailable") ||
    msg.includes("fetch failed") ||
    msg.includes("etimedout")
  );
}

function loadDjSkillPrompt(): string {
  return fs.readFileSync(DJ_SKILL_PATH, "utf-8").trim();
}

function clampInt(
  value: unknown,
  min: number,
  max: number,
  fallback: number
): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function sanitizeBase64(raw: string): string {
  const trimmed = raw.trim();
  const commaIdx = trimmed.indexOf(",");
  if (trimmed.startsWith("data:") && commaIdx !== -1) {
    return trimmed.slice(commaIdx + 1).trim();
  }
  return trimmed;
}

function enforceWordLimit(text: string, maxWords: number): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return "¡Sigue la fiesta! Vamos subiendo el ritmo.";
  const words = cleaned.split(" ");
  if (words.length <= maxWords) return cleaned;
  return words.slice(0, maxWords).join(" ").replace(/[,;:\-]+$/, "") + ".";
}

function normalizeAgeGroup(value: unknown, peopleCount: number): AgeGroup {
  if (peopleCount === 0) return "vacio";
  if (
    typeof value === "string" &&
    (VALID_AGE_GROUPS as readonly string[]).includes(value)
  ) {
    return value as AgeGroup;
  }
  return "mixto";
}

function normalizeDancefloorFill(
  value: unknown,
  peopleCount: number,
  dancingCount: number
): DancefloorFill {
  if (peopleCount === 0 || dancingCount === 0) return "vacio";
  if (
    typeof value === "string" &&
    (VALID_DANCEFLOOR_FILLS as readonly string[]).includes(value) &&
    value !== "vacio"
  ) {
    return value as DancefloorFill;
  }
  const ratio = dancingCount / Math.max(1, peopleCount);
  if (ratio >= 0.85) return "lleno";
  if (ratio >= 0.55) return "casi_lleno";
  if (ratio >= 0.4) return "medio";
  return "pocos";
}

function normalizeActivity(
  value: unknown,
  peopleCount: number,
  dancingCount: number
): PartyActivity {
  if (peopleCount === 0) return "vacio";
  if (dancingCount > 0) return "bailando";
  if (
    typeof value === "string" &&
    (VALID_ACTIVITIES as readonly string[]).includes(value) &&
    value !== "bailando"
  ) {
    return value as PartyActivity;
  }
  return "conversando";
}

function normalizeCheckStage(value: unknown): CheckStage {
  if (
    typeof value === "string" &&
    (VALID_CHECK_STAGES as readonly string[]).includes(value)
  ) {
    return value as CheckStage;
  }
  return "initial";
}

function enforceDjDecisionRules(params: {
  checkStage: CheckStage;
  rawAction: unknown;
  rawStrategy: unknown;
  peopleCount: number;
  dancingCount: number;
  dancefloorFill: DancefloorFill;
  activity: PartyActivity;
  previousDancingCount: number | null;
}): { action: DjAction; queueStrategy: QueueStrategy } {
  const {
    checkStage,
    rawAction,
    rawStrategy,
    peopleCount,
    dancingCount,
    dancefloorFill,
    activity,
    previousDancingCount,
  } = params;

  const isAnyoneDancing = dancingCount > 0 || activity === "bailando";
  const isMajorityOrFull =
    dancefloorFill === "casi_lleno" ||
    dancefloorFill === "lleno" ||
    (peopleCount > 0 && dancingCount >= Math.ceil(peopleCount / 2));

  // Captura 1 y Captura 2: SIEMPRE dejar sonar
  if (checkStage === "capture_1" || checkStage === "capture_2") {
    return {
      action: "keep_playing",
      queueStrategy: isAnyoneDancing ? "maintain_streak" : "rescue_next",
    };
  }

  // Captura 3 (Veredicto de las 3 capturas iniciales)
  if (checkStage === "verdict_3") {
    if (!isAnyoneDancing && dancefloorFill === "vacio") {
      return {
        action: "skip_now",
        queueStrategy: "switch_now",
      };
    }
    if (isMajorityOrFull || isAnyoneDancing) {
      return {
        action: "keep_playing",
        queueStrategy: "maintain_streak",
      };
    }
  }

  // Captura 4 o posterior: NUNCA cortar la canción actual; si se sentaron, programar rescate para la siguiente
  if (checkStage === "monitor_4_plus") {
    const startedSittingDown =
      !isAnyoneDancing ||
      (previousDancingCount !== null &&
        previousDancingCount > 0 &&
        dancingCount < previousDancingCount);

    return {
      action: "keep_playing",
      queueStrategy: startedSittingDown ? "rescue_next" : "maintain_streak",
    };
  }

  // Lectura manual ('initial')
  const safeAction: DjAction =
    typeof rawAction === "string" &&
    (VALID_ACTIONS as readonly string[]).includes(rawAction) &&
    checkStage !== "initial"
      ? (rawAction as DjAction)
      : "keep_playing";

  const safeStrategy: QueueStrategy =
    typeof rawStrategy === "string" &&
    (VALID_QUEUE_STRATEGIES as readonly string[]).includes(rawStrategy)
      ? (rawStrategy as QueueStrategy)
      : isAnyoneDancing
      ? "maintain_streak"
      : "rescue_next";

  return { action: safeAction, queueStrategy: safeStrategy };
}

function getBestMemoryGenres(
  sessionMemory: GenrePerformanceStat[],
  allowedGenres: string[],
  excludeGenre?: string
): string[] {
  const allowedLower = new Map<string, string>();
  for (const g of allowedGenres) {
    allowedLower.set(g.toLowerCase(), g);
  }
  const excludeLower = excludeGenre?.toLowerCase();

  return [...sessionMemory]
    .filter((stat) => stat.samples > 0 && stat.maxDancingCount > 0)
    .sort((a, b) => b.score - a.score)
    .map((stat) => allowedLower.get(stat.genre.toLowerCase()))
    .filter(
      (g): g is string =>
        typeof g === "string" &&
        (!excludeLower || g.toLowerCase() !== excludeLower)
    );
}

function normalizeRecommendedGenres(params: {
  rawGenres: unknown;
  allowedGenres: string[];
  unexploredGenres: string[];
  action: DjAction;
  queueStrategy: QueueStrategy;
  currentSongGenre?: string;
  sessionMemory: GenrePerformanceStat[];
}): string[] {
  const {
    rawGenres,
    allowedGenres,
    unexploredGenres,
    action,
    queueStrategy,
    currentSongGenre,
    sessionMemory,
  } = params;

  const allowedLowerMap = new Map<string, string>();
  for (const g of allowedGenres) {
    allowedLowerMap.set(g.toLowerCase(), g);
  }

  const parsed: string[] = [];
  if (Array.isArray(rawGenres)) {
    for (const item of rawGenres) {
      if (typeof item !== "string") continue;
      const matched = allowedLowerMap.get(item.trim().toLowerCase());
      if (matched && !parsed.includes(matched)) {
        parsed.push(matched);
      }
    }
  }

  // En cambio inmediato (skip_now): garantizar género distinto al actual, equilibrando géneros sin explorar y Memoria de Sesión
  if (action === "skip_now" && currentSongGenre) {
    const currentLower = currentSongGenre.toLowerCase();
    const memoryWinners = getBestMemoryGenres(
      sessionMemory,
      allowedGenres,
      currentSongGenre
    );
    const differentUnexplored = unexploredGenres.filter(
      (g) => g.toLowerCase() !== currentLower
    );
    const differentParsed = parsed.filter(
      (g) => g.toLowerCase() !== currentLower
    );
    const combined = [
      ...new Set([...differentParsed, ...differentUnexplored, ...memoryWinners]),
    ];

    if (combined.length > 0) {
      return combined.slice(0, 2);
    }

    const otherAllowed = allowedGenres.filter(
      (g) => g.toLowerCase() !== currentLower
    );
    if (otherAllowed.length > 0) {
      return otherAllowed.slice(0, Math.min(2, otherAllowed.length));
    }
  }

  // En rescate (rescue_next): combinar un género sin explorar (si existe) con el ganador de sesión para no quedar atrapado en 2 ritmos
  if (queueStrategy === "rescue_next") {
    const memoryWinners = getBestMemoryGenres(sessionMemory, allowedGenres);
    const merged = [
      ...new Set([
        ...parsed,
        ...(unexploredGenres.length > 0 ? [unexploredGenres[0]] : []),
        ...(memoryWinners.length > 0 ? [memoryWinners[0]] : []),
      ]),
    ];
    if (merged.length > 0) {
      return merged.slice(0, 2);
    }
  }

  if (parsed.length === 0) {
    return allowedGenres.slice(0, Math.min(2, allowedGenres.length));
  }

  return parsed.slice(0, 3);
}

export async function POST(request: Request) {
  try {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json(
        {
          error:
            "Falta configurar GEMINI_API_KEY en el servidor (.env.local). Agrégala y reinicia el servidor.",
        },
        { status: 500 }
      );
    }

    let systemInstruction: string;
    try {
      systemInstruction = loadDjSkillPrompt();
    } catch (err) {
      console.error("[analyze-vibe] Error leyendo src/skills/dj-brain.md:", err);
      return NextResponse.json(
        {
          error: "No se pudo cargar el archivo de skill src/skills/dj-brain.md.",
        },
        { status: 500 }
      );
    }

    let body: Partial<AnalyzeVibeRequest>;
    try {
      body = (await request.json()) as Partial<AnalyzeVibeRequest>;
    } catch {
      return NextResponse.json(
        { error: "El cuerpo de la solicitud no es un JSON válido." },
        { status: 400 }
      );
    }

    if (
      typeof body.imageBase64 !== "string" ||
      body.imageBase64.trim().length < 32
    ) {
      return NextResponse.json(
        { error: "Se requiere una imagen JPEG válida en imageBase64." },
        { status: 400 }
      );
    }

    const cleanBase64 = sanitizeBase64(body.imageBase64);
    if (cleanBase64.length > MAX_BASE64_LENGTH) {
      return NextResponse.json(
        { error: "La imagen excede el tamaño máximo permitido." },
        { status: 413 }
      );
    }

    const allowedGenres = Array.isArray(body.allowedGenres)
      ? body.allowedGenres
          .filter(
            (g): g is string => typeof g === "string" && g.trim().length > 0
          )
          .map((g) => g.trim())
      : [];

    if (allowedGenres.length === 0) {
      return NextResponse.json(
        { error: "allowedGenres debe contener al menos un género activo." },
        { status: 400 }
      );
    }

    const allowedSet = new Set(allowedGenres.map((g) => g.toLowerCase()));
    const unexploredGenres = Array.isArray(body.unexploredGenres)
      ? body.unexploredGenres
          .filter(
            (g): g is string =>
              typeof g === "string" &&
              g.trim().length > 0 &&
              allowedSet.has(g.trim().toLowerCase())
          )
          .map((g) => g.trim())
      : [];

    const eventContext =
      typeof body.eventContext === "string" && body.eventContext.trim().length > 0
        ? body.eventContext.trim()
        : "Fiesta latina en casa";

    const announcerContext =
      typeof body.announcerContext === "string" &&
      body.announcerContext.trim().length > 0
        ? body.announcerContext.trim().slice(0, 600)
        : "Sin indicaciones adicionales del anfitrión";

    const shouldGenerateDjComment = body.generateDjComment !== false;

    const recentDjComments = Array.isArray(body.recentDjComments)
      ? body.recentDjComments
          .filter(
            (c): c is string => typeof c === "string" && c.trim().length > 0
          )
          .map((c) => c.trim().slice(0, 200))
          .slice(-6)
      : [];

    const checkStage = normalizeCheckStage(body.checkStage);
    const captureNumber = clampInt(body.captureNumber, 1, 99, 1);

    const captureHistory = Array.isArray(body.captureHistory)
      ? body.captureHistory
      : [];
    const sessionMemory = Array.isArray(body.sessionMemory)
      ? body.sessionMemory
      : [];

    const currentSongText = body.currentSong
      ? `${body.currentSong.title} - ${body.currentSong.artist} (género: ${body.currentSong.genre}, energía: ${body.currentSong.energy}/10)`
      : "Ninguna canción sonando todavía";

    const historyText =
      captureHistory.length > 0
        ? captureHistory
            .map(
              (c) =>
                `  - Captura #${c.captureNumber} (${c.checkStage}): ${c.peopleCount} pers., ${c.dancingCount} bailando, pista=${c.dancefloorFill}, actividad=${c.activity}, energía=${c.detectedEnergy}/10 ("${c.vibeSummary}")`
            )
            .join("\n")
        : "  - Sin capturas previas para esta canción";

    const memoryText =
      sessionMemory.length > 0
        ? [...sessionMemory]
            .sort((a, b) => b.score - a.score)
            .map(
              (m, idx) =>
                `  ${idx + 1}. ${m.genre}: puntaje ${Math.round(m.score)}/100, máx ${m.maxDancingCount} bailando, prom ${Math.round(m.avgDancingRatio * 100)}% bailando, éxitos de pista=${m.peakHits} (${m.samples} lecturas)`
            )
            .join("\n")
        : "  - Aún sin historial suficiente en esta sesión";

    const recentCommentsText =
      recentDjComments.length > 0
        ? recentDjComments.map((c, idx) => `  ${idx + 1}. "${c}"`).join("\n")
        : "  - Aún no has hablado en esta sesión";

    const userPrompt = [
      `Etapa de chequeo (checkStage): ${checkStage} (Captura #${captureNumber} de esta canción)`,
      `Contexto del evento: ${eventContext}`,
      ...(shouldGenerateDjComment
        ? [
            `Contexto personalizado para el locutor (announcerContext — intégralo con humor y naturalidad si tiene datos): ${announcerContext}`,
            `Frases recientes ya dichas por el locutor (recentDjComments — PROHIBIDO repetir la misma palabra de inicio, el mismo apodo o el mismo chiste):\n${recentCommentsText}`,
          ]
        : [
            "MODO CAPTURA SILENCIOSA: El usuario configuró que el locutor NO hable en esta captura. NO generes guion ni frase de locutor; enfócate únicamente en el análisis visual y la recomendación musical.",
          ]),
      `Canción actual: ${currentSongText}`,
      `Géneros permitidos CON canciones disponibles (OBLIGATORIO elegir recommendedGenres solo de aquí): ${allowedGenres.join(", ")}`,
      `Géneros disponibles que AÚN NO han sonado en esta fiesta (unexploredGenres): ${
        unexploredGenres.length > 0
          ? unexploredGenres.join(", ")
          : "Todos los géneros disponibles ya sonaron al menos una vez"
      }`,
      `Historial de capturas de ESTA canción (captureHistory):\n${historyText}`,
      `Memoria Temporal de Sesión — géneros que más levantaron la pista (sessionMemory):\n${memoryText}`,
      shouldGenerateDjComment
        ? "Analiza la foto adjunta aplicando estrictamente las reglas del skill de DJ profesional. Primero identifica en `visualHook` 1 detalle concreto y real de la foto (color de ropa, ubicación en la sala o acción con celular/vaso — NUNCA rasgos físicos) y luego redacta `djComment` reaccionando directamente a ese detalle como un pata peruano real hablando con micro en casa (estilo Jorge Luna): lenguaje oral simple y directo, CERO narración de libro o clichés ('toda la sala explotó', 'candente', 'gozando', 'caramba', 'los prohibidos'), CERO modismos mexicanos/venezolanos/caribeños, PROHIBIDO mencionar nombres de géneros musicales y sin repetir aperturas de recentDjComments. Devuelve únicamente el JSON estructurado."
        : "Analiza la foto adjunta aplicando estrictamente las reglas de lectura visual y decisión musical del skill de DJ profesional y devuelve únicamente el JSON estructurado (sin visualHook ni djComment).",
    ].join("\n");

    const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
    const fallbackModel = process.env.GEMINI_FALLBACK_MODEL?.trim() || null;
    const ai = new GoogleGenAI({ apiKey });

    const schemaProperties = {
      peopleCount: {
        type: Type.INTEGER,
        description: "Cantidad total aproximada de personas visibles",
      },
      dancingCouples: {
        type: Type.INTEGER,
        description:
          "Cantidad de parejas juntas (hombre y mujer) claramente bailando; 0 si solo hay gente parada conversando o puros hombres de pie",
      },
      dancingCount: {
        type: Type.INTEGER,
        description:
          "Cantidad aproximada de personas bailando realmente (0 si dancingCouples es 0)",
      },
      dancefloorFill: {
        type: Type.STRING,
        enum: ["vacio", "pocos", "medio", "casi_lleno", "lleno"],
        description: "Nivel de ocupación de la pista de baile",
      },
      ageGroup: {
        type: Type.STRING,
        enum: ["ninos", "jovenes", "adultos", "mixto", "vacio"],
        description: "Rango de edad predominante",
      },
      activity: {
        type: Type.STRING,
        enum: ["bailando", "conversando", "comiendo", "sentados", "vacio"],
        description: "Actividad principal observada",
      },
      detectedEnergy: {
        type: Type.INTEGER,
        description: "Nivel de energía actual detectado del 1 al 10",
      },
      recommendedEnergy: {
        type: Type.INTEGER,
        description: "Nivel de energía objetivo recomendado del 1 al 10",
      },
      recommendedGenres: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description:
          "Subconjunto de géneros recomendados dentro de allowedGenres",
      },
      vibeSummary: {
        type: Type.STRING,
        description:
          "Resumen corto de 1 línea en español de lo que vio la cámara",
      },
      ...(shouldGenerateDjComment
        ? {
            visualHook: {
              type: Type.STRING,
              description:
                "1 detalle visual específico y real observado en esta foto (solo ropa/color, ubicación en la sala o acción/objeto como celular o vaso; NUNCA físico ni edad) para que djComment reaccione a algo real del momento",
            },
            djComment: {
              type: Type.STRING,
              description:
                "Comentario hablado, natural y corto (máximo 22 palabras) en español 100% peruano coloquial de casa (estilo Jorge Luna) reaccionando directamente a `visualHook` en 2da persona. PROHIBIDO narrar como libro/locutor ('toda la sala explotó', 'candente', 'gozando', 'caramba', 'los prohibidos'), PROHIBIDO modismos mexicanos/venezolanos/caribeños, PROHIBIDO mencionar géneros musicales y sin repetir aperturas de recentDjComments; cruza con announcerContext cuando encaje (sin emojis)",
            },
          }
        : {}),
      action: {
        type: Type.STRING,
        enum: ["keep_playing", "skip_now"],
        description:
          "keep_playing para dejar sonar la canción actual, o skip_now solo en verdict_3 cuando nadie baila",
      },
      queueStrategy: {
        type: Type.STRING,
        enum: ["maintain_streak", "rescue_next", "switch_now"],
        description:
          "Estrategia de cola: maintain_streak, rescue_next (programar rescate en siguiente pista) o switch_now",
      },
      reason: {
        type: Type.STRING,
        description:
          "Justificación clara de 1 frase en español explicando la decisión",
      },
    };

    const requiredFields = [
      "peopleCount",
      "dancingCouples",
      "dancingCount",
      "dancefloorFill",
      "ageGroup",
      "activity",
      "detectedEnergy",
      "recommendedEnergy",
      "recommendedGenres",
      "vibeSummary",
      ...(shouldGenerateDjComment ? ["visualHook", "djComment"] : []),
      "action",
      "queueStrategy",
      "reason",
    ];

    const requestPayload = {
      contents: [
        {
          role: "user" as const,
          parts: [
            {
              inlineData: {
                mimeType: "image/jpeg",
                data: cleanBase64,
              },
            },
            {
              text: userPrompt,
            },
          ],
        },
      ],
      config: {
        systemInstruction,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: schemaProperties,
          required: requiredFields,
        },
        temperature: 0.6,
      },
    };

    let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null =
      null;
    let lastError: unknown = null;

    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
      const targetModel =
        attempt === RETRY_DELAYS_MS.length && fallbackModel
          ? fallbackModel
          : model;

      try {
        response = await ai.models.generateContent({
          model: targetModel,
          ...requestPayload,
        });
        break;
      } catch (err) {
        lastError = err;
        const canRetry =
          attempt < RETRY_DELAYS_MS.length && isTransientGeminiError(err);

        if (!canRetry) {
          throw err;
        }

        const waitMs = RETRY_DELAYS_MS[attempt];
        console.warn(
          `[analyze-vibe] Pico temporal en ${targetModel} (intento ${
            attempt + 1
          }/${RETRY_DELAYS_MS.length + 1}). Reintentando en ${waitMs}ms...`
        );
        await sleep(waitMs);
      }
    }

    if (!response) {
      throw lastError ?? new Error("No se obtuvo respuesta de Gemini.");
    }

    const rawText = response.text?.trim();
    if (!rawText) {
      return NextResponse.json(
        { error: `Gemini (${model}) devolvió una respuesta vacía.` },
        { status: 502 }
      );
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      return NextResponse.json(
        { error: "No se pudo interpretar el JSON devuelto por Gemini." },
        { status: 502 }
      );
    }

    const peopleCount = clampInt(parsed.peopleCount, 0, 200, 0);
    const dancingCouples = clampInt(
      parsed.dancingCouples,
      0,
      Math.floor(peopleCount / 2),
      0
    );
    // Regla estricta: debe haber mínimo 1 pareja junta bailando; si no, nadie está bailando
    const dancingCount =
      dancingCouples === 0
        ? 0
        : clampInt(
            parsed.dancingCount,
            Math.min(peopleCount, dancingCouples * 2),
            peopleCount,
            Math.min(peopleCount, dancingCouples * 2)
          );
    const dancefloorFill = normalizeDancefloorFill(
      parsed.dancefloorFill,
      peopleCount,
      dancingCount
    );
    const activity = normalizeActivity(
      parsed.activity,
      peopleCount,
      dancingCount
    );
    const detectedEnergy = clampInt(
      parsed.detectedEnergy,
      1,
      10,
      peopleCount === 0 ? 2 : dancingCount > 0 ? 7 : 4
    );
    const recommendedEnergy = clampInt(
      parsed.recommendedEnergy,
      1,
      10,
      Math.min(10, detectedEnergy + 1)
    );

    const lastCapture =
      captureHistory.length > 0
        ? captureHistory[captureHistory.length - 1]
        : null;
    const previousDancingCount =
      lastCapture?.dancingCount ?? body.previousAnalysis?.dancingCount ?? null;

    const { action, queueStrategy } = enforceDjDecisionRules({
      checkStage,
      rawAction: parsed.action,
      rawStrategy: parsed.queueStrategy,
      peopleCount,
      dancingCount,
      dancefloorFill,
      activity,
      previousDancingCount,
    });

    const recommendedGenres = normalizeRecommendedGenres({
      rawGenres: parsed.recommendedGenres,
      allowedGenres,
      unexploredGenres,
      action,
      queueStrategy,
      currentSongGenre: body.currentSong?.genre,
      sessionMemory,
    });

    const defaultReason =
      action === "skip_now"
        ? "Tras las 3 capturas iniciales nadie está bailando; cambiamos de ritmo."
        : queueStrategy === "rescue_next"
        ? "No cortamos la canción actual, pero programamos la siguiente con un ritmo ganador para reactivar la pista."
        : "La pista responde bien; dejamos terminar el tema y mantenemos el ritmo en la cola.";

    const analysis: VibeAnalysis = {
      peopleCount,
      dancingCouples,
      dancingCount,
      dancefloorFill,
      ageGroup: normalizeAgeGroup(parsed.ageGroup, peopleCount),
      activity,
      detectedEnergy,
      recommendedEnergy,
      recommendedGenres,
      vibeSummary:
        typeof parsed.vibeSummary === "string" &&
        parsed.vibeSummary.trim().length > 0
          ? parsed.vibeSummary.replace(/\s+/g, " ").trim()
          : "Ambiente analizado correctamente.",
      djComment: shouldGenerateDjComment
        ? enforceWordLimit(
            typeof parsed.djComment === "string" ? parsed.djComment : "",
            MAX_DJ_COMMENT_WORDS
          )
        : "",
      action,
      queueStrategy,
      reason:
        typeof parsed.reason === "string" && parsed.reason.trim().length > 0
          ? parsed.reason.replace(/\s+/g, " ").trim()
          : defaultReason,
      timestamp: new Date().toISOString(),
    };

    return NextResponse.json(analysis, { status: 200 });
  } catch (err) {
    console.error("[analyze-vibe] Error llamando a Gemini:", err);

    const statusCode = getErrorStatusCode(err);
    const message =
      err instanceof Error
        ? err.message
        : "Error inesperado al analizar el ambiente.";

    if (statusCode === 503 || isTransientGeminiError(err)) {
      return NextResponse.json(
        {
          error:
            "Gemini tiene alta demanda temporal en este momento (503). Se reintentó automáticamente sin éxito; vuelve a intentar en unos segundos.",
        },
        { status: 503 }
      );
    }

    if (statusCode === 429 || message.toLowerCase().includes("quota")) {
      return NextResponse.json(
        {
          error:
            "Límite de cuota de Gemini alcanzado temporalmente (429). Espera unos segundos antes de volver a analizar.",
        },
        { status: 429 }
      );
    }

    return NextResponse.json(
      {
        error: `Error al analizar con Gemini: ${message}`,
      },
      { status: 502 }
    );
  }
}
