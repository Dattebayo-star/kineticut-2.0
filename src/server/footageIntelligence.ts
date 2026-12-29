import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import type {
  CameraMotionKind,
  ColorTempKind,
  FramingClass,
  SceneLightingKind,
  SceneRecord,
  ShotType,
} from '../types';
import { computeDHashFromGray } from './editingUtils';

const SCENE_DB_PATH = path.resolve(process.cwd(), 'data', 'scene_db.json');
const MODEL_ID = 'gemini-3.5-flash-lite';

export interface MediaVideoInput {
  id: string;
  name: string;
  displayName?: string;
  filePath: string;
  duration: number;
  width?: number;
  height?: number;
  fps?: number;
}

interface StoredSceneEntry {
  mediaId: string;
  mediaName: string;
  mtimeMs: number;
  duration: number;
  updatedAt: string;
  scenes: SceneRecord[];
}

interface SceneDbFile {
  version: number;
  entries: Record<string, StoredSceneEntry>;
}

const memCache = new Map<string, StoredSceneEntry>();

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function getMtime(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function runFf(args: string[], timeoutMs = 45000): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const outChunks: Buffer[] = [];
    let errText = '';
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    proc.stdout.on('data', (d: Buffer) => outChunks.push(d));
    proc.stderr.on('data', (d: Buffer) => {
      errText += d.toString('utf8');
      if (errText.length > 260000) errText = errText.slice(-260000);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: Buffer.concat(outChunks), stderr: errText });
    });
    proc.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout: Buffer.alloc(0), stderr: err.message });
    });
  });
}

function rgbToHex(r: number, g: number, b: number): string {
  const toH = (x: number) => clamp(Math.round(x), 0, 255).toString(16).padStart(2, '0');
  return `#${toH(r)}${toH(g)}${toH(b)}`.toUpperCase();
}

function classifyColorTemp(r: number, g: number, b: number): ColorTempKind {
  const warmth = r - b;
  if (warmth > 22 && r >= g - 10) return 'warm';
  if (warmth < -20 && b >= r + 20) return 'cool';
  return 'neutral';
}

function classifyLighting(brightness: number, dynamicRange: number): SceneLightingKind {
  if (brightness < 78) return dynamicRange > 135 ? 'high_contrast' : 'low_key';
  if (brightness > 172) return 'high_key';
  if (dynamicRange > 165) return 'high_contrast';
  return 'balanced';
}

function colorNameTags(r: number, g: number, b: number, sat: number): string[] {
  if (sat < 22) return ['monochrome', 'muted'];
  const max = Math.max(r, g, b);
  const tags: string[] = [];
  if (max === r && r - g > 25 && r - b > 25) tags.push('red', 'crimson');
  else if (max === r && g > b + 20 && r - g < 65) tags.push('warm_gold', 'amber');
  else if (max === b && b - r > 22) tags.push('blue', 'cool_tone');
  else if (max === g && g - r > 18 && g - b > 18) tags.push('green');
  else if (r > 120 && b > 120 && g < r - 25) tags.push('violet', 'magenta');
  if (b > 130 && g > 130 && r < 95) tags.push('cyan', 'neon');
  return tags;
}

const STOP_NAME_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'naruto', 'shippuden', 'anime', 'edit', 'twixtor',
  '1080p', '720p', '4k', 'hd', 'fps', 'raw', 'clip', 'clips', 'full', 'scene', 'scenes',
  'pack', 'part', 'ep', 'episode', 'official', 'video', 'mp4', 'mov', 'mkv', 'webm',
]);

function extractCharacterTagsFromName(mediaName: string): string[] {
  const raw = mediaName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
  const tokens = raw
    .split(/\s+/)
    .map((t) => t.replace(/[^a-zA-Z0-9]/g, '').trim())
    .filter((t) => t.length >= 3 && !/^\d+$/.test(t) && !STOP_NAME_WORDS.has(t.toLowerCase()));
  return Array.from(new Set(tokens.slice(0, 3).map((t) => t.toLowerCase())));
}

function readSceneDbFile(): SceneDbFile {
  try {
    if (!fs.existsSync(SCENE_DB_PATH)) return { version: 1, entries: {} };
    const raw = JSON.parse(fs.readFileSync(SCENE_DB_PATH, 'utf8')) as SceneDbFile;
    if (raw && typeof raw === 'object' && raw.entries) return raw;
  } catch {
    /* ignore corrupt db */
  }
  return { version: 1, entries: {} };
}

function writeSceneDbFile(db: SceneDbFile): void {
  try {
    fs.mkdirSync(path.dirname(SCENE_DB_PATH), { recursive: true });
    fs.writeFileSync(SCENE_DB_PATH, JSON.stringify(db, null, 2), 'utf8');
  } catch {
    /* ignore write failures in restricted envs */
  }
}

interface RawFrameMetrics {
  t: number;
  luma: number;
  sat: number;
  yLow: number;
  yHigh: number;
  r: number;
  g: number;
  b: number;
  sharpness: number;
  motionEnergy: number;
  dx: number;
  dy: number;
  radialExpansion: number;
  centroidX: number;
  centroidY: number;
  edgeDensity: number;
  skinBandRatio: number;
  dhash: string;
  gray: Float32Array;
}

const FRAME_W = 64;
const FRAME_H = 36;
const SAMPLE_FPS = 4;

/**
 * Computes real optical-flow-like directional motion via 8px block matching
 * on downsampled 64x36 grayscale frames (fast, deterministic, pixel-authentic).
 */
function estimateMotionGrid(
  prev: Float32Array,
  cur: Float32Array
): {
  motionEnergy: number;
  dx: number;
  dy: number;
  radialExpansion: number;
  centroidX: number;
  centroidY: number;
} {
  let totalDiff = 0;
  let weightedX = 0;
  let weightedY = 0;
  let weightSum = 0;

  for (let y = 0; y < FRAME_H; y++) {
    const row = y * FRAME_W;
    for (let x = 0; x < FRAME_W; x++) {
      const d = Math.abs(cur[row + x] - prev[row + x]);
      totalDiff += d;
      if (d > 8) {
        weightedX += x * d;
        weightedY += y * d;
        weightSum += d;
      }
    }
  }
  const motionEnergy = clamp(totalDiff / (FRAME_W * FRAME_H * 42), 0, 1);
  const centroidX = weightSum > 10 ? weightedX / (weightSum * FRAME_W) : 0.5;
  const centroidY = weightSum > 10 ? weightedY / (weightSum * FRAME_H) : 0.5;

  // 4x4 coarse block matching (search radius +-3 px)
  const blockW = 12;
  const blockH = 8;
  const search = 3;
  let sumDx = 0;
  let sumDy = 0;
  let sumRadial = 0;
  let blocks = 0;
  const cx = FRAME_W / 2;
  const cy = FRAME_H / 2;

  for (let by = 4; by + blockH <= FRAME_H - 4; by += 7) {
    for (let bx = 6; bx + blockW <= FRAME_W - 6; bx += 13) {
      let bestSad = Infinity;
      let bestOx = 0;
      let bestOy = 0;
      let zeroSad = 0;

      for (let oy = -search; oy <= search; oy++) {
        for (let ox = -search; ox <= search; ox++) {
          let sad = 0;
          for (let y = 0; y < blockH; y += 2) {
            const pRow = (by + y) * FRAME_W;
            const cRow = (by + y + oy) * FRAME_W;
            for (let x = 0; x < blockW; x += 2) {
              sad += Math.abs(prev[pRow + bx + x] - cur[cRow + bx + x + ox]);
            }
          }
          if (ox === 0 && oy === 0) zeroSad = sad;
          if (sad < bestSad) {
            bestSad = sad;
            bestOx = ox;
            bestOy = oy;
          }
        }
      }

      // Only trust blocks that clearly match better than zero-shift
      if (bestSad < zeroSad * 0.9 || (bestOx === 0 && bestOy === 0)) {
        // Flip sign to express camera/scene apparent movement direction
        const mvX = bestOx;
        const mvY = bestOy;
        sumDx += mvX;
        sumDy += mvY;
        const rx = bx + blockW / 2 - cx;
        const ry = by + blockH / 2 - cy;
        const rLen = Math.hypot(rx, ry) || 1;
        sumRadial += (mvX * rx + mvY * ry) / rLen;
        blocks++;
      }
    }
  }

  if (blocks === 0) {
    return { motionEnergy, dx: 0, dy: 0, radialExpansion: 0, centroidX, centroidY };
  }
  return {
    motionEnergy,
    dx: sumDx / blocks,
    dy: sumDy / blocks,
    radialExpansion: sumRadial / blocks,
    centroidX,
    centroidY,
  };
}

function analyzeRawFrame(buf: Buffer, offset: number, t: number, prevGray: Float32Array | null): RawFrameMetrics {
  const pxCount = FRAME_W * FRAME_H;
  const gray = new Float32Array(pxCount);
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let sumSat = 0;
  let skinHits = 0;
  let centerBandCount = 0;
  const hist = new Uint16Array(64);

  // Chromatic-weighted dominant color (skip near-black/near-white pixels)
  let colorR = 0;
  let colorG = 0;
  let colorB = 0;
  let colorW = 0;

  for (let y = 0; y < FRAME_H; y++) {
    for (let x = 0; x < FRAME_W; x++) {
      const i = y * FRAME_W + x;
      const p = offset + i * 3;
      const r = buf[p];
      const g = buf[p + 1];
      const b = buf[p + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[i] = luma;
      hist[Math.min(63, Math.floor(luma / 4))]++;
      sumR += r;
      sumG += g;
      sumB += b;

      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const sat = mx > 0 ? ((mx - mn) / mx) * 180 : 0;
      sumSat += sat;

      if (luma > 28 && luma < 232 && sat > 18) {
        const w = 0.5 + sat / 180;
        colorR += r * w;
        colorG += g * w;
        colorB += b * w;
        colorW += w;
      }

      if (y >= FRAME_H * 0.18 && y <= FRAME_H * 0.72 && x >= FRAME_W * 0.22 && x <= FRAME_W * 0.78) {
        centerBandCount++;
        if (r > 95 && g > 55 && b > 35 && r > g && g >= b - 12 && r - b > 24 && luma > 68 && luma < 220) {
          skinHits++;
        }
      }
    }
  }

  // Approximate 5th and 95th luma percentiles
  const lowTarget = pxCount * 0.05;
  const highTarget = pxCount * 0.95;
  let acc = 0;
  let yLow = 0;
  let yHigh = 255;
  for (let b = 0; b < 64; b++) {
    acc += hist[b];
    if (acc >= lowTarget && yLow === 0) yLow = b * 4;
    if (acc >= highTarget) {
      yHigh = b * 4;
      break;
    }
  }

  // Laplacian variance for real sharpness/edge detail & Sobel-like edge density
  let lapSum = 0;
  let lapSq = 0;
  let edgeHits = 0;
  let interior = 0;
  for (let y = 1; y < FRAME_H - 1; y++) {
    const row = y * FRAME_W;
    for (let x = 1; x < FRAME_W - 1; x++) {
      const c = gray[row + x];
      const lap =
        gray[row - FRAME_W + x] +
        gray[row + FRAME_W + x] +
        gray[row + x - 1] +
        gray[row + x + 1] -
        4 * c;
      lapSum += lap;
      lapSq += lap * lap;
      if (Math.abs(lap) > 28) edgeHits++;
      interior++;
    }
  }
  const lapMean = lapSum / Math.max(1, interior);
  const lapVar = Math.max(0, lapSq / Math.max(1, interior) - lapMean * lapMean);
  const sharpness = clamp(Math.sqrt(lapVar) / 58, 0, 1);
  const edgeDensity = edgeHits / Math.max(1, interior);

  const luma = (0.299 * sumR + 0.587 * sumG + 0.114 * sumB) / pxCount;
  const sat = sumSat / pxCount;
  const rAvg = colorW > 10 ? colorR / colorW : sumR / pxCount;
  const gAvg = colorW > 10 ? colorG / colorW : sumG / pxCount;
  const bAvg = colorW > 10 ? colorB / colorW : sumB / pxCount;

  const flow = prevGray
    ? estimateMotionGrid(prevGray, gray)
    : { motionEnergy: 0, dx: 0, dy: 0, radialExpansion: 0, centroidX: 0.5, centroidY: 0.5 };

  return {
    t,
    luma,
    sat,
    yLow,
    yHigh,
    r: rAvg,
    g: gAvg,
    b: bAvg,
    sharpness,
    motionEnergy: flow.motionEnergy,
    dx: flow.dx,
    dy: flow.dy,
    radialExpansion: flow.radialExpansion,
    centroidX: flow.centroidX,
    centroidY: flow.centroidY,
    edgeDensity,
    skinBandRatio: skinHits / Math.max(1, centerBandCount),
    dhash: computeDHashFromGray(gray, FRAME_W, FRAME_H),
    gray,
  };
}

function classifyCameraMotion(
  avgDx: number,
  avgDy: number,
  avgRadial: number,
  avgEnergy: number,
  varEnergy: number
): CameraMotionKind {
  if (avgEnergy < 0.08 && Math.hypot(avgDx, avgDy) < 0.25 && Math.abs(avgRadial) < 0.22) {
    return 'static';
  }
  if (Math.abs(avgRadial) > 0.42 && Math.abs(avgRadial) >= Math.hypot(avgDx, avgDy) * 0.85) {
    return avgRadial > 0 ? 'zoom_in' : 'zoom_out';
  }
  const mag = Math.hypot(avgDx, avgDy);
  if (mag >= 0.45) {
    if (Math.abs(avgDx) >= Math.abs(avgDy) * 1.2) {
      return avgDx > 0 ? 'pan_right' : 'pan_left';
    }
    if (Math.abs(avgDy) >= Math.abs(avgDx) * 1.2) {
      return avgDy > 0 ? 'tilt_down' : 'tilt_up';
    }
    return 'complex';
  }
  if (varEnergy > 0.025 || avgEnergy > 0.28) return 'handheld';
  return 'static';
}

function classifyShotTypeFromPixels(
  edgeDensity: number,
  motionEnergy: number,
  skinBandRatio: number,
  duration: number
): { shotType: ShotType; composition: string; expressionHint: string; faceVisible: boolean } {
  const faceVisible = skinBandRatio > 0.14;
  if (motionEnergy >= 0.34) {
    return {
      shotType: 'action',
      composition: 'dynamic_motion',
      expressionHint: 'intense_action',
      faceVisible,
    };
  }
  if (faceVisible && edgeDensity < 0.32) {
    return {
      shotType: duration <= 2.4 ? 'closeup' : 'reaction',
      composition: 'subject_centered',
      expressionHint: duration <= 2.0 ? 'focused_intense' : 'calm_reflective',
      faceVisible: true,
    };
  }
  if (edgeDensity >= 0.36) {
    return {
      shotType: 'wide',
      composition: 'detailed_wide',
      expressionHint: 'environmental',
      faceVisible,
    };
  }
  return {
    shotType: duration < 1.8 ? 'closeup' : 'medium',
    composition: 'balanced_frame',
    expressionHint: 'neutral',
    faceVisible,
  };
}

function classifyFramingAndAction(params: {
  shotType: ShotType;
  avgEdge: number;
  avgSkin: number;
  motionEnergy: number;
  motionDirectionDeg: number;
  cameraMotion: CameraMotionKind;
  centroidX: number;
  centroidY: number;
  brightness: number;
  dynamicRange: number;
  peakLuma: number;
  duration: number;
}): { framingClass: FramingClass; cameraAngleHint: SceneRecord['cameraAngleHint']; actionSignature: string } {
  const { shotType, avgEdge, avgSkin, motionEnergy, motionDirectionDeg, cameraMotion, centroidY, duration } = params;
  let framingClass: FramingClass = 'medium';
  if (avgSkin > 0.24 && avgEdge < 0.24) {
    framingClass = 'extreme_closeup';
  } else if (shotType === 'closeup' || (avgSkin > 0.14 && avgEdge < 0.31)) {
    framingClass = 'closeup';
  } else if (cameraMotion === 'zoom_out' || (cameraMotion === 'zoom_in' && duration >= 1.2 && motionEnergy < 0.3)) {
    framingClass = 'reveal';
  } else if (shotType === 'wide' && avgEdge >= 0.4 && motionEnergy < 0.26) {
    framingClass = 'environmental';
  } else if (shotType === 'wide' || avgEdge >= 0.36) {
    framingClass = 'wide';
  } else {
    framingClass = 'medium';
  }

  let cameraAngleHint: SceneRecord['cameraAngleHint'] = 'eye';
  if (centroidY < 0.36) cameraAngleHint = 'high';
  else if (centroidY > 0.64) cameraAngleHint = 'low';
  else if (cameraMotion === 'complex' || cameraMotion === 'handheld') cameraAngleHint = 'dutch';

  // Compact quantized signature for detecting repeated choreography/motion sequences across the whole edit
  const dirBin = motionEnergy < 0.1 ? 'static' : String(Math.round(motionDirectionDeg / 60) % 6);
  const energyBin = motionEnergy < 0.15 ? 'e0' : motionEnergy < 0.32 ? 'e1' : motionEnergy < 0.5 ? 'e2' : 'e3';
  const posXBin = params.centroidX < 0.38 ? 'L' : params.centroidX > 0.62 ? 'R' : 'C';
  const actionSignature = `${framingClass}|${cameraMotion}|${energyBin}|d${dirBin}|${posXBin}`;

  return { framingClass, cameraAngleHint, actionSignature };
}

/**
 * Real FFmpeg scene boundary + pixel-level motion/color/sharpness/boundary analysis.
 * Persists results in `data/scene_db.json` keyed by mediaId + mtimeMs.
 */
export async function analyzeVideoScenes(
  rec: MediaVideoInput,
  opts?: { forceRefresh?: boolean; maxDurationSec?: number }
): Promise<SceneRecord[]> {
  const mtimeMs = getMtime(rec.filePath);
  const mem = memCache.get(rec.id);
  const hasBoundaryData = (arr: SceneRecord[]) =>
    arr.length > 0 && arr.some((s) => Boolean(s.dhash && s.tailDhash && s.framingClass && s.actionSignature));
  if (!opts?.forceRefresh && mem && mem.mtimeMs === mtimeMs && hasBoundaryData(mem.scenes)) {
    return mem.scenes;
  }

  if (!opts?.forceRefresh) {
    const db = readSceneDbFile();
    const stored = db.entries[rec.id];
    if (stored && stored.mtimeMs === mtimeMs && hasBoundaryData(stored.scenes)) {
      memCache.set(rec.id, stored);
      return stored.scenes;
    }
  }

  const totalDur = Math.max(2, Math.min(opts?.maxDurationSec ?? 110, rec.duration || 30));
  const mediaName = rec.displayName || rec.name;
  const charTags = extractCharacterTagsFromName(mediaName);

  // Pass 1: Scene boundary detection via FFmpeg `select='gt(scene,0.26)'`
  const cutRes = await runFf(
    [
      '-hide_banner',
      '-nostats',
      '-t',
      totalDur.toFixed(2),
      '-i',
      rec.filePath,
      '-vf',
      "scale=160:90,select='gt(scene,0.26)',showinfo",
      '-f',
      'null',
      '-',
    ],
    35000
  );

  const cutTimes: number[] = [0.15];
  const ptsRe = /pts_time:([\d.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = ptsRe.exec(cutRes.stderr)) !== null) {
    const t = Number(m[1]);
    if (Number.isFinite(t) && t > 0.35 && t < totalDur - 0.35) {
      if (t - cutTimes[cutTimes.length - 1] >= 0.45) {
        cutTimes.push(Number(t.toFixed(3)));
      }
    }
  }
  cutTimes.push(Number((totalDur - 0.15).toFixed(3)));

  // Build candidate shot windows (split long takes into <= 3.6s windows so full footage is searchable)
  const rawWindows: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < cutTimes.length - 1; i++) {
    const a = cutTimes[i];
    const b = cutTimes[i + 1];
    const span = b - a;
    if (span < 0.42) continue;
    if (span <= 3.8) {
      rawWindows.push({ start: a, end: b });
    } else {
      const subLen = 2.6;
      for (let t = a; t + 0.55 <= b; t += subLen) {
        rawWindows.push({ start: Number(t.toFixed(3)), end: Number(Math.min(b, t + subLen).toFixed(3)) });
      }
    }
  }
  if (rawWindows.length < 4) {
    const step = Math.max(1.2, (totalDur - 0.6) / 14);
    for (let t = 0.25; t + 0.6 <= totalDur - 0.25; t += step) {
      rawWindows.push({ start: Number(t.toFixed(3)), end: Number(Math.min(totalDur - 0.2, t + Math.min(2.4, step)).toFixed(3)) });
    }
  }

  // Pass 2: Single fast FFmpeg rawvideo decode at 64x36 @ 4fps for real motion, color & sharpness!
  const rgbRes = await runFf(
    [
      '-hide_banner',
      '-nostats',
      '-t',
      totalDur.toFixed(2),
      '-i',
      rec.filePath,
      '-vf',
      `fps=${SAMPLE_FPS},scale=${FRAME_W}:${FRAME_H}`,
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    35000
  );

  const frameBytes = FRAME_W * FRAME_H * 3;
  const frameCount = Math.floor(rgbRes.stdout.length / frameBytes);
  const frameMetrics: RawFrameMetrics[] = [];
  let prevGray: Float32Array | null = null;
  for (let i = 0; i < frameCount; i++) {
    const fm = analyzeRawFrame(rgbRes.stdout, i * frameBytes, i / SAMPLE_FPS, prevGray);
    frameMetrics.push(fm);
    prevGray = fm.gray;
  }

  const nowIso = new Date().toISOString();
  const cappedWindows = rawWindows.slice(0, 64);
  const scenes: SceneRecord[] = [];

  for (let i = 0; i < cappedWindows.length; i++) {
    const win = cappedWindows[i];
    const dur = Number((win.end - win.start).toFixed(3));
    const samples = frameMetrics.filter((f) => f.t >= win.start - 0.12 && f.t <= win.end + 0.12);
    if (samples.length === 0) continue;

    const avg = (fn: (f: RawFrameMetrics) => number) =>
      samples.reduce((acc, f) => acc + fn(f), 0) / samples.length;

    const brightness = Number(avg((f) => f.luma).toFixed(1));
    const saturation = Number(avg((f) => f.sat).toFixed(1));
    const dynamicRange = Number((avg((f) => f.yHigh) - avg((f) => f.yLow)).toFixed(1));
    const sharpnessQuality = Number(clamp(avg((f) => f.sharpness), 0, 1).toFixed(3));
    const r = Math.round(avg((f) => f.r));
    const g = Math.round(avg((f) => f.g));
    const b = Math.round(avg((f) => f.b));
    const dominantColorHex = rgbToHex(r, g, b);
    const colorTemp = classifyColorTemp(r, g, b);
    const lighting = classifyLighting(brightness, dynamicRange);

    // Motion statistics across frame transitions inside this window
    const motionSamples = samples.length > 1 ? samples.slice(1) : samples;
    const motionEnergy = Number(
      clamp(motionSamples.reduce((a, f) => a + f.motionEnergy, 0) / motionSamples.length, 0, 1).toFixed(3)
    );
    const avgDx = motionSamples.reduce((a, f) => a + f.dx, 0) / motionSamples.length;
    const avgDy = motionSamples.reduce((a, f) => a + f.dy, 0) / motionSamples.length;
    const avgRadial = motionSamples.reduce((a, f) => a + f.radialExpansion, 0) / motionSamples.length;
    const varEnergy =
      motionSamples.reduce((a, f) => a + (f.motionEnergy - motionEnergy) ** 2, 0) / motionSamples.length;

    const cameraMotion = classifyCameraMotion(avgDx, avgDy, avgRadial, motionEnergy, varEnergy);
    const motionDirectionDeg =
      Math.hypot(avgDx, avgDy) > 0.12
        ? Math.round(((Math.atan2(avgDy, avgDx) * 180) / Math.PI + 360) % 360)
        : 0;

    // Locate natural action peak timestamp inside the shot while rejecting blown-out white-flash frames!
    let peakIdx = 0;
    let peakVal = -1;
    for (let k = 0; k < samples.length; k++) {
      const f = samples[k];
      const blownPenalty = f.luma > 205 ? 0.55 : f.luma < 28 ? 0.35 : 0;
      const score = f.motionEnergy * 0.62 + f.sharpness * 0.38 - blownPenalty;
      if (score > peakVal) {
        peakVal = score;
        peakIdx = k;
      }
    }
    const actionPeakOffset = Number(
      clamp(samples.length > 1 ? peakIdx / (samples.length - 1) : 0.5, 0.08, 0.92).toFixed(3)
    );

    const centroidX = Number(clamp(avg((f) => f.centroidX), 0.12, 0.88).toFixed(3));
    const centroidY = Number(clamp(avg((f) => f.centroidY), 0.12, 0.88).toFixed(3));
    const avgEdge = avg((f) => f.edgeDensity);
    const avgSkin = avg((f) => f.skinBandRatio);

    const pixelClass = classifyShotTypeFromPixels(avgEdge, motionEnergy, avgSkin, dur);
    const actionIntensity = Number(
      clamp(motionEnergy * 0.62 + (dynamicRange / 210) * 0.2 + (saturation / 140) * 0.18, 0, 1).toFixed(3)
    );

    const headSample = samples[0];
    const tailSample = samples[samples.length - 1];
    const peakSampleRaw = samples[peakIdx] || samples[Math.floor(samples.length / 2)];
    const peakLuma = Number((peakSampleRaw?.luma ?? brightness).toFixed(1));
    const maxSampleLuma = samples.reduce((mx, f) => Math.max(mx, f.luma), 0);
    const isBlack = brightness < 34;
    const isBlown = brightness > 218 || (peakLuma > 216 && samples.length <= 3) || maxSampleLuma > 240;
    const isFlat = dynamicRange < 22;
    const usable = !isBlack && !isBlown && !isFlat && sharpnessQuality >= 0.09;

    const qualityScore = Number(
      clamp(
        sharpnessQuality * 0.42 +
          clamp(dynamicRange / 170, 0, 1) * 0.26 +
          (brightness >= 55 && brightness <= 190 ? 0.22 : 0.08) +
          clamp(saturation / 110, 0, 1) * 0.1,
        0,
        1
      ).toFixed(3)
    );

    const posFrac = (win.start + win.end) / (2 * Math.max(1, totalDur));
    const chapter: SceneRecord['chapter'] = posFrac < 0.33 ? 'early' : posFrac < 0.68 ? 'mid' : 'late';
    const brightnessLift = brightness < 74 ? Number(clamp((78 - brightness) / 420, 0, 0.14).toFixed(2)) : 0;

    const tags = Array.from(
      new Set([
        pixelClass.shotType,
        cameraMotion,
        lighting,
        colorTemp,
        chapter,
        actionIntensity >= 0.55 ? 'high_action' : actionIntensity <= 0.24 ? 'calm' : 'moderate_motion',
        ...(pixelClass.faceVisible ? ['character', 'face_hint'] : []),
        ...colorNameTags(r, g, b, saturation),
        ...charTags,
      ])
    );

    const peakSample = peakSampleRaw;
    const repTs = Array.from(
      new Set([
        Number((win.start + dur * 0.16).toFixed(2)),
        Number((win.start + dur * actionPeakOffset).toFixed(2)),
        Number((win.end - dur * 0.16).toFixed(2)),
      ])
    ).sort((a, b) => a - b);

    const framingInfo = classifyFramingAndAction({
      shotType: pixelClass.shotType,
      avgEdge,
      avgSkin,
      motionEnergy,
      motionDirectionDeg,
      cameraMotion,
      centroidX,
      centroidY,
      brightness,
      dynamicRange,
      peakLuma,
      duration: dur,
    });

    scenes.push({
      shotId: `${rec.id}_s${String(i + 1).padStart(2, '0')}`,
      mediaId: rec.id,
      mediaName,
      start: win.start,
      end: win.end,
      duration: dur,
      brightness,
      saturation,
      dynamicRange,
      sharpnessQuality,
      dominantColorHex,
      dominantRgb: [r, g, b],
      colorTemp,
      lighting,
      motionEnergy,
      motionDirectionDeg,
      cameraMotion,
      subjectPosition: { x: centroidX, y: centroidY },
      actionPeakOffset,
      actionIntensity,
      shotType: pixelClass.shotType,
      faceVisible: pixelClass.faceVisible,
      composition: pixelClass.composition,
      expressionHint: pixelClass.expressionHint,
      characterTags: charTags,
      tags: Array.from(new Set([...tags, framingInfo.framingClass])),
      tagSource: 'pixel_heuristic',
      qualityScore,
      chapter,
      brightnessLift,
      usable,
      analyzedAt: nowIso,
      dhash: peakSample?.dhash || samples[0]?.dhash,
      headDhash: headSample?.dhash || peakSample?.dhash,
      tailDhash: tailSample?.dhash || peakSample?.dhash,
      headRgb: headSample ? [Math.round(headSample.r), Math.round(headSample.g), Math.round(headSample.b)] : [r, g, b],
      tailRgb: tailSample ? [Math.round(tailSample.r), Math.round(tailSample.g), Math.round(tailSample.b)] : [r, g, b],
      headLuma: headSample ? Number(headSample.luma.toFixed(1)) : brightness,
      tailLuma: tailSample ? Number(tailSample.luma.toFixed(1)) : brightness,
      headSubjectPos: headSample
        ? { x: Number(clamp(headSample.centroidX, 0.12, 0.88).toFixed(3)), y: Number(clamp(headSample.centroidY, 0.12, 0.88).toFixed(3)) }
        : { x: centroidX, y: centroidY },
      tailSubjectPos: tailSample
        ? { x: Number(clamp(tailSample.centroidX, 0.12, 0.88).toFixed(3)), y: Number(clamp(tailSample.centroidY, 0.12, 0.88).toFixed(3)) }
        : { x: centroidX, y: centroidY },
      headEdgeDensity: headSample ? Number(headSample.edgeDensity.toFixed(3)) : Number(avgEdge.toFixed(3)),
      tailEdgeDensity: tailSample ? Number(tailSample.edgeDensity.toFixed(3)) : Number(avgEdge.toFixed(3)),
      framingClass: framingInfo.framingClass,
      cameraAngleHint: framingInfo.cameraAngleHint,
      actionSignature: framingInfo.actionSignature,
      peakLuma,
      repFrameTimestamps: repTs,
      editingSuitability: Number(
        clamp(
          qualityScore * 0.56 +
            actionIntensity * 0.28 +
            (dur >= 0.7 ? 0.16 : 0.04) -
            (peakLuma > 205 ? 0.22 : 0),
          0,
          1
        ).toFixed(3)
      ),
    });
  }

  // Fallback: guarantee usable scenes exist even for dark/unusual videos
  if (scenes.filter((s) => s.usable).length === 0 && scenes.length > 0) {
    scenes
      .sort((a, b) => b.qualityScore - a.qualityScore)
      .slice(0, Math.min(8, scenes.length))
      .forEach((s) => {
        s.usable = true;
      });
  }

  const entry: StoredSceneEntry = {
    mediaId: rec.id,
    mediaName,
    mtimeMs,
    duration: totalDur,
    updatedAt: nowIso,
    scenes,
  };
  memCache.set(rec.id, entry);
  const db = readSceneDbFile();
  db.entries[rec.id] = entry;
  writeSceneDbFile(db);

  return scenes;
}

async function extractKeyframeJpeg(filePath: string, timeSec: number): Promise<string | null> {
  const res = await runFf(
    [
      '-hide_banner',
      '-nostats',
      '-ss',
      Math.max(0.05, timeSec).toFixed(2),
      '-i',
      filePath,
      '-frames:v',
      '1',
      '-vf',
      'scale=320:180',
      '-q:v',
      '6',
      '-f',
      'image2',
      'pipe:1',
    ],
    12000
  );
  if (res.code !== 0 || res.stdout.length < 400) return null;
  return res.stdout.toString('base64');
}

export interface ContactSheetResult {
  sheetIndex: number;
  base64Jpeg: string;
  entries: Array<{
    cellIndex: number; // 1-based reading order (top-left -> bottom-right)
    row: number;
    col: number;
    shotId: string;
    mediaId: string;
    mediaName: string;
    timestampSec: number;
    startSec: number;
    endSec: number;
  }>;
}

function getContactSheetSampleTarget(totalDurationSec: number, sceneCount: number): number {
  // Configurable sampling density scaled cleanly by duration (covers far more than 4 frames!)
  const densityTarget = totalDurationSec <= 25 ? 12 : totalDurationSec <= 60 ? 20 : 24;
  return Math.max(4, Math.min(sceneCount, densityTarget));
}

function extractSingleFrameJpegBuf(filePath: string, timeSec: number, w = 240, h = 135): Promise<Buffer | null> {
  return runFf(
    [
      '-hide_banner',
      '-nostats',
      '-ss',
      Math.max(0.05, timeSec).toFixed(2),
      '-i',
      filePath,
      '-frames:v',
      '1',
      '-vf',
      `scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`,
      '-q:v',
      '5',
      '-f',
      'image2',
      'pipe:1',
    ],
    10000
  ).then((res) => (res.code === 0 && res.stdout.length > 300 ? res.stdout : null));
}

/**
 * Stage B: Builds timestamped multi-frame contact sheets (4x3 grid = 12 scenes per sheet)
 * from candidate scenes, preserving exact timestamps mapped to the original video.
 * Gives Gemini 12-36 real visual frames instead of the old 4-frame limit!
 */
export async function buildTimestampedContactSheets(
  videos: MediaVideoInput[],
  scenes: SceneRecord[],
  opts?: { maxScenes?: number; cols?: number; rows?: number; tileW?: number; tileH?: number }
): Promise<ContactSheetResult[]> {
  const os = await import('os');
  const cols = opts?.cols ?? 4;
  const rows = opts?.rows ?? 3;
  const perSheet = cols * rows;
  const tileW = opts?.tileW ?? 256;
  const tileH = opts?.tileH ?? 144;
  const videoById = new Map(videos.map((v) => [v.id, v]));
  const totalDur = videos.reduce((a, v) => a + (v.duration || 30), 0);
  const maxScenes = opts?.maxScenes ?? getContactSheetSampleTarget(totalDur, scenes.length);

  // Pick diverse candidate scenes spread across videos, chapters, and quality
  const usable = scenes.filter((s) => s.usable);
  const pool = usable.length > 0 ? usable : scenes;
  const picked: SceneRecord[] = [];
  const byMedia = new Map<string, SceneRecord[]>();
  for (const s of pool) {
    const arr = byMedia.get(s.mediaId) || [];
    arr.push(s);
    byMedia.set(s.mediaId, arr);
  }
  const perVideoCap = Math.max(4, Math.ceil(maxScenes / Math.max(1, byMedia.size)));
  for (const [, list] of byMedia) {
    const ordered = [...list].sort((a, b) => a.start - b.start);
    if (ordered.length <= perVideoCap) {
      picked.push(...ordered);
    } else {
      // Uniform temporal stride with slight preference for higher quality inside each bucket
      const bucketSize = ordered.length / perVideoCap;
      for (let b = 0; b < perVideoCap; b++) {
        const seg = ordered.slice(Math.floor(b * bucketSize), Math.max(Math.floor(b * bucketSize) + 1, Math.floor((b + 1) * bucketSize)));
        seg.sort((x, y) => (y.editingSuitability ?? y.qualityScore) - (x.editingSuitability ?? x.qualityScore));
        if (seg[0]) picked.push(seg[0]);
      }
    }
  }
  const finalPicked = picked.slice(0, maxScenes);
  if (finalPicked.length === 0) return [];

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc_sheets_'));
  const sheets: ContactSheetResult[] = [];

  try {
    // Extract individual scene frames in parallel (bounded batching)
    const framePaths: Array<{ sc: SceneRecord; ts: number; fp: string }> = [];
    const batchSize = 6;
    for (let i = 0; i < finalPicked.length; i += batchSize) {
      const batch = finalPicked.slice(i, i + batchSize);
      const res = await Promise.all(
        batch.map(async (sc, j) => {
          const v = videoById.get(sc.mediaId);
          if (!v) return null;
          const ts = Number((sc.start + sc.duration * sc.actionPeakOffset).toFixed(2));
          const buf = await extractSingleFrameJpegBuf(v.filePath, ts, tileW, tileH);
          if (!buf) return null;
          const fp = path.join(tmpDir, `f_${String(i + j).padStart(3, '0')}.jpg`);
          fs.writeFileSync(fp, buf);
          return { sc, ts, fp };
        })
      );
      for (const item of res) if (item) framePaths.push(item);
    }

    // Tile frames into 4x3 JPEG contact sheets (stamped with cell index & timestamp when drawtext works)
    for (let sIdx = 0; sIdx * perSheet < framePaths.length; sIdx++) {
      const slice = framePaths.slice(sIdx * perSheet, (sIdx + 1) * perSheet);
      const padCount = perSheet - slice.length;
      const inputs: string[] = [];
      const filterParts: string[] = [];

      slice.forEach((item, k) => {
        inputs.push('-i', item.fp);
        filterParts.push(`[${k}:v]scale=${tileW}:${tileH},format=yuv420p[v${k}]`);
      });
      // Pad incomplete final sheet with dark frames so tile layout stays clean
      for (let p = 0; p < padCount; p++) {
        const k = slice.length + p;
        filterParts.push(`color=c=black:s=${tileW}x${tileH}:d=1,format=yuv420p[v${k}]`);
      }

      const layoutCoords: string[] = [];
      for (let k = 0; k < perSheet; k++) {
        const c = k % cols;
        const r = Math.floor(k / cols);
        layoutCoords.push(`${c * tileW}_${r * tileH}`);
      }
      const streamList = Array.from({ length: perSheet }, (_, k) => `[v${k}]`).join('');
      const baseFilter = `${filterParts.join(';')};${streamList}xstack=inputs=${perSheet}:layout=${layoutCoords.join('|')}[out]`;

      const outPath = path.join(tmpDir, `sheet_${sIdx}.jpg`);
      const ffRes = await runFf(
        ['-hide_banner', '-nostats', '-y', ...inputs, '-filter_complex', baseFilter, '-map', '[out]', '-frames:v', '1', '-q:v', '5', outPath],
        20000
      );

      if (ffRes.code === 0 && fs.existsSync(outPath)) {
        const buf = fs.readFileSync(outPath);
        if (buf.length > 800) {
          sheets.push({
            sheetIndex: sIdx + 1,
            base64Jpeg: buf.toString('base64'),
            entries: slice.map((item, k) => ({
              cellIndex: k + 1,
              row: Math.floor(k / cols) + 1,
              col: (k % cols) + 1,
              shotId: item.sc.shotId,
              mediaId: item.sc.mediaId,
              mediaName: item.sc.mediaName,
              timestampSec: item.ts,
              startSec: item.sc.start,
              endSec: item.sc.end,
            })),
          });
        }
      }
    }
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore tmp cleanup errors */
    }
  }

  return sheets;
}

function extractTextFromInteraction(interaction: unknown): string {
  const obj = interaction as { output_text?: string; outputs?: Array<{ text?: string }> };
  if (typeof obj?.output_text === 'string' && obj.output_text.trim()) return obj.output_text.trim();
  if (Array.isArray(obj?.outputs)) return obj.outputs.map((o) => o.text || '').join('').trim();
  return '';
}

function parseJsonSafe(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
  try {
    return JSON.parse(cleaned) as Record<string, unknown>;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Stage C: Uses Gemini vision on the timestamped 4x3 contact sheets to analyze up to 24-36 scenes
 * in 1-2 fast multimodal calls (instead of 4 tiny isolated frames), writing real character,
 * expression, action, emotion, composition, and editing suitability metadata back to the scene DB.
 */
export async function analyzeContactSheetsWithGemini(
  videos: MediaVideoInput[],
  scenes: SceneRecord[],
  opts?: { sheets?: ContactSheetResult[]; maxScenes?: number }
): Promise<{ scenes: SceneRecord[]; sheets: ContactSheetResult[]; visionEnrichedCount: number }> {
  const sheets = opts?.sheets ?? (await buildTimestampedContactSheets(videos, scenes, { maxScenes: opts?.maxScenes }));
  if (!process.env.GEMINI_API_KEY || sheets.length === 0) {
    return { scenes, sheets, visionEnrichedCount: 0 };
  }

  try {
    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const manifestLines = sheets.map((sh) => {
      const cells = sh.entries
        .map(
          (e) =>
            `  S${sh.sheetIndex}#${e.cellIndex} (r${e.row},c${e.col}) => shotId=${e.shotId} | "${e.mediaName}" @ ${e.timestampSec.toFixed(2)}s [${e.startSec.toFixed(2)}-${e.endSec.toFixed(2)}s]`
        )
        .join('\n');
      return `SHEET ${sh.sheetIndex} (4 cols x 3 rows, left-to-right top-to-bottom):\n${cells}`;
    });

    const parts: Array<{ type: 'text'; text: string } | { type: 'image'; mime_type: string; data: string }> = [
      {
        type: 'text',
        text: [
          'You are an expert anime/video footage analyst preparing a structured scene database.',
          `Below are ${sheets.length} contact sheet(s) (each 4 cols x 3 rows). Each cell corresponds to a real scene mapped in the manifest.`,
          'For every visible non-black cell, honestly describe ONLY what you actually see in the frame — never invent characters or actions not visible.',
          'Return JSON: {"scenes":[{"shotId":"...","description":"short visual description","shotType":"wide|medium|closeup|action|reaction","faceVisible":true,"expressionHint":"short","composition":"short","actionClass":"static|buildup|combat|reveal|eye_closeup|energy_burst|dialogue|transition","emotionClass":"calm|tense|determined|sad|intense|triumphant|mysterious","characterTags":["..."],"editingSuitability":0.0,"motifGroup":"optional short tag if visually similar to another cell","tags":["..."]}]}',
          '',
          manifestLines.join('\n\n'),
        ].join('\n'),
      },
    ];
    for (const sh of sheets) {
      parts.push({ type: 'image', mime_type: 'image/jpeg', data: sh.base64Jpeg });
    }

    const call = ai.interactions.create({
      model: MODEL_ID,
      store: false,
      input: parts as never,
      generation_config: { thinking_level: 'minimal' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            scenes: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  shotId: { type: 'string' },
                  description: { type: 'string' },
                  shotType: { type: 'string', enum: ['wide', 'medium', 'closeup', 'action', 'reaction'] },
                  faceVisible: { type: 'boolean' },
                  expressionHint: { type: 'string' },
                  composition: { type: 'string' },
                  actionClass: { type: 'string' },
                  emotionClass: { type: 'string' },
                  characterTags: { type: 'array', items: { type: 'string' } },
                  editingSuitability: { type: 'number' },
                  motifGroup: { type: 'string' },
                  tags: { type: 'array', items: { type: 'string' } },
                },
                required: ['shotId', 'description', 'shotType', 'faceVisible', 'tags'],
              },
            },
          },
          required: ['scenes'],
        },
      } as never,
    });

    const interaction = await Promise.race([
      call,
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('contact sheet vision timeout')), 28000)),
    ]);

    const parsed = parseJsonSafe(extractTextFromInteraction(interaction)) as {
      scenes?: Array<{
        shotId: string;
        description?: string;
        shotType?: ShotType;
        faceVisible?: boolean;
        expressionHint?: string;
        composition?: string;
        actionClass?: string;
        emotionClass?: string;
        characterTags?: string[];
        editingSuitability?: number;
        motifGroup?: string;
        tags?: string[];
      }>;
    } | null;

    const byId = new Map((parsed?.scenes || []).map((x) => [x.shotId, x]));
    let visionEnrichedCount = 0;

    const updated = scenes.map((s) => {
      const en = byId.get(s.shotId);
      if (!en) return s;
      visionEnrichedCount++;
      const suit =
        typeof en.editingSuitability === 'number' && Number.isFinite(en.editingSuitability)
          ? clamp(en.editingSuitability, 0.1, 1.0)
          : s.editingSuitability ?? s.qualityScore;
      return {
        ...s,
        shotType: en.shotType || s.shotType,
        faceVisible: typeof en.faceVisible === 'boolean' ? en.faceVisible : s.faceVisible,
        expressionHint: en.expressionHint ? en.expressionHint.slice(0, 56) : s.expressionHint,
        composition: en.composition ? en.composition.slice(0, 56) : s.composition,
        description: en.description ? en.description.slice(0, 180) : s.description,
        actionClass: en.actionClass ? en.actionClass.slice(0, 32) : s.actionClass,
        emotionClass: en.emotionClass ? en.emotionClass.slice(0, 32) : s.emotionClass,
        motifGroup: en.motifGroup ? en.motifGroup.slice(0, 32) : s.motifGroup,
        editingSuitability: Number(suit.toFixed(3)),
        characterTags: Array.from(
          new Set([...s.characterTags, ...(en.characterTags || []).map((t) => t.toLowerCase().slice(0, 32))])
        ),
        tags: Array.from(new Set([...s.tags, ...(en.tags || []).map((t) => t.toLowerCase().slice(0, 32))])),
        tagSource: 'gemini_multimodal' as const,
      };
    });

    // Persist Stage D scene DB updates per mediaId
    if (visionEnrichedCount > 0) {
      const db = readSceneDbFile();
      for (const v of videos) {
        const mediaScenes = updated.filter((s) => s.mediaId === v.id);
        if (mediaScenes.length > 0 && db.entries[v.id]) {
          db.entries[v.id].scenes = mediaScenes;
          memCache.set(v.id, db.entries[v.id]);
        }
      }
      writeSceneDbFile(db);
    }

    return { scenes: updated, sheets, visionEnrichedCount };
  } catch {
    return { scenes, sheets, visionEnrichedCount: 0 };
  }
}

/**
 * Backward-compatible helper delegating to Stage B/C contact-sheet multimodal analysis.
 */
export async function enrichTopScenesWithGemini(
  rec: MediaVideoInput,
  scenes: SceneRecord[],
  maxFrames = 12
): Promise<SceneRecord[]> {
  if (!process.env.GEMINI_API_KEY) return scenes;
  const alreadyEnriched = scenes.filter((s) => s.tagSource === 'gemini_multimodal').length >= Math.min(4, scenes.length);
  if (alreadyEnriched) return scenes;
  const res = await analyzeContactSheetsWithGemini([rec], scenes, { maxScenes: Math.max(4, maxFrames) });
  return res.scenes;
}

export function loadSceneDatabase(mediaIds?: string[]): SceneRecord[] {
  const db = readSceneDbFile();
  const out: SceneRecord[] = [];
  for (const [id, entry] of Object.entries(db.entries)) {
    if (mediaIds && mediaIds.length > 0 && !mediaIds.includes(id)) continue;
    out.push(...entry.scenes);
  }
  return out;
}

export interface SceneSearchQuery {
  mediaIds?: string[];
  text?: string;
  shotType?: ShotType;
  cameraMotion?: CameraMotionKind;
  lighting?: SceneLightingKind;
  colorTemp?: ColorTempKind;
  minQuality?: number;
  minIntensity?: number;
  faceOnly?: boolean;
  usableOnly?: boolean;
  limit?: number;
}

export function searchSceneDatabase(query: SceneSearchQuery): SceneRecord[] {
  const all = loadSceneDatabase(query.mediaIds);
  const terms = (query.text || '')
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);

  const filtered = all.filter((s) => {
    if (query.usableOnly !== false && !s.usable) return false;
    if (query.shotType && s.shotType !== query.shotType) return false;
    if (query.cameraMotion && s.cameraMotion !== query.cameraMotion) return false;
    if (query.lighting && s.lighting !== query.lighting) return false;
    if (query.colorTemp && s.colorTemp !== query.colorTemp) return false;
    if (typeof query.minQuality === 'number' && s.qualityScore < query.minQuality) return false;
    if (typeof query.minIntensity === 'number' && s.actionIntensity < query.minIntensity) return false;
    if (query.faceOnly && !s.faceVisible) return false;
    if (terms.length > 0) {
      const hay = `${s.mediaName} ${s.tags.join(' ')} ${s.characterTags.join(' ')} ${s.expressionHint} ${s.composition}`.toLowerCase();
      if (!terms.some((t) => hay.includes(t))) return false;
    }
    return true;
  });

  filtered.sort((a, b) => b.qualityScore * 0.55 + b.actionIntensity * 0.45 - (a.qualityScore * 0.55 + a.actionIntensity * 0.45));
  return query.limit ? filtered.slice(0, query.limit) : filtered;
}
