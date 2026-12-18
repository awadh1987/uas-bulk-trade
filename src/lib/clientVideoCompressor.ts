"use client";

import {
  MAX_ITEM_VIDEO_DURATION_SEC,
  MAX_ITEM_VIDEO_DURATION_TOLERANCE_SEC,
  MAX_ITEM_VIDEO_SIZE_BYTES,
  TARGET_COMPRESSED_VIDEO_BYTES,
} from "@/lib/itemMediaTypes";

export interface ClientVideoCompressionResult {
  file: File;
  posterFile: File | null;
  durationSec: number;
  width: number;
  height: number;
  originalSizeBytes: number;
  sizeBytes: number;
  compressionProfile: string;
}

function pickSupportedRecorderMime(): { mimeType: string; ext: "webm" | "mp4" } | null {
  if (typeof window === "undefined" || typeof MediaRecorder === "undefined") return null;
  const candidates: Array<{ mimeType: string; ext: "webm" | "mp4" }> = [
    { mimeType: "video/mp4;codecs=avc1.42E01E,mp4a.40.2", ext: "mp4" },
    { mimeType: "video/mp4", ext: "mp4" },
    { mimeType: "video/webm;codecs=vp9,opus", ext: "webm" },
    { mimeType: "video/webm;codecs=vp8,opus", ext: "webm" },
    { mimeType: "video/webm", ext: "webm" },
  ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mimeType)) return c;
    } catch {
      // continue
    }
  }
  return null;
}

export async function captureVideoPosterFromFile(file: File): Promise<File | null> {
  if (typeof document === "undefined") return null;
  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.preload = "auto";
  video.muted = true;
  video.playsInline = true;
  video.src = objectUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("TIMEOUT")), 8000);
      video.onloadeddata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("LOAD_ERR"));
      };
    });

    const targetTime =
      Number.isFinite(video.duration) && video.duration > 0
        ? Math.min(0.5, video.duration / 2)
        : 0;
    if (targetTime > 0) {
      await new Promise<void>((resolve) => {
        const t = window.setTimeout(resolve, 2500);
        video.onseeked = () => {
          window.clearTimeout(t);
          resolve();
        };
        try {
          video.currentTime = targetTime;
        } catch {
          window.clearTimeout(t);
          resolve();
        }
      });
    }

    const w = Math.min(1280, video.videoWidth || 640);
    const h = Math.round((w / Math.max(1, video.videoWidth || 640)) * (video.videoHeight || 360));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(2, w);
    canvas.height = Math.max(2, h);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", 0.85)
    );
    if (!blob || blob.size === 0) return null;
    return new File([blob], "video-poster.jpg", { type: "image/jpeg" });
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
    video.removeAttribute("src");
    video.load();
  }
}

async function encodeCanvasPass(params: {
  sourceUrl: string;
  maxW: number;
  maxH: number;
  fps: number;
  videoBitsPerSecond: number;
  durationSec: number;
  mimeType: string;
  ext: "webm" | "mp4";
}): Promise<{ blob: Blob; width: number; height: number }> {
  const video = document.createElement("video");
  video.src = params.sourceUrl;
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";

  await new Promise<void>((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error("TIMEOUT")), 10000);
    video.onloadeddata = () => {
      window.clearTimeout(t);
      resolve();
    };
    video.onerror = () => {
      window.clearTimeout(t);
      reject(new Error("LOAD_ERROR"));
    };
  });

  const srcW = video.videoWidth || 1280;
  const srcH = video.videoHeight || 720;
  const scale = Math.min(1, params.maxW / srcW, params.maxH / srcH);
  const outW = Math.max(2, Math.floor((srcW * scale) / 2) * 2);
  const outH = Math.max(2, Math.floor((srcH * scale) / 2) * 2);

  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("CANVAS_UNAVAILABLE");

  const stream = canvas.captureStream(params.fps);
  const recorder = new MediaRecorder(stream, {
    mimeType: params.mimeType,
    videoBitsPerSecond: params.videoBitsPerSecond,
  });

  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stopPromise = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: params.mimeType.split(";")[0] }));
    recorder.onerror = () => reject(new Error("RECORDER_ERROR"));
  });

  let rafId = 0;
  let stopped = false;
  const drawFrame = () => {
    if (stopped) return;
    ctx.drawImage(video, 0, 0, outW, outH);
    if (!video.paused && !video.ended && video.currentTime < MAX_ITEM_VIDEO_DURATION_SEC) {
      rafId = window.requestAnimationFrame(drawFrame);
    }
  };

  recorder.start(250);
  await video.play();
  drawFrame();

  await new Promise<void>((resolve) => {
    const hardStopMs = Math.min(MAX_ITEM_VIDEO_DURATION_SEC, params.durationSec) * 1000 + 350;
    const timer = window.setTimeout(resolve, hardStopMs);
    video.onended = () => {
      window.clearTimeout(timer);
      resolve();
    };
  });

  stopped = true;
  if (rafId) window.cancelAnimationFrame(rafId);
  video.pause();
  if (recorder.state !== "inactive") recorder.stop();
  stream.getTracks().forEach((t) => t.stop());

  const blob = await stopPromise;
  video.removeAttribute("src");
  video.load();
  return { blob, width: outW, height: outH };
}

/**
 * Browser HD-first video compressor fallback (1080p -> 720p -> 540p -> 480p @ 24fps).
 * Used automatically when server ffmpeg is unavailable or when an upload must stay
 * under the 5 MB / proxy limit before hitting the server.
 */
export async function compressVideoInBrowserHdFirst(
  file: File,
  options?: { maxBytes?: number; targetBytes?: number; maxDurationSec?: number }
): Promise<ClientVideoCompressionResult> {
  const maxBytes = options?.maxBytes ?? MAX_ITEM_VIDEO_SIZE_BYTES;
  const targetBytes = options?.targetBytes ?? TARGET_COMPRESSED_VIDEO_BYTES;
  const maxDur = options?.maxDurationSec ?? MAX_ITEM_VIDEO_DURATION_SEC;

  const objectUrl = URL.createObjectURL(file);
  try {
    const meta = await new Promise<{ duration: number; width: number; height: number }>(
      (resolve, reject) => {
        const v = document.createElement("video");
        v.preload = "metadata";
        v.muted = true;
        v.src = objectUrl;
        const t = window.setTimeout(() => reject(new Error("TIMEOUT")), 8000);
        v.onloadedmetadata = () => {
          window.clearTimeout(t);
          resolve({
            duration: Number.isFinite(v.duration) ? v.duration : 0,
            width: v.videoWidth || 1280,
            height: v.videoHeight || 720,
          });
        };
        v.onerror = () => {
          window.clearTimeout(t);
          reject(new Error("INVALID_VIDEO"));
        };
      }
    );

    if (meta.duration > Math.max(maxDur, MAX_ITEM_VIDEO_DURATION_TOLERANCE_SEC)) {
      throw new Error(
        `الفيديو يتجاوز الحد الأقصى للمدة (${maxDur} ثانية — مدة الملف ${Math.ceil(meta.duration)}ث) / Video exceeds ${maxDur}s maximum duration (${Math.ceil(meta.duration)}s).`
      );
    }

    const posterFile = await captureVideoPosterFromFile(file);
    const chosen = pickSupportedRecorderMime();
    if (!chosen) {
      throw new Error(
        "المتصفح لا يدعم إعادة ضغط الفيديو محلياً. يرجى اختيار فيديو ≤ 5MB و ≤ 15 ثانية / Browser cannot re-encode video locally. Please select a video <= 5 MB and <= 15s."
      );
    }

    const effectiveDur = Math.max(1, Math.min(maxDur, meta.duration || maxDur));
    const targetBps = Math.max(350_000, Math.floor(((targetBytes * 8) / effectiveDur) * 0.88));

    const ladder = [
      { label: "1080p HD (Browser)", maxW: 1920, maxH: 1080, fps: 30, bps: Math.min(targetBps, 4_200_000) },
      { label: "720p HD (Browser)", maxW: 1280, maxH: 720, fps: 30, bps: Math.min(Math.floor(targetBps * 0.85), 2_600_000) },
      { label: "540p (24fps Browser)", maxW: 960, maxH: 540, fps: 24, bps: Math.min(Math.floor(targetBps * 0.72), 1_600_000) },
      { label: "480p (24fps Browser)", maxW: 854, maxH: 480, fps: 24, bps: Math.min(Math.floor(targetBps * 0.6), 1_100_000) },
    ];

    for (const tier of ladder) {
      if (tier.maxH === 1080 && meta.height <= 720 && meta.width <= 1280) continue;
      const encoded = await encodeCanvasPass({
        sourceUrl: objectUrl,
        maxW: tier.maxW,
        maxH: tier.maxH,
        fps: tier.fps,
        videoBitsPerSecond: tier.bps,
        durationSec: effectiveDur,
        mimeType: chosen.mimeType,
        ext: chosen.ext,
      });

      if (encoded.blob.size > 0 && encoded.blob.size <= maxBytes) {
        const baseName = file.name.replace(/\.[^.]+$/, "") || "item-video";
        const compressedFile = new File([encoded.blob], `${baseName}-hd.${chosen.ext}`, {
          type: chosen.ext === "mp4" ? "video/mp4" : "video/webm",
        });
        return {
          file: compressedFile,
          posterFile,
          durationSec: Math.min(maxDur, Math.round(effectiveDur * 10) / 10),
          width: encoded.width,
          height: encoded.height,
          originalSizeBytes: file.size,
          sizeBytes: compressedFile.size,
          compressionProfile: tier.label,
        };
      }
    }

    throw new Error(
      "تعذر ضغط الفيديو في المتصفح إلى ≤ 5 ميجابايت (الحد الأقصى 5MB و 15 ثانية) / Could not compress video under 5 MB in browser (max 5 MB & 15s)."
    );
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
