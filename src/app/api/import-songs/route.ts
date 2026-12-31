import { NextResponse } from "next/server";
import { GoogleGenAI, Type } from "@google/genai";
import {
  extractAllYouTubeUrls,
  formatStartSeconds,
  type DetectedYouTubeUrl,
} from "@/lib/youtube";
import {
  ALL_GENRES,
  GENRE_LABELS,
  type Genre,
  type PartyMoment,
} from "@/types/dj";

export const runtime = "nodejs";

const VALID_MOMENTS: readonly PartyMoment[] = [
  "previa",
  "calentamiento",
  "fiesta",
  "hora_loca",
  "cierre",
] as const;

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const RETRY_DELAYS_MS = [1000, 2200] as const;
const MAX_RAW_TEXT_LENGTH = 60_000;
const MAX_UNIQUE_TRACKS_PER_IMPORT = 120;
const BATCH_SIZE = 30;
const OEMBED_CONCURRENCY = 8;
const OEMBED_TIMEOUT_MS = 4000;

interface YouTubeOEmbedResult {
  oembedTitle: string | null;
  oembedAuthor: string | null;
}

interface TrackCandidate extends DetectedYouTubeUrl {
  oembedTitle: string | null;
  oembedAuthor: string | null;
  lineContext: string;
}

export interface ParsedImportedSong {
  url: string;
  youtubeId: string;
  startSeconds: number;
  trackKey: string;
  title: string;
  artist: string;
  genre: Genre;
  energy: number;
  moment: PartyMoment;
}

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
  if (msg.includes('"code":404') || msg.includes("NOT_FOUND")) return 404;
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

function stripAccents(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function normalizeGenre(raw: unknown, fallbackContext = ""): Genre {
  const candidates = [
    typeof raw === "string" ? stripAccents(raw) : "",
    stripAccents(fallbackContext),
  ];

  for (const text of candidates) {
    if (!text) continue;
    const exact = text.replace(/[\s-]+/g, "_");
    if ((ALL_GENRES as readonly string[]).includes(exact)) {
      return exact as Genre;
    }
    if (text.includes("santiago")) {
      return "santiagos";
    }
    if (text.includes("carnaval")) {
      return "carnavales";
    }
    if (text.includes("pachang")) {
      return "pachanga";
    }
    if (
      text.includes("hora loca") ||
      text.includes("hora_loca") ||
      text.includes("tecnomerengue") ||
      text.includes("axe")
    ) {
      return "hora_loca";
    }
    if (
      text.includes("chicha") ||
      text.includes("cumbia andina") ||
      text.includes("cumbia psicodelica")
    ) {
      return "chicha";
    }
    if (text.includes("cumbia") || text.includes("tecnocumbia")) {
      return "cumbia";
    }
    if (
      text.includes("techno") ||
      text.includes("tecno") ||
      text.includes("eurodance") ||
      text.includes("electronica") ||
      text.includes("electro") ||
      text.includes("house") ||
      text.includes("dance")
    ) {
      return "techno";
    }
    if (
      text.includes("salsa") ||
      text.includes("timba") ||
      text.includes("charanga")
    ) {
      return "salsa";
    }
    if (
      text.includes("reggaeton") ||
      text.includes("regueton") ||
      text.includes("regeton") ||
      text.includes("perreo") ||
      text.includes("urbano") ||
      text.includes("dembow") ||
      text.includes("trap")
    ) {
      return "reggaeton";
    }
    if (text.includes("merengue")) {
      return "merengue";
    }
    if (
      text.includes("rock") ||
      text.includes("punk") ||
      text.includes("ska") ||
      text.includes("alternativo")
    ) {
      return "rock_espanol";
    }
    if (
      text.includes("pop") ||
      text.includes("bachata") ||
      text.includes("latino") ||
      text.includes("balada") ||
      text.includes("romantica") ||
      text.includes("vallenato")
    ) {
      return "pop_latino";
    }
  }

  return "cumbia";
}

function normalizeMoment(raw: unknown, genre: Genre, energy: number): PartyMoment {
  if (typeof raw === "string") {
    const clean = stripAccents(raw).replace(/[\s-]+/g, "_");
    if ((VALID_MOMENTS as readonly string[]).includes(clean)) {
      return clean as PartyMoment;
    }
  }
  if (genre === "hora_loca" || energy >= 9) return "hora_loca";
  if (energy <= 4) return "previa";
  if (energy <= 6) return "calentamiento";
  return "fiesta";
}

function clampEnergy(raw: unknown, genre: Genre): number {
  const num = typeof raw === "number" ? raw : Number(raw);
  if (Number.isFinite(num) && num >= 1 && num <= 10) {
    return Math.round(num);
  }
  switch (genre) {
    case "hora_loca":
      return 10;
    case "carnavales":
    case "santiagos":
    case "techno":
    case "pachanga":
      return 9;
    case "reggaeton":
    case "merengue":
      return 8;
    case "cumbia":
    case "chicha":
    case "salsa":
      return 8;
    case "rock_espanol":
      return 7;
    case "pop_latino":
      return 6;
  }
}

function cleanYouTubeNoise(text: string): string {
  return text
    .replace(
      /\s*[\(\[](?:official\s*(?:music\s*)?video|video\s*oficial|audio\s*oficial|official\s*audio|lyric\s*video|letra|hd|4k|en\s*vivo|live|remaster(?:ed)?|visualizer)[\)\]]/gi,
      ""
    )
    .replace(/\s+/g, " ")
    .trim();
}

function fallbackTitleAndArtist(meta: TrackCandidate): {
  title: string;
  artist: string;
} {
  const rawTitle = meta.oembedTitle ? cleanYouTubeNoise(meta.oembedTitle) : "";
  const rawAuthor = meta.oembedAuthor
    ? meta.oembedAuthor
        .replace(/\s*-\s*Topic$/i, "")
        .replace(/VEVO$/i, "")
        .trim()
    : "";

  const timeSuffix =
    meta.startSeconds > 0 ? ` (${formatStartSeconds(meta.startSeconds)})` : "";

  if (rawTitle) {
    const dashParts = rawTitle.split(/\s[-–—|]\s/);
    if (dashParts.length >= 2) {
      const part0 = dashParts[0].trim();
      const part1 = dashParts.slice(1).join(" - ").trim();
      if (part0 && part1) {
        return { artist: part0, title: `${part1}${timeSuffix}` };
      }
    }
    return {
      title: `${rawTitle}${timeSuffix}`,
      artist: rawAuthor || "Artista Varios",
    };
  }

  return {
    title: `Canción ${meta.youtubeId}${timeSuffix}`,
    artist: rawAuthor || "Artista Varios",
  };
}

async function fetchSingleOEmbed(
  youtubeId: string
): Promise<YouTubeOEmbedResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OEMBED_TIMEOUT_MS);

  try {
    const endpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(
      `https://www.youtube.com/watch?v=${youtubeId}`
    )}&format=json`;
    const res = await fetch(endpoint, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
      cache: "no-store",
    });

    if (!res.ok) {
      return { oembedTitle: null, oembedAuthor: null };
    }

    const data = (await res.json()) as {
      title?: unknown;
      author_name?: unknown;
    };

    return {
      oembedTitle:
        typeof data.title === "string" && data.title.trim()
          ? data.title.trim()
          : null,
      oembedAuthor:
        typeof data.author_name === "string" && data.author_name.trim()
          ? data.author_name.trim()
          : null,
    };
  } catch {
    return { oembedTitle: null, oembedAuthor: null };
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOEmbedByUniqueVideoIds(
  youtubeIds: string[]
): Promise<Map<string, YouTubeOEmbedResult>> {
  const uniqueIds = Array.from(new Set(youtubeIds));
  const map = new Map<string, YouTubeOEmbedResult>();
  let cursor = 0;

  async function worker() {
    while (cursor < uniqueIds.length) {
      const idx = cursor;
      cursor += 1;
      const ytId = uniqueIds[idx];
      const res = await fetchSingleOEmbed(ytId);
      map.set(ytId, res);
    }
  }

  const workerCount = Math.min(OEMBED_CONCURRENCY, uniqueIds.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return map;
}

function buildLineContextMap(rawText: string): Map<string, string> {
  const map = new Map<string, string>();
  const lines = rawText.split(/\r?\n/);
  let lastHeading = "";

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const lineUrls = extractAllYouTubeUrls(trimmed);
    if (lineUrls.length === 0) {
      if (trimmed.length <= 60) {
        lastHeading = trimmed;
      }
      continue;
    }

    for (const item of lineUrls) {
      if (!map.has(item.trackKey)) {
        map.set(
          item.trackKey,
          lastHeading ? `${lastHeading} | ${trimmed}` : trimmed
        );
      }
    }
  }

  return map;
}

async function classifyBatchWithGemini(params: {
  ai: GoogleGenAI;
  model: string;
  fallbackModel: string | null;
  rawText: string;
  batch: TrackCandidate[];
}): Promise<{
  items: ParsedImportedSong[];
  modelUsed: string;
}> {
  const { ai, model, fallbackModel, rawText, batch } = params;

  const genreGuide = ALL_GENRES.map((g) => `${g} (${GENRE_LABELS[g]})`).join(
    ", "
  );

  const systemInstruction = [
    "Eres un asistente experto en catalogación musical para un DJ de fiestas latinas.",
    "Recibirás un texto pegado por el usuario (por ejemplo, filas copiadas desde Excel o Google Sheets con URLs de YouTube, su género y opcionalmente título/artista) junto con los metadatos consultados en YouTube (oEmbed) para cada enlace.",
    "IMPORTANTE: Muchas veces varias canciones comparten el MISMO video de YouTube (un Mix/Megamix) pero con diferente tiempo de inicio (&t=0s, &t=91s, &t=215s, etc.). Cada entrada tiene un `trackKey` único con formato `<youtubeId>@<segundos>`.",
    "Tu trabajo es devolver un JSON limpio con EXACTAMENTE una entrada por cada `trackKey` solicitado en la lista objetivo.",
    "Reglas obligatorias:",
    `1. genre DEBE ser exactamente uno de estos valores: ${genreGuide}.`,
    "   - Respeta prioritariamente el género que el usuario escribió en esa fila o encabezado (mapeando sinónimos: ej. carnaval/carnavales -> carnavales; santiago/santiagos -> santiagos; techno/tecno/eurodance/electrónica -> techno; pachanga/pachangón -> pachanga; reguetón/urbano/perreo -> reggaeton; chicha/cumbia andina -> chicha; tecnocumbia/cumbia -> cumbia; timba -> salsa; hora loca/axé -> hora_loca; rock/rock español/rock en español -> rock_espanol; bachata/pop/vallenato/latino -> pop_latino).",
    "   - Si el usuario no indicó género para una canción, infiérelo con precisión según el título y artista.",
    "2. title y artist:",
    "   - PRIORIDAD MÁXIMA: Si en la línea del usuario aparece el nombre de la canción y/o artista (ej. 'Rain - Dragon' o 'Grupo 5 - Motor y Motivo'), USA SIEMPRE ese título y artista de la línea del usuario (especialmente en mixes con &t=... donde el título del video de YouTube es solo el nombre del mix general!).",
    "   - Solo usa los metadatos de YouTube (oEmbed) cuando el usuario NO escribió título ni artista en su fila.",
    "   - Limpia etiquetas basura como '(Video Oficial)', '(Official Audio)', '[HD]', 'Lyrics', '- Topic' o 'VEVO'.",
    "3. energy: entero del 1 al 10 según qué tan bailable/explosiva es la canción (1-3 previa/tranquila, 4-6 calentamiento, 7-8 fiesta bailable, 9-10 explosiva/hora loca).",
    "4. moment: uno de 'previa', 'calentamiento', 'fiesta', 'hora_loca', 'cierre' acorde a la canción y su energía.",
    "5. Devuelve el mismo `trackKey` exacto de la lista objetivo sin inventar ni omitir ninguno.",
  ].join("\n");

  const metaLines = batch
    .map((m, idx) => {
      const ytInfo = m.oembedTitle
        ? `YouTube title="${m.oembedTitle}" | channel="${m.oembedAuthor ?? ""}"`
        : "YouTube metadata=no disponible";
      const timeLabel = formatStartSeconds(m.startSeconds);
      return `${idx + 1}. trackKey=${m.trackKey} | start=${timeLabel} (${m.startSeconds}s) | url=${m.url} | fila_usuario="${m.lineContext}" | ${ytInfo}`;
    })
    .join("\n");

  const userPrompt = [
    "=== CONTEXTO GENERAL DEL TEXTO PEGADO ===",
    rawText.slice(0, 12000),
    "",
    `=== LISTA OBJETIVO A CATALOGAR (${batch.length} pistas exactas) ===`,
    metaLines,
    "",
    "Devuelve únicamente el objeto JSON con el arreglo `songs` conteniendo las pistas catalogadas con su `trackKey` exacto.",
  ].join("\n");

  const requestPayload = {
    contents: [
      {
        role: "user" as const,
        parts: [{ text: userPrompt }],
      },
    ],
    config: {
      systemInstruction,
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          songs: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                trackKey: {
                  type: Type.STRING,
                  description:
                    "Clave exacta de la pista con formato <youtubeId>@<segundos>",
                },
                title: {
                  type: Type.STRING,
                  description: "Nombre limpio de la canción sin ruido de YouTube",
                },
                artist: {
                  type: Type.STRING,
                  description: "Nombre limpio del artista o agrupación",
                },
                genre: {
                  type: Type.STRING,
                  enum: [...ALL_GENRES],
                  description: "Género musical normalizado",
                },
                energy: {
                  type: Type.INTEGER,
                  description: "Nivel de energía bailable del 1 al 10",
                },
                moment: {
                  type: Type.STRING,
                  enum: [...VALID_MOMENTS],
                  description: "Momento ideal de la fiesta",
                },
              },
              required: [
                "trackKey",
                "title",
                "artist",
                "genre",
                "energy",
                "moment",
              ],
            },
          },
        },
        required: ["songs"],
      },
      temperature: 0.2,
    },
  };

  let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null =
    null;
  let lastError: unknown = null;
  let modelUsed = model;

  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
    const targetModel =
      attempt === RETRY_DELAYS_MS.length && fallbackModel
        ? fallbackModel
        : model;

    try {
      modelUsed = targetModel;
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
        `[import-songs] Reintentando Gemini (${targetModel}) en ${waitMs}ms...`
      );
      await sleep(waitMs);
    }
  }

  if (!response) {
    throw lastError ?? new Error("No se obtuvo respuesta de Gemini.");
  }

  const rawJson = response.text?.trim();
  if (!rawJson) {
    throw new Error(`Gemini (${modelUsed}) devolvió una respuesta vacía.`);
  }

  let parsed: { songs?: unknown };
  try {
    parsed = JSON.parse(rawJson) as { songs?: unknown };
  } catch {
    throw new Error("No se pudo interpretar el JSON devuelto por Gemini.");
  }

  const aiByTrackKey = new Map<string, Record<string, unknown>>();
  if (Array.isArray(parsed.songs)) {
    for (const entry of parsed.songs) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as Record<string, unknown>;
      const rawKey =
        typeof obj.trackKey === "string" ? obj.trackKey.trim() : "";
      if (rawKey && !aiByTrackKey.has(rawKey)) {
        aiByTrackKey.set(rawKey, obj);
      }
    }
  }

  const normalized: ParsedImportedSong[] = batch.map((meta) => {
    const aiItem = aiByTrackKey.get(meta.trackKey);
    const fallbackMeta = fallbackTitleAndArtist(meta);

    const genre = normalizeGenre(
      aiItem?.genre,
      `${meta.lineContext} ${meta.oembedTitle ?? ""}`
    );
    const energy = clampEnergy(aiItem?.energy, genre);
    const moment = normalizeMoment(aiItem?.moment, genre, energy);

    const title =
      typeof aiItem?.title === "string" && aiItem.title.trim().length > 0
        ? aiItem.title.replace(/\s+/g, " ").trim()
        : fallbackMeta.title;

    const artist =
      typeof aiItem?.artist === "string" && aiItem.artist.trim().length > 0
        ? aiItem.artist.replace(/\s+/g, " ").trim()
        : fallbackMeta.artist;

    return {
      url: meta.url,
      youtubeId: meta.youtubeId,
      startSeconds: meta.startSeconds,
      trackKey: meta.trackKey,
      title,
      artist,
      genre,
      energy,
      moment,
    };
  });

  return { items: normalized, modelUsed };
}

export async function POST(request: Request) {
  try {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json(
        {
          error:
            "Falta configurar GEMINI_API_KEY en el servidor (.env / .env.local).",
        },
        { status: 500 }
      );
    }

    let body: { rawText?: unknown };
    try {
      body = (await request.json()) as { rawText?: unknown };
    } catch {
      return NextResponse.json(
        { error: "El cuerpo de la solicitud no es un JSON válido." },
        { status: 400 }
      );
    }

    const rawText =
      typeof body.rawText === "string" ? body.rawText.trim() : "";
    if (!rawText) {
      return NextResponse.json(
        {
          error:
            "Pega al menos una línea con enlaces de YouTube y su género para importar.",
        },
        { status: 400 }
      );
    }

    if (rawText.length > MAX_RAW_TEXT_LENGTH) {
      return NextResponse.json(
        {
          error:
            "El texto pegado es demasiado largo. Divídelo en bloques más pequeños.",
        },
        { status: 413 }
      );
    }

    const detected = extractAllYouTubeUrls(rawText);
    if (detected.length === 0) {
      return NextResponse.json(
        {
          error:
            "No se detectó ningún enlace válido de YouTube, YouTube Music o youtu.be en el texto pegado.",
        },
        { status: 400 }
      );
    }

    // Deduplicar por trackKey (<youtubeId>@<startSeconds>) para permitir múltiples timestamps del mismo mix
    const uniqueTracks: DetectedYouTubeUrl[] = [];
    const seenTrackKeys = new Set<string>();
    let duplicateInBatchCount = 0;

    for (const item of detected) {
      if (seenTrackKeys.has(item.trackKey)) {
        duplicateInBatchCount += 1;
        continue;
      }
      seenTrackKeys.add(item.trackKey);
      uniqueTracks.push(item);
    }

    const truncatedCount = Math.max(
      0,
      uniqueTracks.length - MAX_UNIQUE_TRACKS_PER_IMPORT
    );
    const itemsToProcess = uniqueTracks.slice(0, MAX_UNIQUE_TRACKS_PER_IMPORT);

    // 1) Obtener metadatos oEmbed UNA sola vez por cada youtubeId único
    const oembedMap = await fetchOEmbedByUniqueVideoIds(
      itemsToProcess.map((t) => t.youtubeId)
    );
    const lineContextMap = buildLineContextMap(rawText);

    const candidates: TrackCandidate[] = itemsToProcess.map((item) => {
      const oembed = oembedMap.get(item.youtubeId);
      return {
        ...item,
        oembedTitle: oembed?.oembedTitle ?? null,
        oembedAuthor: oembed?.oembedAuthor ?? null,
        lineContext: lineContextMap.get(item.trackKey) ?? item.url,
      };
    });

    // 2) Clasificar y limpiar en lotes con Gemini
    const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
    const fallbackModel = process.env.GEMINI_FALLBACK_MODEL?.trim() || null;
    const ai = new GoogleGenAI({ apiKey });

    const allSongs: ParsedImportedSong[] = [];
    let modelUsed = model;

    for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
      const batch = candidates.slice(i, i + BATCH_SIZE);
      const { items, modelUsed: batchModel } = await classifyBatchWithGemini({
        ai,
        model,
        fallbackModel,
        rawText,
        batch,
      });
      allSongs.push(...items);
      modelUsed = batchModel;
    }

    return NextResponse.json(
      {
        songs: allSongs,
        stats: {
          detectedUrls: detected.length,
          parsedCount: allSongs.length,
          duplicateInBatchCount,
          truncatedCount,
          oembedResolvedCount: candidates.filter((m) => Boolean(m.oembedTitle))
            .length,
        },
        model: modelUsed,
      },
      { status: 200 }
    );
  } catch (err) {
    console.error("[import-songs] Error procesando importación con IA:", err);

    const statusCode = getErrorStatusCode(err);
    const message =
      err instanceof Error
        ? err.message
        : "Error inesperado al procesar la lista con IA.";

    if (statusCode === 503 || isTransientGeminiError(err)) {
      return NextResponse.json(
        {
          error:
            "Gemini tiene alta demanda temporal en este momento (503). Intenta de nuevo en unos segundos.",
        },
        { status: 503 }
      );
    }

    if (statusCode === 429 || message.toLowerCase().includes("quota")) {
      return NextResponse.json(
        {
          error:
            "Se alcanzó temporalmente el límite de cuota de Gemini (429). Espera unos segundos e intenta de nuevo.",
        },
        { status: 429 }
      );
    }

    return NextResponse.json(
      { error: `No se pudo procesar la lista con IA: ${message}` },
      { status: 502 }
    );
  }
}
