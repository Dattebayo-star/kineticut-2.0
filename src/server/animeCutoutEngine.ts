import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';
import type { TextOverlay } from '../types';

export const MODEL_URL = 'https://huggingface.co/skytnt/anime-seg/resolve/main/isnetis.onnx';
export const MODEL_VERSION = 'isnetis-1024-v1';

const DEFAULT_MODEL_PATH = path.resolve(process.cwd(), 'models', 'isnetis.onnx');
const MATTES_CACHE_DIR = path.resolve(process.cwd(), 'uploads', 'mattes');
const MODEL_SIZE = 1024;

export interface MatteResult {
  mattePath: string;
  cached: boolean;
  usable: boolean;
  meanFgRatio: number;
  maxFgRatio: number;
  sampledFrames: number;
  durationSec: number;
  elapsedMs: number;
  reason?: string;
}

interface MatteCacheMeta {
  version: string;
  sourceMtimeMs: number;
  meanFgRatio: number;
  maxFgRatio: number;
  sampledFrames: number;
  durationSec: number;
  usable: boolean;
  reason?: string;
  createdAt: number;
}

interface OrtSessionLike {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, { data: Float32Array | ArrayLike<number> }>>;
}

interface OrtModuleLike {
  InferenceSession: {
    create(modelPath: string, opts?: Record<string, unknown>): Promise<OrtSessionLike>;
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => unknown;
}

let ortModulePromise: Promise<OrtModuleLike | null> | null = null;
let sessionPromise: Promise<OrtSessionLike | null> | null = null;
let reusedInputBuffer: Float32Array | null = null;

export function getCutoutModelPath(): string {
  return process.env.KINETICUT_CUTOUT_MODEL || DEFAULT_MODEL_PATH;
}

export function isCutoutModelAvailable(): boolean {
  try {
    const p = getCutoutModelPath();
    return fs.existsSync(p) && fs.statSync(p).size > 10_000_000;
  } catch {
    return false;
  }
}

export function getMatteCacheStats(): { fileCount: number; totalBytes: number; modelAvailable: boolean; modelPath: string } {
  const modelPath = getCutoutModelPath();
  const modelAvailable = isCutoutModelAvailable();
  try {
    if (!fs.existsSync(MATTES_CACHE_DIR)) {
      return { fileCount: 0, totalBytes: 0, modelAvailable, modelPath };
    }
    const entries = fs.readdirSync(MATTES_CACHE_DIR).filter((f) => f.endsWith('.mp4'));
    let totalBytes = 0;
    for (const f of entries) {
      try {
        totalBytes += fs.statSync(path.join(MATTES_CACHE_DIR, f)).size;
      } catch {
        /* ignore */
      }
    }
    return { fileCount: entries.length, totalBytes, modelAvailable, modelPath };
  } catch {
    return { fileCount: 0, totalBytes: 0, modelAvailable, modelPath };
  }
}

export function clearMatteCache(): number {
  let removed = 0;
  try {
    if (!fs.existsSync(MATTES_CACHE_DIR)) return 0;
    for (const f of fs.readdirSync(MATTES_CACHE_DIR)) {
      if (f.startsWith('matte_') && (f.endsWith('.mp4') || f.endsWith('.json'))) {
        try {
          fs.unlinkSync(path.join(MATTES_CACHE_DIR, f));
          removed++;
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
  return removed;
}

/**
 * Determines whether a TextOverlay should composite behind the segmented anime character.
 * - Explicit `overlay.behindSubject === false` always opts out.
 * - Explicit `overlay.behindSubject === true` always opts in.
 * - By default, giant background typography (`bg_giant_name`, and `echo_serif` when `echoBack !== false`)
 *   automatically sits behind the character silhouette on export.
 */
export function shouldCompositeBehindSubject(overlay: TextOverlay | undefined): boolean {
  if (!overlay) return false;
  if (overlay.behindSubject === false) return false;
  if (overlay.behindSubject === true) return true;
  if (overlay.style === 'bg_giant_name') return true;
  if (overlay.style === 'echo_serif' && overlay.echoBack !== false) return true;
  return false;
}

async function loadOrt(): Promise<OrtModuleLike | null> {
  if (!ortModulePromise) {
    ortModulePromise = import('onnxruntime-node')
      .then((mod) => {
        const candidate = (mod as unknown as { default?: OrtModuleLike }).default || (mod as unknown as OrtModuleLike);
        return candidate?.InferenceSession ? candidate : null;
      })
      .catch(() => null);
  }
  return ortModulePromise;
}

async function getSession(): Promise<{ ort: OrtModuleLike; session: OrtSessionLike } | null> {
  if (!isCutoutModelAvailable()) return null;
  const ort = await loadOrt();
  if (!ort) return null;
  if (!sessionPromise) {
    const modelPath = getCutoutModelPath();
    const threads = Math.max(1, Math.min(4, os.cpus()?.length || 2));
    sessionPromise = ort.InferenceSession.create(modelPath, {
      executionProviders: ['cpu'],
      intraOpNumThreads: threads,
      graphOptimizationLevel: 'all',
    }).catch(() => null);
  }
  const session = await sessionPromise;
  if (!session) return null;
  return { ort, session };
}

function computeLetterboxGeometry(workW: number, workH: number): {
  innerW: number;
  innerH: number;
  padX: number;
  padY: number;
} {
  if (workW >= workH) {
    const innerW = MODEL_SIZE;
    const innerH = Math.max(2, Math.round((MODEL_SIZE * workH) / workW / 2) * 2);
    const padX = 0;
    const padY = Math.floor((MODEL_SIZE - innerH) / 2);
    return { innerW, innerH, padX, padY };
  }
  const innerH = MODEL_SIZE;
  const innerW = Math.max(2, Math.round((MODEL_SIZE * workW) / workH / 2) * 2);
  const padX = Math.floor((MODEL_SIZE - innerW) / 2);
  const padY = 0;
  return { innerW, innerH, padX, padY };
}

function refineAlpha(raw: number): number {
  const v = Math.max(0, Math.min(1, raw));
  // Mild haze suppression on sky/shadows while keeping soft anti-aliased anime hair/line edges
  const lo = 0.04;
  const hi = 0.92;
  if (v <= lo) return 0;
  if (v >= hi) return 255;
  const t = (v - lo) / (hi - lo);
  const smooth = t * t * (3 - 2 * t);
  return Math.round(smooth * 255);
}

function extractPaddedRgbFrames(opts: {
  mediaPath: string;
  sourceStart: number;
  sourceSpan: number;
  speed: number;
  workW: number;
  workH: number;
  sampleFps: number;
  innerW: number;
  innerH: number;
  padX: number;
  padY: number;
  maxSamples: number;
  outRawPath: string;
}): Promise<number> {
  return new Promise((resolve, reject) => {
    const speedFactor = Math.max(0.25, Math.min(4.0, opts.speed || 1));
    const vf = [
      `setpts=PTS/${speedFactor.toFixed(4)}`,
      `fps=${opts.sampleFps.toFixed(4)}`,
      `scale=${opts.workW}:${opts.workH}:force_original_aspect_ratio=increase`,
      `crop=${opts.workW}:${opts.workH}`,
      `scale=${opts.innerW}:${opts.innerH}:flags=bilinear`,
      `pad=${MODEL_SIZE}:${MODEL_SIZE}:${opts.padX}:${opts.padY}:black`,
      `format=rgb24`,
    ].join(',');

    const proc = spawn('ffmpeg', [
      '-y',
      '-loglevel', 'error',
      '-ss', Math.max(0, opts.sourceStart).toFixed(3),
      '-t', Math.max(0.1, opts.sourceSpan).toFixed(3),
      '-i', opts.mediaPath,
      '-an',
      '-vf', vf,
      '-frames:v', String(Math.max(1, opts.maxSamples)),
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      opts.outRawPath,
    ]);
    let stderr = '';
    proc.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(opts.outRawPath)) {
        const frameBytes = MODEL_SIZE * MODEL_SIZE * 3;
        const size = fs.statSync(opts.outRawPath).size;
        resolve(Math.floor(size / frameBytes));
      } else {
        reject(new Error(stderr.trim() || `FFmpeg RGB extraction failed (${code})`));
      }
    });
    proc.on('error', reject);
  });
}

function encodeGrayMatteToMp4(opts: {
  rawGrayPath: string;
  innerW: number;
  innerH: number;
  workW: number;
  workH: number;
  sampleFps: number;
  targetFps: number;
  targetDurSec: number;
  outMp4Path: string;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const tmpOut = `${opts.outMp4Path}.tmp.mp4`;
    const vf = [
      `scale=${opts.workW}:${opts.workH}:flags=bilinear`,
      `framerate=fps=${opts.targetFps}:interp_start=0:interp_end=255:scene=100`,
      `tpad=stop_mode=clone:stop_duration=0.5`,
      `trim=duration=${Math.max(0.1, opts.targetDurSec).toFixed(3)}`,
      `setpts=PTS-STARTPTS`,
      `format=yuv420p`,
    ].join(',');

    const proc = spawn('ffmpeg', [
      '-y',
      '-loglevel', 'error',
      '-f', 'rawvideo',
      '-pix_fmt', 'gray',
      '-s', `${opts.innerW}x${opts.innerH}`,
      '-framerate', opts.sampleFps.toFixed(4),
      '-i', opts.rawGrayPath,
      '-vf', vf,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '12',
      '-r', String(opts.targetFps),
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      tmpOut,
    ]);
    let stderr = '';
    proc.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
    proc.on('close', (code) => {
      if (code === 0 && fs.existsSync(tmpOut)) {
        fs.renameSync(tmpOut, opts.outMp4Path);
        resolve();
      } else {
        try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch { /* ignore */ }
        reject(new Error(stderr.trim() || `FFmpeg matte encode failed (${code})`));
      }
    });
    proc.on('error', reject);
  });
}

/**
 * Generates (or loads from disk cache) an anime character foreground alpha matte MP4
 * registered pixel-for-pixel to `buildClipFilterChain()`'s cover-crop frame geometry.
 * Runs `isnetis.onnx` on CPU via `onnxruntime-node` using adaptive keyframe sampling
 * and smooth linear frame interpolation to balance edge sharpness with CPU speed.
 */
export async function getOrCreateClipForegroundMatte(opts: {
  mediaId: string;
  mediaPath: string;
  sourceStart: number;
  sourceEnd: number;
  speed?: number;
  workW: number;
  workH: number;
  targetFps: number;
  sampleFps?: number;
  maxSamples?: number;
  onProgress?: (msg: string, ratio: number) => void;
}): Promise<MatteResult> {
  const tStart = Date.now();
  const speed = Math.max(0.25, Math.min(4.0, opts.speed || 1));
  const srcStart = Math.max(0, Number(opts.sourceStart) || 0);
  const srcEnd = Math.max(srcStart + 0.1, Number(opts.sourceEnd) || srcStart + 1.0);
  const srcSpan = srcEnd - srcStart;
  const clipDur = Math.max(0.1, srcSpan / speed);
  const workW = Math.max(64, Math.floor(opts.workW / 2) * 2);
  const workH = Math.max(64, Math.floor(opts.workH / 2) * 2);
  const targetFps = opts.targetFps === 60 ? 60 : 30;
  const requestedSampleFps = Math.max(1, Math.min(30, Number(opts.sampleFps) || 6));
  const maxSamples = Math.max(1, Math.min(60, Number(opts.maxSamples) || 12));
  const effectiveSampleFps =
    clipDur * requestedSampleFps > maxSamples ? Math.max(1, maxSamples / clipDur) : requestedSampleFps;

  let sourceMtimeMs = 0;
  try {
    sourceMtimeMs = fs.statSync(opts.mediaPath).mtimeMs;
  } catch {
    return {
      mattePath: '',
      cached: false,
      usable: false,
      meanFgRatio: 0,
      maxFgRatio: 0,
      sampledFrames: 0,
      durationSec: clipDur,
      elapsedMs: Date.now() - tStart,
      reason: 'Source media file missing',
    };
  }

  fs.mkdirSync(MATTES_CACHE_DIR, { recursive: true });
  const hash = crypto
    .createHash('sha1')
    .update(
      [
        MODEL_VERSION,
        opts.mediaId,
        sourceMtimeMs,
        srcStart.toFixed(3),
        srcEnd.toFixed(3),
        speed.toFixed(3),
        `${workW}x${workH}`,
        `sfps=${effectiveSampleFps.toFixed(2)}`,
        `tfps=${targetFps}`,
      ].join('|')
    )
    .digest('hex')
    .slice(0, 16);

  const mattePath = path.join(MATTES_CACHE_DIR, `matte_${hash}.mp4`);
  const metaPath = path.join(MATTES_CACHE_DIR, `matte_${hash}.json`);

  // Cache hit!
  if (fs.existsSync(mattePath) && fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as MatteCacheMeta;
      if (meta.version === MODEL_VERSION && meta.sourceMtimeMs === sourceMtimeMs) {
        return {
          mattePath,
          cached: true,
          usable: meta.usable,
          meanFgRatio: meta.meanFgRatio,
          maxFgRatio: meta.maxFgRatio,
          sampledFrames: meta.sampledFrames,
          durationSec: meta.durationSec,
          elapsedMs: Date.now() - tStart,
          reason: meta.reason,
        };
      }
    } catch {
      /* regenerate if meta corrupted */
    }
  }

  if (!isCutoutModelAvailable()) {
    return {
      mattePath: '',
      cached: false,
      usable: false,
      meanFgRatio: 0,
      maxFgRatio: 0,
      sampledFrames: 0,
      durationSec: clipDur,
      elapsedMs: Date.now() - tStart,
      reason: `Model not found at ${getCutoutModelPath()}`,
    };
  }

  const runtime = await getSession();
  if (!runtime) {
    return {
      mattePath: '',
      cached: false,
      usable: false,
      meanFgRatio: 0,
      maxFgRatio: 0,
      sampledFrames: 0,
      durationSec: clipDur,
      elapsedMs: Date.now() - tStart,
      reason: 'Could not initialize onnxruntime-node session',
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc_matte_'));
  const rawRgbPath = path.join(tmpDir, 'frames.rgb');
  const rawGrayPath = path.join(tmpDir, 'masks.gray');

  try {
    const { innerW, innerH, padX, padY } = computeLetterboxGeometry(workW, workH);
    const frameCount = await extractPaddedRgbFrames({
      mediaPath: opts.mediaPath,
      sourceStart: srcStart,
      sourceSpan: srcSpan,
      speed,
      workW,
      workH,
      sampleFps: effectiveSampleFps,
      innerW,
      innerH,
      padX,
      padY,
      maxSamples,
      outRawPath: rawRgbPath,
    });

    if (frameCount <= 0) {
      throw new Error('Zero video frames extracted for cutout matte.');
    }

    const inputName = runtime.session.inputNames[0] || 'img';
    const outputName = runtime.session.outputNames[0] || 'mask';
    const hw = MODEL_SIZE * MODEL_SIZE;
    const rgbFrameBytes = hw * 3;
    const innerBytes = innerW * innerH;

    if (!reusedInputBuffer || reusedInputBuffer.length !== 3 * hw) {
      reusedInputBuffer = new Float32Array(3 * hw);
    }

    const rgbFd = fs.openSync(rawRgbPath, 'r');
    const grayFd = fs.openSync(rawGrayPath, 'w');
    const frameBuf = Buffer.allocUnsafe(rgbFrameBytes);
    const outGrayBuf = Buffer.allocUnsafe(innerBytes);

    let totalFgSum = 0;
    let maxFgOverall = 0;

    try {
      for (let fi = 0; fi < frameCount; fi++) {
        opts.onProgress?.(`Cutting out anime subject (${fi + 1}/${frameCount})...`, fi / frameCount);
        const bytesRead = fs.readSync(rgbFd, frameBuf, 0, rgbFrameBytes, fi * rgbFrameBytes);
        if (bytesRead < rgbFrameBytes) break;

        // Convert RGB24 HWC [0..255] -> float32 NCHW [0..1]
        for (let i = 0; i < hw; i++) {
          const j = i * 3;
          reusedInputBuffer[i] = frameBuf[j] / 255;
          reusedInputBuffer[hw + i] = frameBuf[j + 1] / 255;
          reusedInputBuffer[2 * hw + i] = frameBuf[j + 2] / 255;
        }

        const tensor = new runtime.ort.Tensor('float32', reusedInputBuffer, [1, 3, MODEL_SIZE, MODEL_SIZE]);
        const outputs = await runtime.session.run({ [inputName]: tensor });
        const maskData = outputs[outputName]?.data;
        if (!maskData) {
          throw new Error(`ONNX output "${outputName}" missing.`);
        }

        let frameFgSum = 0;
        let frameFgMax = 0;
        let dstIdx = 0;
        for (let y = 0; y < innerH; y++) {
          const srcRow = (padY + y) * MODEL_SIZE + padX;
          for (let x = 0; x < innerW; x++) {
            const rawVal = Number(maskData[srcRow + x]) || 0;
            const alpha = refineAlpha(rawVal);
            outGrayBuf[dstIdx++] = alpha;
            frameFgSum += alpha / 255;
            if (rawVal > frameFgMax) frameFgMax = rawVal;
          }
        }
        totalFgSum += frameFgSum / innerBytes;
        if (frameFgMax > maxFgOverall) maxFgOverall = frameFgMax;
        fs.writeSync(grayFd, outGrayBuf);
      }
    } finally {
      fs.closeSync(rgbFd);
      fs.closeSync(grayFd);
    }

    const meanFgRatio = Number((totalFgSum / frameCount).toFixed(4));
    const maxFgRatio = Number(maxFgOverall.toFixed(4));
    const usable = meanFgRatio >= 0.025 && maxFgRatio >= 0.65 && meanFgRatio <= 0.92;
    const reason = usable
      ? undefined
      : meanFgRatio < 0.025 || maxFgRatio < 0.65
        ? `Low foreground confidence (mean=${meanFgRatio}, max=${maxFgRatio})`
        : `Foreground fills almost entire frame (mean=${meanFgRatio})`;

    const actualSampleFps = Math.max(0.5, frameCount / clipDur);
    await encodeGrayMatteToMp4({
      rawGrayPath,
      innerW,
      innerH,
      workW,
      workH,
      sampleFps: actualSampleFps,
      targetFps,
      targetDurSec: clipDur,
      outMp4Path: mattePath,
    });

    const meta: MatteCacheMeta = {
      version: MODEL_VERSION,
      sourceMtimeMs,
      meanFgRatio,
      maxFgRatio,
      sampledFrames: frameCount,
      durationSec: Number(clipDur.toFixed(3)),
      usable,
      reason,
      createdAt: Date.now(),
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));

    opts.onProgress?.('Subject matte ready', 1);
    return {
      mattePath,
      cached: false,
      usable,
      meanFgRatio,
      maxFgRatio,
      sampledFrames: frameCount,
      durationSec: meta.durationSec,
      elapsedMs: Date.now() - tStart,
      reason,
    };
  } catch (err) {
    return {
      mattePath: '',
      cached: false,
      usable: false,
      meanFgRatio: 0,
      maxFgRatio: 0,
      sampledFrames: 0,
      durationSec: clipDur,
      elapsedMs: Date.now() - tStart,
      reason: err instanceof Error ? err.message : 'Matte extraction error',
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}
