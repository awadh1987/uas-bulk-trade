import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  MAX_ITEM_VIDEO_DURATION_SEC,
  MAX_ITEM_VIDEO_DURATION_TOLERANCE_SEC,
  MAX_ITEM_VIDEO_SIZE_BYTES,
  TARGET_COMPRESSED_VIDEO_BYTES,
} from "@/lib/itemMediaTypes";

const execFileAsync = promisify(execFile);

let cachedFfmpegAvailable: boolean | null = null;

export function isFfmpegAvailable(): boolean {
  if (cachedFfmpegAvailable !== null) return cachedFfmpegAvailable;
  try {
    execFileSync("ffmpeg", ["-version"], { stdio: "ignore", timeout: 4000 });
    execFileSync("ffprobe", ["-version"], { stdio: "ignore", timeout: 4000 });
    cachedFfmpegAvailable = true;
  } catch {
    cachedFfmpegAvailable = false;
  }
  return cachedFfmpegAvailable;
}

interface ProbeResult {
  durationSec: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
}

async function probeVideoFile(filePath: string): Promise<ProbeResult> {
  try {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        filePath,
      ],
      { timeout: 15000, maxBuffer: 2 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
        duration?: string;
      }>;
    };
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const videoStream = streams.find((s) => s.codec_type === "video");
    const hasAudio = streams.some((s) => s.codec_type === "audio");
    const rawDur = Number(parsed.format?.duration ?? videoStream?.duration ?? NaN);
    const durationSec = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : null;
    const width =
      typeof videoStream?.width === "number" && videoStream.width > 0 ? videoStream.width : null;
    const height =
      typeof videoStream?.height === "number" && videoStream.height > 0 ? videoStream.height : null;
    return { durationSec, width, height, hasAudio };
  } catch {
    return { durationSec: null, width: null, height: null, hasAudio: false };
  }
}

export type ServerVideoCompressionResult =
  | {
      ok: true;
      buffer: Buffer;
      posterBuffer: Buffer | null;
      mimeType: "video/mp4";
      ext: "mp4";
      durationSec: number | null;
      width: number | null;
      height: number | null;
      originalSizeBytes: number;
      sizeBytes: number;
      compressionProfile: string;
    }
  | {
      ok: false;
      code: "FFMPEG_UNAVAILABLE" | "DURATION_EXCEEDED" | "COMPRESSION_FAILED";
      error: string;
    };

interface CompressionTier {
  label: string;
  maxW: number;
  maxH: number;
  crf: number;
  audioKbps: number;
  fps?: number;
  bitrateCap?: boolean;
}

const COMPRESSION_LADDER: CompressionTier[] = [
  { label: "1080p HD (CRF 23)", maxW: 1920, maxH: 1080, crf: 23, audioKbps: 96 },
  { label: "1080p HD (CRF 26)", maxW: 1920, maxH: 1080, crf: 26, audioKbps: 96 },
  { label: "1080p HD (CRF 28)", maxW: 1920, maxH: 1080, crf: 28, audioKbps: 80 },
  { label: "720p HD (CRF 25)", maxW: 1280, maxH: 720, crf: 25, audioKbps: 80 },
  { label: "720p HD (CRF 28)", maxW: 1280, maxH: 720, crf: 28, audioKbps: 64 },
  { label: "540p (24fps)", maxW: 960, maxH: 540, crf: 28, audioKbps: 64, fps: 24, bitrateCap: true },
  { label: "480p (24fps)", maxW: 854, maxH: 480, crf: 30, audioKbps: 64, fps: 24, bitrateCap: true },
];

/**
 * Quality-first HD video compressor targeting <= 4.8 MB (hard cap <= 5 MB, max 15s).
 * Steps down 1080p -> 720p -> 540p/480p only as needed to meet the hard 5 MB cap,
 * and auto-generates a JPEG poster frame at ~0.5s.
 */
export async function compressVideoHdFirst(
  inputBuffer: Buffer,
  inputExt: string
): Promise<ServerVideoCompressionResult> {
  if (!isFfmpegAvailable()) {
    return {
      ok: false,
      code: "FFMPEG_UNAVAILABLE",
      error:
        "محرك ضغط الفيديو غير متوفر على الخادم حالياً (الحد الأقصى 5MB و 15 ثانية) / Server video compressor is unavailable (max 5 MB & 15s).",
    };
  }

  const originalSizeBytes = inputBuffer.byteLength;
  const safeExt = inputExt.toLowerCase() === "webm" ? "webm" : "mp4";
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "item-vid-"));
  const inputPath = path.join(tmpDir, `input.${safeExt}`);
  const outputPath = path.join(tmpDir, "output.mp4");
  const posterPath = path.join(tmpDir, "poster.jpg");

  try {
    fs.writeFileSync(inputPath, inputBuffer);
    const probe = await probeVideoFile(inputPath);

    if (probe.durationSec !== null && probe.durationSec > MAX_ITEM_VIDEO_DURATION_TOLERANCE_SEC + 0.45) {
      return {
        ok: false,
        code: "DURATION_EXCEEDED",
        error: `الفيديو يتجاوز الحد الأقصى للمدة (${MAX_ITEM_VIDEO_DURATION_SEC} ثانية — مدة الملف ${Math.ceil(probe.durationSec)}ث) / Video exceeds ${MAX_ITEM_VIDEO_DURATION_SEC}-second limit (${Math.ceil(probe.durationSec)}s).`,
      };
    }

    const effectiveDur = Math.max(
      1,
      Math.min(MAX_ITEM_VIDEO_DURATION_SEC, probe.durationSec ?? MAX_ITEM_VIDEO_DURATION_SEC)
    );

    let bestBuffer: Buffer | null = null;
    let bestProfile = "1080p HD";

    for (const tier of COMPRESSION_LADDER) {
      // Skip 1080p tiers if source height is already <= 720p to avoid pointless passes
      if (
        tier.maxH === 1080 &&
        probe.height !== null &&
        probe.width !== null &&
        probe.height <= 720 &&
        probe.width <= 1280
      ) {
        continue;
      }

      const audioKbps = probe.hasAudio ? tier.audioKbps : 0;
      const totalTargetKbps = Math.floor(((TARGET_COMPRESSED_VIDEO_BYTES * 8) / effectiveDur) / 1000);
      const maxVideoKbps = Math.max(250, Math.floor(totalTargetKbps * 0.94) - audioKbps);

      const vf = `scale='min(${tier.maxW},iw)':'min(${tier.maxH},ih)':force_original_aspect_ratio=decrease:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2`;
      const args: string[] = [
        "-y",
        "-i",
        inputPath,
        "-t",
        String(MAX_ITEM_VIDEO_DURATION_SEC),
        "-vf",
        vf,
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
      ];

      if (tier.fps) {
        args.push("-r", String(tier.fps));
      }

      if (tier.bitrateCap) {
        const capKbps = Math.max(220, Math.floor(maxVideoKbps * 0.9));
        args.push(
          "-b:v",
          `${capKbps}k`,
          "-maxrate",
          `${capKbps}k`,
          "-bufsize",
          `${capKbps * 2}k`
        );
      } else {
        args.push(
          "-crf",
          String(tier.crf),
          "-maxrate",
          `${maxVideoKbps}k`,
          "-bufsize",
          `${maxVideoKbps * 2}k`
        );
      }

      if (probe.hasAudio) {
        args.push("-c:a", "aac", "-b:a", `${audioKbps}k`, "-ac", "2");
      } else {
        args.push("-an");
      }
      args.push(outputPath);

      try {
        await execFileAsync("ffmpeg", args, { timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
      } catch {
        continue;
      }

      if (!fs.existsSync(outputPath)) continue;
      const outBuf = fs.readFileSync(outputPath);
      if (outBuf.byteLength === 0) continue;

      if (!bestBuffer || outBuf.byteLength < bestBuffer.byteLength) {
        bestBuffer = outBuf;
        bestProfile = tier.label;
      }

      if (outBuf.byteLength <= TARGET_COMPRESSED_VIDEO_BYTES) {
        bestBuffer = outBuf;
        bestProfile = tier.label;
        break;
      }
      if (outBuf.byteLength <= MAX_ITEM_VIDEO_SIZE_BYTES && tier.maxH <= 720) {
        bestBuffer = outBuf;
        bestProfile = tier.label;
        break;
      }
    }

    if (!bestBuffer || bestBuffer.byteLength > MAX_ITEM_VIDEO_SIZE_BYTES) {
      return {
        ok: false,
        code: "COMPRESSION_FAILED",
        error:
          "تعذر ضغط الفيديو إلى أقل من 5 ميجابايت مع الحفاظ على الوضوح. يرجى تقصير المدة أو اختيار ملف أصغر / Unable to compress video under the hard 5 MB limit.",
      };
    }

    // Write final chosen buffer back so ffprobe & poster match the exact delivered output
    fs.writeFileSync(outputPath, bestBuffer);
    const outProbe = await probeVideoFile(outputPath);

    // Auto-generate JPEG poster frame at ~0.5s (fallback to 0s for very short clips)
    let posterBuffer: Buffer | null = null;
    const seekSec =
      outProbe.durationSec !== null && outProbe.durationSec < 1
        ? Math.max(0, Math.round((outProbe.durationSec / 2) * 100) / 100)
        : 0.5;
    for (const ss of [String(seekSec), "0"]) {
      try {
        await execFileAsync(
          "ffmpeg",
          ["-y", "-ss", ss, "-i", outputPath, "-vframes", "1", "-q:v", "3", posterPath],
          { timeout: 15000 }
        );
        if (fs.existsSync(posterPath)) {
          const buf = fs.readFileSync(posterPath);
          if (buf.byteLength > 0) {
            posterBuffer = buf;
            break;
          }
        }
      } catch {
        // try fallback frame at 0s
      }
    }

    const finalDuration =
      outProbe.durationSec !== null
        ? Math.min(MAX_ITEM_VIDEO_DURATION_SEC, Math.round(outProbe.durationSec * 10) / 10)
        : probe.durationSec !== null
          ? Math.min(MAX_ITEM_VIDEO_DURATION_SEC, Math.round(probe.durationSec * 10) / 10)
          : null;

    return {
      ok: true,
      buffer: bestBuffer,
      posterBuffer,
      mimeType: "video/mp4",
      ext: "mp4",
      durationSec: finalDuration,
      width: outProbe.width,
      height: outProbe.height,
      originalSizeBytes,
      sizeBytes: bestBuffer.byteLength,
      compressionProfile: bestProfile,
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}
