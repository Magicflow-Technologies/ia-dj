import { NextResponse } from "next/server";
import { GoogleGenAI } from "@google/genai";
import { DJ_VOICE_OPTIONS, type DjVoiceId } from "@/types/dj";

export const runtime = "nodejs";

const ALLOWED_VOICE_IDS = new Set<string>(DJ_VOICE_OPTIONS.map((v) => v.id));
const DEFAULT_VOICE: DjVoiceId = "Puck";
const DEFAULT_TTS_MODEL_CHAIN = [
  "gemini-3.8-flash-lite-tts",
  "gemini-3.8-flash-tts",
  "gemini-3.1-flash-tts-preview",
  "gemini-2.5-flash-preview-tts",
  "gemini-2.5-pro-preview-tts",
] as const;

const MAX_TEXT_LENGTH = 360;
const MAX_CACHE_ENTRIES = 40;
const QUOTA_COOLDOWN_MS = 10 * 60 * 1000; // 10 min antes de reintentar un modelo en 429

// Caché en memoria para no gastar cuota al repetir frases de prueba o saludos idénticos
const audioCache = new Map<
  string,
  { buffer: Buffer; mime: string; model: string }
>();

// Modelos temporalmente marcados en cuota 429 para saltar directo al siguiente modelo Gemini TTS
const quotaBlockedUntil = new Map<string, number>();

function sanitizeTextForSpeech(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TEXT_LENGTH);
}

function getErrorStatus(err: unknown): number | null {
  if (err && typeof err === "object" && "status" in err) {
    const code = Number((err as { status?: unknown }).status);
    if (Number.isFinite(code)) return code;
  }
  const msg = err instanceof Error ? err.message : String(err ?? "");
  if (msg.includes('"code":429') || msg.includes("RESOURCE_EXHAUSTED")) return 429;
  if (msg.includes('"code":503') || msg.includes("UNAVAILABLE")) return 503;
  if (msg.includes('"code":404') || msg.includes("NOT_FOUND")) return 404;
  return null;
}

function wrapPcmAsWav(pcm: Buffer, sampleRate = 24000, channels = 1): Buffer {
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

function extractSampleRate(mimeType: string): number {
  const match = mimeType.match(/rate=(\d+)/i);
  if (match) {
    const parsed = Number(match[1]);
    if (Number.isFinite(parsed) && parsed >= 8000 && parsed <= 96000) {
      return parsed;
    }
  }
  return 24000;
}

function buildModelCandidates(): string[] {
  const envPreferred = process.env.GEMINI_TTS_MODEL?.trim();
  const base = envPreferred
    ? [
        envPreferred,
        ...DEFAULT_TTS_MODEL_CHAIN.filter((m) => m !== envPreferred),
      ]
    : [...DEFAULT_TTS_MODEL_CHAIN];

  const now = Date.now();
  const available = base.filter((m) => (quotaBlockedUntil.get(m) ?? 0) <= now);
  // Si todos estaban en cooldown, reintentamos la cadena completa por si ya renovó cuota
  return available.length > 0 ? available : base;
}

function storeCache(
  key: string,
  entry: { buffer: Buffer; mime: string; model: string }
): void {
  if (audioCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = audioCache.keys().next().value;
    if (oldestKey) audioCache.delete(oldestKey);
  }
  audioCache.set(key, entry);
}

export async function POST(request: Request) {
  try {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return NextResponse.json(
        { error: "Falta configurar GEMINI_API_KEY en el servidor (.env.local)." },
        { status: 500 }
      );
    }

    let body: {
      text?: unknown;
      voice?: unknown;
    };

    try {
      body = (await request.json()) as {
        text?: unknown;
        voice?: unknown;
      };
    } catch {
      return NextResponse.json(
        { error: "Solicitud JSON inválida para síntesis de voz." },
        { status: 400 }
      );
    }

    const text =
      typeof body.text === "string" ? sanitizeTextForSpeech(body.text) : "";
    if (!text) {
      return NextResponse.json(
        { error: "Se requiere un texto válido para el locutor." },
        { status: 400 }
      );
    }

    const voice: DjVoiceId =
      typeof body.voice === "string" && ALLOWED_VOICE_IDS.has(body.voice)
        ? (body.voice as DjVoiceId)
        : DEFAULT_VOICE;

    const cacheKey = `${voice}::${text}`;
    const cached = audioCache.get(cacheKey);
    if (cached) {
      return new NextResponse(new Uint8Array(cached.buffer), {
        status: 200,
        headers: {
          "Content-Type": cached.mime,
          "Content-Length": String(cached.buffer.length),
          "Cache-Control": "no-store",
          "X-TTS-Voice": voice,
          "X-TTS-Model": cached.model,
          "X-TTS-Cache": "HIT",
        },
      });
    }

    const ai = new GoogleGenAI({ apiKey, apiVersion: "v1beta" });
    const candidates = buildModelCandidates();

    let lastError: unknown = null;
    let allQuotaExhausted = true;

    for (const model of candidates) {
      try {
        const response = await ai.models.generateContent({
          model,
          contents: [
            {
              role: "user",
              parts: [{ text }],
            },
          ],
          config: {
            responseModalities: ["AUDIO"],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: {
                  voiceName: voice,
                },
              },
            },
          },
        });

        const parts = response.candidates?.[0]?.content?.parts ?? [];
        const audioPart = parts.find(
          (part) => part.inlineData && typeof part.inlineData.data === "string"
        );

        if (!audioPart?.inlineData?.data) {
          allQuotaExhausted = false;
          lastError = new Error(`${model} no devolvió audio.`);
          continue;
        }

        const mimeType = audioPart.inlineData.mimeType || "audio/wav";
        const rawBuffer = Buffer.from(audioPart.inlineData.data, "base64");

        const isRawPcm = /pcm|l16/i.test(mimeType);
        const outBuffer = isRawPcm
          ? wrapPcmAsWav(rawBuffer, extractSampleRate(mimeType))
          : rawBuffer;
        const outMime = isRawPcm ? "audio/wav" : mimeType;

        storeCache(cacheKey, { buffer: outBuffer, mime: outMime, model });

        return new NextResponse(new Uint8Array(outBuffer), {
          status: 200,
          headers: {
            "Content-Type": outMime,
            "Content-Length": String(outBuffer.length),
            "Cache-Control": "no-store",
            "X-TTS-Voice": voice,
            "X-TTS-Model": model,
            "X-TTS-Cache": "MISS",
          },
        });
      } catch (err) {
        lastError = err;
        const status = getErrorStatus(err);
        if (status === 429) {
          quotaBlockedUntil.set(model, Date.now() + QUOTA_COOLDOWN_MS);
          console.warn(
            `[api/tts] Cuota 429 alcanzada en ${model}. Rotando al siguiente modelo Gemini TTS...`
          );
          continue;
        }
        allQuotaExhausted = false;
        console.warn(
          `[api/tts] Falló ${model} (status ${status ?? "err"}). Probando siguiente modelo Gemini TTS...`
        );
      }
    }

    if (allQuotaExhausted) {
      return NextResponse.json(
        {
          error:
            "Se agotó la cuota diaria gratuita de los modelos Gemini TTS (429). Activa facturación en AI Studio o usa Voz del Navegador ($0).",
        },
        { status: 429 }
      );
    }

    const message =
      lastError instanceof Error
        ? lastError.message
        : "Error al sintetizar voz con Gemini TTS.";
    return NextResponse.json(
      { error: `Error en Gemini TTS: ${message}` },
      { status: 502 }
    );
  } catch (err) {
    console.error("[api/tts] Error inesperado:", err);
    const message =
      err instanceof Error ? err.message : "Error al sintetizar voz.";
    return NextResponse.json(
      { error: `Error en Gemini TTS: ${message}` },
      { status: 502 }
    );
  }
}
