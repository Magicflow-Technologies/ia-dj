"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import {
  Camera,
  CameraOff,
  ImagePlus,
  Layers,
  Loader2,
  RefreshCw,
  ScanEye,
  X,
} from "lucide-react";

export interface CapturedVisualFrame {
  imageBase64: string;
  source: "camera" | "photo";
  sourceName?: string;
}

export interface CameraMonitorHandle {
  captureFrameBase64: () => string | null;
  captureActiveFrame: (advanceSequence?: boolean) => CapturedVisualFrame | null;
}

export interface CameraMonitorProps {
  isAnalyzing?: boolean;
  autoAnalyzeSingleUpload?: boolean;
  onActiveChange?: (active: boolean) => void;
  onSimulatedCountChange?: (count: number) => void;
  onError?: (message: string) => void;
  onSimulatedPhotoCaptured?: (imageBase64: string, fileName: string) => void;
}

interface SimulatedPhotoItem {
  id: string;
  fileName: string;
  previewDataUrl: string;
  base64: string;
}

const MAX_CAPTURE_WIDTH = 640;
const JPEG_QUALITY = 0.7;
const JPEG_DATA_PREFIX = "data:image/jpeg;base64,";
const MAX_SIMULATED_PHOTOS = 4;

function resizeImageFileToJpeg(
  file: File
): Promise<{ base64: string; previewDataUrl: string }> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file);
    const img = new Image();

    img.onload = () => {
      try {
        const naturalWidth = img.naturalWidth || img.width;
        const naturalHeight = img.naturalHeight || img.height;

        if (!naturalWidth || !naturalHeight) {
          reject(new Error("No se pudieron leer las dimensiones de la imagen."));
          return;
        }

        const scale = Math.min(1, MAX_CAPTURE_WIDTH / naturalWidth);
        const width = Math.max(1, Math.round(naturalWidth * scale));
        const height = Math.max(1, Math.round(naturalHeight * scale));

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(
            new Error("No se pudo inicializar el canvas para redimensionar.")
          );
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);
        const previewDataUrl = canvas.toDataURL("image/jpeg", JPEG_QUALITY);

        if (!previewDataUrl.startsWith(JPEG_DATA_PREFIX)) {
          reject(new Error("No se pudo convertir la imagen a JPEG."));
          return;
        }

        resolve({
          base64: previewDataUrl.slice(JPEG_DATA_PREFIX.length),
          previewDataUrl,
        });
      } catch (err) {
        reject(
          err instanceof Error
            ? err
            : new Error("Error procesando la imagen seleccionada.")
        );
      } finally {
        URL.revokeObjectURL(objectUrl);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(
        new Error(
          "No se pudo cargar el archivo seleccionado. Verifica que sea una imagen válida."
        )
      );
    };

    img.src = objectUrl;
  });
}

export const CameraMonitor = forwardRef<
  CameraMonitorHandle,
  CameraMonitorProps
>(function CameraMonitor(
  {
    isAnalyzing = false,
    autoAnalyzeSingleUpload = true,
    onActiveChange,
    onSimulatedCountChange,
    onError,
    onSimulatedPhotoCaptured,
  },
  ref
) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const requestSeqRef = useRef<number>(0);
  const photoIdSeqRef = useRef<number>(0);

  const [isActive, setIsActive] = useState<boolean>(false);
  const [isStarting, setIsStarting] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");

  // Estado de Modo Simulación (hasta 3 fotos en secuencia)
  const [isProcessingPhoto, setIsProcessingPhoto] = useState<boolean>(false);
  const [simulatedPhotos, setSimulatedPhotos] = useState<SimulatedPhotoItem[]>(
    []
  );
  const [activePhotoIndex, setActivePhotoIndex] = useState<number>(0);
  const [autoAdvanceSequence, setAutoAdvanceSequence] = useState<boolean>(true);
  const [preferSimulationOverCamera, setPreferSimulationOverCamera] =
    useState<boolean>(false);

  // Refs sincronizadas para capturas imperativas desde el Director DJ
  const isActiveRef = useRef<boolean>(false);
  const simulatedPhotosRef = useRef<SimulatedPhotoItem[]>([]);
  const activePhotoIndexRef = useRef<number>(0);
  const autoAdvanceSequenceRef = useRef<boolean>(true);
  const preferSimulationRef = useRef<boolean>(false);

  isActiveRef.current = isActive;
  simulatedPhotosRef.current = simulatedPhotos;
  activePhotoIndexRef.current = activePhotoIndex;
  autoAdvanceSequenceRef.current = autoAdvanceSequence;
  preferSimulationRef.current = preferSimulationOverCamera;

  useEffect(() => {
    onSimulatedCountChange?.(simulatedPhotos.length);
  }, [simulatedPhotos.length, onSimulatedCountChange]);

  const stopStream = useCallback(() => {
    requestSeqRef.current += 1;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsActive(false);
    setIsStarting(false);
    onActiveChange?.(false);
  }, [onActiveChange]);

  const refreshVideoDevices = useCallback(async () => {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.enumerateDevices
    ) {
      return;
    }
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = all.filter((d) => d.kind === "videoinput");
      setDevices(videoInputs);
    } catch {
      // Ignorar si el navegador bloquea la enumeración
    }
  }, []);

  const startCamera = useCallback(
    async (deviceId?: string) => {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices?.getUserMedia
      ) {
        const msg =
          "Este navegador no soporta acceso a la cámara (o requiere HTTPS/localhost).";
        setCameraError(msg);
        onError?.(msg);
        return;
      }

      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }

      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      setIsStarting(true);
      setCameraError(null);

      try {
        const videoConstraints: MediaTrackConstraints = deviceId
          ? {
              deviceId: { exact: deviceId },
              width: { ideal: 640 },
              height: { ideal: 360 },
            }
          : {
              facingMode: "user",
              width: { ideal: 640 },
              height: { ideal: 360 },
            };

        const stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });

        if (requestSeqRef.current !== seq) {
          for (const track of stream.getTracks()) {
            track.stop();
          }
          return;
        }

        streamRef.current = stream;

        const activeTrack = stream.getVideoTracks()[0];
        const activeDeviceId = activeTrack?.getSettings().deviceId ?? "";
        if (activeDeviceId) {
          setSelectedDeviceId(activeDeviceId);
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {
            // autoPlay + muted ya inicia el video en la mayoría de navegadores
          });
        }

        setIsActive(true);
        setPreferSimulationOverCamera(false);
        setIsStarting(false);
        onActiveChange?.(true);
        void refreshVideoDevices();
      } catch (err) {
        if (requestSeqRef.current !== seq) return;
        let message = "No se pudo acceder a la cámara web.";
        if (err instanceof DOMException) {
          if (err.name === "NotAllowedError") {
            message =
              "Permiso de cámara denegado. Usa 'Subir foto de prueba' (hasta 3 en secuencia) para simular el ambiente.";
          } else if (err.name === "NotFoundError") {
            message =
              "No se detectó cámara conectada. Usa 'Subir foto de prueba' para probar el DJ reactivo.";
          } else if (err.name === "NotReadableError") {
            message =
              "La cámara está siendo usada por otra aplicación (Zoom, OBS, etc.).";
          }
        }
        setCameraError(message);
        setIsActive(false);
        setIsStarting(false);
        onActiveChange?.(false);
        onError?.(message);
      }
    },
    [onActiveChange, onError, refreshVideoDevices]
  );

  const handleCycleCamera = useCallback(() => {
    if (devices.length < 2) return;
    const currentIdx = devices.findIndex(
      (d) => d.deviceId === selectedDeviceId
    );
    const nextDevice = devices[(currentIdx + 1) % devices.length];
    if (nextDevice) {
      void startCamera(nextDevice.deviceId);
    }
  }, [devices, selectedDeviceId, startCamera]);

  const handleTriggerPhotoUpload = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files ?? []);
      event.target.value = "";
      if (files.length === 0) return;

      const imageFiles = files.filter((f) => f.type.startsWith("image/"));
      if (imageFiles.length === 0) {
        const msg = "Selecciona archivos de imagen válidos (JPG, PNG, WebP).";
        setCameraError(msg);
        onError?.(msg);
        return;
      }

      setIsProcessingPhoto(true);
      setCameraError(null);

      try {
        const currentList = simulatedPhotosRef.current;
        const incoming = imageFiles.slice(0, MAX_SIMULATED_PHOTOS);
        const processed: SimulatedPhotoItem[] = [];

        for (const file of incoming) {
          const { base64, previewDataUrl } = await resizeImageFileToJpeg(file);
          photoIdSeqRef.current += 1;
          processed.push({
            id: `sim-photo-${photoIdSeqRef.current}`,
            fileName: file.name,
            previewDataUrl,
            base64,
          });
        }

        // Si suben 2-3 fotos a la vez, armamos la secuencia completa; si suben 1 foto, la añadimos (máx 3) o reemplazamos la última
        let nextList: SimulatedPhotoItem[];
        let nextActiveIdx: number;

        if (processed.length > 1) {
          nextList = processed.slice(0, MAX_SIMULATED_PHOTOS);
          nextActiveIdx = 0;
        } else if (currentList.length < MAX_SIMULATED_PHOTOS) {
          nextList = [...currentList, processed[0]];
          nextActiveIdx = nextList.length - 1;
        } else {
          // Ya había 3 fotos: reemplazamos la foto actualmente seleccionada
          nextList = [...currentList];
          const replaceIdx = Math.min(
            activePhotoIndexRef.current,
            MAX_SIMULATED_PHOTOS - 1
          );
          nextList[replaceIdx] = processed[0];
          nextActiveIdx = replaceIdx;
        }

        setSimulatedPhotos(nextList);
        setActivePhotoIndex(nextActiveIdx);
        setPreferSimulationOverCamera(true);

        // Si se subió 1 sola foto y estamos en espera (sin secuencia múltiple corriendo), lanzamos lectura inicial inmediata
        if (
          processed.length === 1 &&
          currentList.length === 0 &&
          autoAnalyzeSingleUpload
        ) {
          onSimulatedPhotoCaptured?.(
            processed[0].base64,
            processed[0].fileName
          );
        }
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : "Error al procesar la foto de prueba.";
        setCameraError(msg);
        onError?.(msg);
      } finally {
        setIsProcessingPhoto(false);
      }
    },
    [autoAnalyzeSingleUpload, onError, onSimulatedPhotoCaptured]
  );

  const handleSelectPhoto = useCallback((index: number) => {
    setActivePhotoIndex(index);
    setPreferSimulationOverCamera(true);
  }, []);

  const handleRemovePhoto = useCallback((photoId: string) => {
    const next = simulatedPhotosRef.current.filter(
      (item) => item.id !== photoId
    );
    setSimulatedPhotos(next);
    setActivePhotoIndex((currIdx) =>
      next.length === 0 ? 0 : Math.min(currIdx, next.length - 1)
    );
    if (next.length === 0) {
      setPreferSimulationOverCamera(false);
    }
  }, []);

  const handleAnalyzeSpecificPhoto = useCallback(
    (photo: SimulatedPhotoItem, index: number) => {
      if (isAnalyzing) return;
      setActivePhotoIndex(index);
      setPreferSimulationOverCamera(true);
      onSimulatedPhotoCaptured?.(photo.base64, photo.fileName);
    },
    [isAnalyzing, onSimulatedPhotoCaptured]
  );

  const captureWebcamBase64 = useCallback((): string | null => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !streamRef.current) return null;
    if (
      video.readyState < 2 ||
      video.videoWidth === 0 ||
      video.videoHeight === 0
    ) {
      return null;
    }

    const scale = Math.min(1, MAX_CAPTURE_WIDTH / video.videoWidth);
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));

    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.drawImage(video, 0, 0, width, height);
    const dataUrl = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
    if (!dataUrl.startsWith(JPEG_DATA_PREFIX)) return null;
    return dataUrl.slice(JPEG_DATA_PREFIX.length);
  }, []);

  // Limpieza estricta de tracks al desmontar
  useEffect(() => {
    return () => {
      requestSeqRef.current += 1;
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      captureFrameBase64: () => captureWebcamBase64(),
      captureActiveFrame: (advanceSequence = false) => {
        const photos = simulatedPhotosRef.current;
        const useSim =
          photos.length > 0 &&
          (!isActiveRef.current || preferSimulationRef.current);

        if (useSim) {
          const safeIdx = Math.max(
            0,
            Math.min(activePhotoIndexRef.current, photos.length - 1)
          );
          const selected = photos[safeIdx];
          if (!selected) return null;

          if (
            advanceSequence &&
            autoAdvanceSequenceRef.current &&
            photos.length > 1
          ) {
            const nextIdx = (safeIdx + 1) % photos.length;
            setActivePhotoIndex(nextIdx);
          }

          return {
            imageBase64: selected.base64,
            source: "photo",
            sourceName: `Foto ${safeIdx + 1}: ${selected.fileName}`,
          };
        }

        const camBase64 = captureWebcamBase64();
        if (camBase64) {
          return {
            imageBase64: camBase64,
            source: "camera",
          };
        }

        return null;
      },
    }),
    [captureWebcamBase64]
  );

  const activePhoto = simulatedPhotos[activePhotoIndex] ?? null;
  const isShowingSimPreview =
    Boolean(activePhoto) && (!isActive || preferSimulationOverCamera);

  return (
    <div className="space-y-2.5">
      {/* Input oculto para subir hasta 3 fotos de prueba en secuencia */}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        multiple
        onChange={(e) => void handleFileChange(e)}
        className="hidden"
        aria-label="Subir fotos de prueba para análisis de ambiente"
      />

      {/* Vista principal: webcam en vivo o foto de simulación activa */}
      <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-slate-800 bg-slate-950">
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={`h-full w-full object-cover transition-opacity duration-300 ${
            isActive && !isShowingSimPreview ? "opacity-100" : "opacity-0"
          }`}
        />

        <canvas ref={canvasRef} className="hidden" aria-hidden="true" />

        {/* Si estamos usando foto simulada, mostrarla en el visor */}
        {isShowingSimPreview && activePhoto && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={activePhoto.previewDataUrl}
            alt={`Foto activa: ${activePhoto.fileName}`}
            className="absolute inset-0 h-full w-full object-cover"
          />
        )}

        {!isActive && !isShowingSimPreview && (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-full border border-slate-800 bg-slate-900 text-slate-400">
              <CameraOff className="h-5 w-5" />
            </div>
            <p className="text-xs font-medium text-slate-300">
              {isStarting ? "Solicitando acceso a la cámara..." : "Cámara apagada"}
            </p>
            <p className="max-w-[260px] text-[11px] text-slate-500">
              Enciende la webcam o carga hasta{" "}
              <span className="text-slate-300 font-medium">
                4 fotos de prueba
              </span>{" "}
              en secuencia (3 iniciales + monitoreo) para probar el DJ.
            </p>
          </div>
        )}

        {/* Badge superior izquierdo */}
        {isShowingSimPreview && activePhoto ? (
          <div className="pointer-events-none absolute left-2.5 top-2.5 flex items-center gap-1.5 rounded-full border border-amber-400/50 bg-slate-950/85 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-amber-300 backdrop-blur-sm">
            <Layers className="h-3 w-3" />
            <span>
              Simulación • Foto {activePhotoIndex + 1}/{simulatedPhotos.length}
            </span>
          </div>
        ) : isActive ? (
          <div className="pointer-events-none absolute left-2.5 top-2.5 flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-slate-950/80 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-emerald-300 backdrop-blur-sm">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse" />
            <span>Cámara activa</span>
          </div>
        ) : null}

        {/* Switch rápido a webcam si ambos están disponibles */}
        {isActive && simulatedPhotos.length > 0 && (
          <button
            type="button"
            onClick={() => setPreferSimulationOverCamera((prev) => !prev)}
            className="absolute right-2.5 top-2.5 rounded-full border border-slate-700 bg-slate-950/85 px-2.5 py-1 text-[10px] font-semibold text-slate-200 backdrop-blur-sm transition hover:border-emerald-500/50 hover:text-emerald-300"
          >
            {isShowingSimPreview ? "Usar Webcam" : "Usar Fotos"}
          </button>
        )}

        {/* Overlay de análisis en curso */}
        {isAnalyzing && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-emerald-950/35 backdrop-blur-[1px]">
            <div className="flex items-center gap-2 rounded-full border border-emerald-400/50 bg-slate-950/90 px-3 py-1.5 text-xs font-semibold text-emerald-300 shadow-lg">
              <ScanEye className="h-4 w-4 animate-pulse" />
              <span>Analizando ambiente...</span>
            </div>
          </div>
        )}
      </div>

      {/* Tira de secuencia de hasta 3 fotos de prueba */}
      {simulatedPhotos.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-slate-950/85 p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
              Secuencia de prueba ({simulatedPhotos.length}/
              {MAX_SIMULATED_PHOTOS})
            </span>
            {simulatedPhotos.length > 1 && (
              <button
                type="button"
                onClick={() => setAutoAdvanceSequence((prev) => !prev)}
                className={`rounded-md border px-2 py-0.5 text-[10px] font-semibold transition ${
                  autoAdvanceSequence
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : "border-slate-700 bg-slate-900 text-slate-400"
                }`}
              >
                {autoAdvanceSequence ? "Auto-avance: ON" : "Auto-avance: OFF"}
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {simulatedPhotos.map((photo, index) => {
              const selected =
                index === activePhotoIndex && isShowingSimPreview;
              return (
                <div
                  key={photo.id}
                  className={`group relative overflow-hidden rounded-lg border transition ${
                    selected
                      ? "border-emerald-400 ring-1 ring-emerald-400/50"
                      : "border-slate-800 hover:border-slate-600"
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectPhoto(index)}
                    className="block w-full text-left"
                    title={`Seleccionar Foto ${index + 1}: ${photo.fileName}`}
                  >
                    <div className="relative h-14 w-full bg-slate-900">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={photo.previewDataUrl}
                        alt={photo.fileName}
                        className="h-full w-full object-cover"
                      />
                      <span
                        className={`absolute left-1 top-1 rounded px-1.5 py-0.5 text-[9px] font-bold ${
                          selected
                            ? "bg-emerald-500 text-slate-950"
                            : "bg-slate-950/80 text-slate-200"
                        }`}
                      >
                        #{index + 1}
                      </span>
                    </div>
                  </button>

                  {/* Botones rápidos por miniatura */}
                  <div className="absolute right-1 top-1 flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={() => handleAnalyzeSpecificPhoto(photo, index)}
                      disabled={isAnalyzing}
                      title="Analizar esta foto ahora"
                      className="rounded bg-slate-950/80 p-1 text-emerald-300 transition hover:bg-emerald-500 hover:text-slate-950 disabled:opacity-40"
                    >
                      <ScanEye className="h-2.5 w-2.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleRemovePhoto(photo.id)}
                      disabled={isAnalyzing}
                      title="Quitar foto"
                      className="rounded bg-slate-950/80 p-1 text-slate-300 transition hover:bg-rose-500 hover:text-white disabled:opacity-40"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {cameraError && (
        <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
          {cameraError}
        </p>
      )}

      {/* Botones de Cámara + Subir foto de prueba */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => (isActive ? stopStream() : void startCamera())}
          disabled={isStarting}
          className={`inline-flex flex-1 min-w-[130px] items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition disabled:opacity-50 ${
            isActive
              ? "border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20"
              : "border-emerald-500/50 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
          }`}
        >
          {isActive ? (
            <>
              <CameraOff className="h-3.5 w-3.5" />
              <span>Apagar cámara</span>
            </>
          ) : (
            <>
              <Camera className="h-3.5 w-3.5" />
              <span>{isStarting ? "Conectando..." : "Encender cámara"}</span>
            </>
          )}
        </button>

        {isActive && devices.length > 1 && (
          <button
            type="button"
            onClick={handleCycleCamera}
            title="Cambiar cámara"
            className="inline-flex items-center justify-center rounded-xl border border-slate-700 bg-slate-950 px-2.5 py-2 text-xs font-semibold text-slate-300 transition hover:border-emerald-500/40 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={handleTriggerPhotoUpload}
          disabled={isProcessingPhoto || isAnalyzing}
          className="inline-flex flex-1 min-w-[140px] items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-emerald-500/50 hover:bg-slate-900 hover:text-emerald-200 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {isProcessingPhoto ? (
            <>
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Procesando...</span>
            </>
          ) : (
            <>
              <ImagePlus className="h-3.5 w-3.5 text-emerald-400" />
              <span>
                {simulatedPhotos.length === 0
                  ? "Subir foto de prueba"
                  : simulatedPhotos.length < MAX_SIMULATED_PHOTOS
                  ? `Agregar foto (${simulatedPhotos.length}/${MAX_SIMULATED_PHOTOS})`
                  : "Cambiar foto activa"}
              </span>
            </>
          )}
        </button>
      </div>
    </div>
  );
});
