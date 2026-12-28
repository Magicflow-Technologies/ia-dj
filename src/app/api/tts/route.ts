import { NextResponse } from "next/server";
import { GoogleGenAI } from "@google/genai";
import { DJ_VOICE_OPTIONS, type DjVoiceId } from "@/types/dj";

export const runtime = "nodejs";

const ALLOWED_VOICE_IDS = new Set<string>(DJ_VOICE_OPTIONS.map((v) => v.id));
const DEFAULT_VOICE: DjVoiceId = "Puck";
const DEFAULT_TTS_MODEL = "gemini-3.8-flash-lite-tts";
const MAX_TEXT_LENGTH = 360;

function sanitizeTextForSpeech(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TEXT_LENGTH);
}

/**
 * Envuelve audio PCM 16-bit mono (24kHz) en un encabezado WAV estándar si la API devuelve L16 crudo.
 */
function wrapPcmAsWav(pcm: Buffer, sampleRate = 24000, channels = 1): Buffer {
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);

  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // bits per sample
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
      energyHint?: unknown;
    };

    try {
      body = (await request.json()) as {
        text?: unknown;
        voice?: unknown;
        energyHint?: unknown;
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

    const energy =
      typeof body.energyHint === "number" && Number.isFinite(body.energyHint)
        ? Math.max(1, Math.min(10, Math.round(body.energyHint)))
        : 7;

    const deliveryTone =
      energy >= 8
        ? "con mucha chispa, ritmo rápido y alegría explosiva de hora loca"
        : energy <= 4
        ? "con tono relajado, cálido y una pizca de picardía"
        : "con ritmo alegre, pícaro y carisma criollo";

    const ttsPrompt = `Lee únicamente la siguiente frase en voz alta como un locutor/animador peruano de fiesta en Lima, con acento peruano natural, ${deliveryTone} (no agregues palabras extra, solo di exactamente la frase):\n"${text}"`;

    const model = process.env.GEMINI_TTS_MODEL?.trim() || DEFAULT_TTS_MODEL;
    const ai = new GoogleGenAI({ apiKey, apiVersion: "v1beta" });

    const response = await ai.models.generateContent({
      model,
      contents: [
        {
          role: "user",
          parts: [{ text: ttsPrompt }],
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
      return NextResponse.json(
        { error: "Gemini TTS no devolvió datos de audio." },
        { status: 502 }
      );
    }

    const mimeType = audioPart.inlineData.mimeType || "audio/wav";
    const rawBuffer = Buffer.from(audioPart.inlineData.data, "base64");

    const isRawPcm = /pcm|l16/i.test(mimeType);
    const outBuffer = isRawPcm
      ? wrapPcmAsWav(rawBuffer, extractSampleRate(mimeType))
      : rawBuffer;
    const outMime = isRawPcm ? "audio/wav" : mimeType;

    return new NextResponse(new Uint8Array(outBuffer), {
      status: 200,
      headers: {
        "Content-Type": outMime,
        "Content-Length": String(outBuffer.length),
        "Cache-Control": "no-store",
        "X-TTS-Voice": voice,
        "X-TTS-Model": model,
      },
    });
  } catch (err) {
    console.error("[api/tts] Error sintetizando voz con Gemini TTS:", err);
    const message =
      err instanceof Error ? err.message : "Error al sintetizar voz.";
    return NextResponse.json(
      { error: `Error en Gemini TTS: ${message}` },
      { status: 502 }
    );
  }
}
