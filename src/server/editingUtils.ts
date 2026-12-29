import crypto from 'crypto';
import type {
  ClipItem,
  CreativeDirectionPlan,
  EditPhase,
  MusicTimeline,
  PipelineProgressEvent,
  SceneRecord,
  TransitionKind,
} from '../types';

export type ProgressCallback = (event: PipelineProgressEvent) => void;

export function emitProgress(
  cb: ProgressCallback | undefined,
  stage: PipelineProgressEvent['stage'],
  label: string,
  progress: number,
  status: PipelineProgressEvent['status'] = 'running',
  detail?: string
): void {
  if (!cb) return;
  try {
    cb({
      stage,
      label,
      progress: Math.max(0, Math.min(100, Math.round(progress))),
      status,
      detail,
      ts: new Date().toISOString(),
    });
  } catch {
    /* never let progress listeners interrupt editing */
  }
}

export function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Computes a real 64-bit perceptual difference hash (dHash, 16-char hex)
 * directly from a grayscale frame buffer by sampling a 9x8 grid and comparing
 * each pixel to its right neighbor. Invariant to mild brightness/gamma shifts.
 */
export function computeDHashFromGray(gray: Float32Array | number[], width: number, height: number): string {
  const gw = 9;
  const gh = 8;
  const grid = new Float32Array(gw * gh);

  for (let gy = 0; gy < gh; gy++) {
    const sy0 = Math.floor((gy * height) / gh);
    const sy1 = Math.max(sy0 + 1, Math.floor(((gy + 1) * height) / gh));
    for (let gx = 0; gx < gw; gx++) {
      const sx0 = Math.floor((gx * width) / gw);
      const sx1 = Math.max(sx0 + 1, Math.floor(((gx + 1) * width) / gw));
      let sum = 0;
      let count = 0;
      for (let y = sy0; y < sy1 && y < height; y++) {
        const row = y * width;
        for (let x = sx0; x < sx1 && x < width; x++) {
          sum += gray[row + x] || 0;
          count++;
        }
      }
      grid[gy * gw + gx] = count > 0 ? sum / count : 0;
    }
  }

  let hex = '';
  for (let gy = 0; gy < gh; gy++) {
    let byte = 0;
    for (let gx = 0; gx < 8; gx++) {
      const bit = grid[gy * gw + gx] < grid[gy * gw + gx + 1] ? 1 : 0;
      byte = (byte << 1) | bit;
    }
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

const POPCOUNT_NIBBLE = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/**
 * Exact Hamming distance between two 64-bit dHash hex strings (0..64).
 * <= 8  -> near-identical visual frame
 * <= 12 -> very similar composition/closeup
 */
export function computeHammingDistanceHex(a?: string, b?: string): number {
  if (!a || !b || a.length !== b.length) return 64;
  let dist = 0;
  for (let i = 0; i < a.length; i++) {
    const na = parseInt(a[i], 16);
    const nb = parseInt(b[i], 16);
    if (Number.isNaN(na) || Number.isNaN(nb)) return 64;
    dist += POPCOUNT_NIBBLE[(na ^ nb) & 0xf];
  }
  return dist;
}

export interface ValidatedSourceRangeResult {
  valid: boolean;
  sourceStart: number;
  sourceEnd: number;
  speed: number;
  timelineDuration: number;
  clampedToScene: boolean;
  clampedToMedia: boolean;
  adjustedSpeed: boolean;
  reason?: string;
}

/**
 * Strict source clip boundary validator (Phase 4).
 * Enforces:
 * - sourceStart >= 0 and sourceEnd <= mediaDuration
 * - Strictly respects analyzed scene [scene.start, scene.end] — NEVER silently
 *   extends past scene boundaries into unrelated footage!
 * - If requested timelineDuration needs more footage than remains inside the scene,
 *   adjusts playback speed smoothly within [minSpeed, maxSpeed] or trims timelineDuration.
 */
export function validateSourceRange(params: {
  requestedStart?: number;
  requestedTimelineDuration: number;
  requestedSpeed?: number;
  scene?: { start: number; end: number; actionPeakOffset?: number; duration?: number };
  mediaDuration: number;
  minSpeed?: number;
  maxSpeed?: number;
  minTimelineDur?: number;
  centerOnPeak?: boolean;
}): ValidatedSourceRangeResult {
  const minSpeed = params.minSpeed ?? 0.5;
  const maxSpeed = params.maxSpeed ?? 2.2;
  const minTimelineDur = params.minTimelineDur ?? 0.24;
  const mediaDur = Math.max(0.4, Number(params.mediaDuration) || 0.4);
  const reqSpeed = clampNum(Number(params.requestedSpeed) || 1, minSpeed, maxSpeed);
  const reqDur = Math.max(minTimelineDur, Number(params.requestedTimelineDuration) || 0.5);

  const rawSceneStart = params.scene ? Number(params.scene.start) : 0;
  const rawSceneEnd = params.scene ? Number(params.scene.end) : mediaDur;
  const boundStart = clampNum(rawSceneStart, 0, Math.max(0, mediaDur - 0.1));
  const boundEnd = clampNum(rawSceneEnd, boundStart + 0.1, mediaDur);
  const clampedToMedia = Boolean(params.scene && rawSceneEnd > mediaDur + 0.001);
  const availSpan = Math.max(0.1, boundEnd - boundStart);

  let clampedToScene = false;
  let adjustedSpeed = false;
  let speed = reqSpeed;
  const desiredSpan = reqDur * speed;

  let srcStart: number;
  let srcEnd: number;

  if (desiredSpan <= availSpan + 0.001) {
    // Scene easily fits the requested span
    const useSpan = Math.min(availSpan, desiredSpan);
    if (params.centerOnPeak && params.scene && typeof params.scene.actionPeakOffset === 'number') {
      const peakSec = boundStart + availSpan * clampNum(params.scene.actionPeakOffset, 0.08, 0.92);
      srcStart = clampNum(peakSec - useSpan * 0.48, boundStart, boundEnd - useSpan);
    } else if (typeof params.requestedStart === 'number' && Number.isFinite(params.requestedStart)) {
      const clampedReq = clampNum(params.requestedStart, boundStart, boundEnd - useSpan);
      if (Math.abs(clampedReq - params.requestedStart) > 0.01) clampedToScene = true;
      srcStart = clampedReq;
    } else {
      srcStart = boundStart;
    }
    srcEnd = srcStart + useSpan;
  } else {
    // Requested span exceeds the analyzed scene! NEVER spill past scene.end!
    clampedToScene = true;
    srcStart = boundStart;
    srcEnd = boundEnd;
    // Try fitting timeline duration by smoothly adjusting speed down toward minSpeed
    const idealSpeed = availSpan / reqDur;
    if (idealSpeed >= minSpeed) {
      speed = Number(clampNum(idealSpeed, minSpeed, maxSpeed).toFixed(2));
      adjustedSpeed = Math.abs(speed - reqSpeed) > 0.01;
    } else {
      speed = minSpeed;
      adjustedSpeed = true;
    }
  }

  // Final hard safety invariant
  srcStart = Number(clampNum(srcStart, boundStart, boundEnd - 0.05).toFixed(3));
  srcEnd = Number(clampNum(srcEnd, srcStart + 0.05, boundEnd).toFixed(3));
  const actualSpan = Math.max(0.05, srcEnd - srcStart);
  const timelineDuration = Number((actualSpan / speed).toFixed(3));

  const valid =
    srcStart >= -0.001 &&
    srcEnd <= mediaDur + 0.001 &&
    srcEnd > srcStart + 0.04 &&
    (!params.scene || (srcStart >= boundStart - 0.002 && srcEnd <= boundEnd + 0.002)) &&
    timelineDuration >= minTimelineDur * 0.85;

  const reasons: string[] = [];
  if (clampedToMedia) reasons.push('clamped_to_media_duration');
  if (clampedToScene) reasons.push('clamped_to_scene_bounds');
  if (adjustedSpeed) reasons.push(`speed_adjusted_to_${speed.toFixed(2)}x`);

  return {
    valid,
    sourceStart: srcStart,
    sourceEnd: srcEnd,
    speed: Number(speed.toFixed(2)),
    timelineDuration,
    clampedToScene,
    clampedToMedia,
    adjustedSpeed,
    reason: reasons.length > 0 ? reasons.join(', ') : undefined,
  };
}

export type DuplicateKind =
  | 'exact_duplicate'
  | 'overlapping_segment'
  | 'same_scene_reuse'
  | 'near_identical_visual'
  | 'excessive_reuse';

export interface DuplicateFinding {
  kind: DuplicateKind;
  clipIndex: number;
  conflictsWithIndex: number;
  detail: string;
  hammingDistance?: number;
  overlapSec?: number;
  exempted: boolean;
}

export interface GlobalDuplicateReport {
  findings: DuplicateFinding[];
  activeDuplicateCount: number;
  exemptedCount: number;
  uniqueSceneCount: number;
  footageClipCount: number;
  uniqueRatio: number; // 0..1
}

/**
 * Global timeline-wide duplicate detector (Phase 5).
 * Checks ALL pairs across the entire timeline (not just consecutive!) for:
 * - exact duplicates (same mediaId & ~identical sourceStart/sourceEnd)
 * - overlapping source segments (>= 0.18s or >= 30% overlap)
 * - repeated shotId reuse
 * - perceptual dHash near-identical frames / repeated closeups (Hamming <= 10)
 * - excessive reuse (>= 3 uses of same scene/bucket)
 * Respects `clip.intentionalReuse === true` exemptions (motifs, callbacks, flashbacks).
 */
export function detectGlobalDuplicates(
  clips: ClipItem[],
  sceneById: Map<string, SceneRecord>,
  opts?: {
    dhashThreshold?: number;
    maxSceneUses?: number;
    ignoreCards?: boolean;
  }
): GlobalDuplicateReport {
  const dhashThreshold = opts?.dhashThreshold ?? 9;
  const maxSceneUses = opts?.maxSceneUses ?? 2;
  const findings: DuplicateFinding[] = [];

  const footage = clips
    .map((clip, index) => ({ clip, index }))
    .filter((x) => (opts?.ignoreCards === false ? true : !x.clip.blackCard && x.clip.phase !== 'outro'));

  const uniqueShotIds = new Set<string>();
  const sceneUseMap = new Map<string, number[]>();

  for (let a = 0; a < footage.length; a++) {
    const cur = footage[a];
    const scCur = cur.clip.shotId ? sceneById.get(cur.clip.shotId) : undefined;
    const key = cur.clip.shotId || `${cur.clip.mediaId}:${Math.round(cur.clip.sourceStart * 2) / 2}`;
    uniqueShotIds.add(key);

    const prevUses = sceneUseMap.get(key) || [];
    if (prevUses.length >= maxSceneUses) {
      findings.push({
        kind: 'excessive_reuse',
        clipIndex: cur.index,
        conflictsWithIndex: prevUses[0],
        detail: `Clip #${cur.index + 1} reuses ${key} for the ${prevUses.length + 1}th time (max ${maxSceneUses}).`,
        exempted: Boolean(cur.clip.intentionalReuse),
      });
    }
    prevUses.push(cur.index);
    sceneUseMap.set(key, prevUses);

    for (let b = 0; b < a; b++) {
      const prev = footage[b];
      const exempted = Boolean(cur.clip.intentionalReuse || prev.clip.intentionalReuse);

      if (cur.clip.mediaId === prev.clip.mediaId) {
        const startDiff = Math.abs(cur.clip.sourceStart - prev.clip.sourceStart);
        const endDiff = Math.abs(cur.clip.sourceEnd - prev.clip.sourceEnd);
        const overlap = Math.min(cur.clip.sourceEnd, prev.clip.sourceEnd) - Math.max(cur.clip.sourceStart, prev.clip.sourceStart);
        const minSpan = Math.max(0.1, Math.min(cur.clip.sourceEnd - cur.clip.sourceStart, prev.clip.sourceEnd - prev.clip.sourceStart));

        if (startDiff < 0.22 && endDiff < 0.28) {
          findings.push({
            kind: 'exact_duplicate',
            clipIndex: cur.index,
            conflictsWithIndex: prev.index,
            detail: `Clip #${cur.index + 1} is an exact duplicate of #${prev.index + 1} (${cur.clip.sourceStart.toFixed(2)}-${cur.clip.sourceEnd.toFixed(2)}s).`,
            overlapSec: Number(Math.max(0, overlap).toFixed(2)),
            exempted,
          });
          continue;
        }
        if (overlap >= 0.18 || overlap / minSpan >= 0.3) {
          findings.push({
            kind: 'overlapping_segment',
            clipIndex: cur.index,
            conflictsWithIndex: prev.index,
            detail: `Clip #${cur.index + 1} overlaps #${prev.index + 1} by ${overlap.toFixed(2)}s in the same source video.`,
            overlapSec: Number(overlap.toFixed(2)),
            exempted,
          });
          continue;
        }
        if (cur.clip.shotId && prev.clip.shotId && cur.clip.shotId === prev.clip.shotId) {
          findings.push({
            kind: 'same_scene_reuse',
            clipIndex: cur.index,
            conflictsWithIndex: prev.index,
            detail: `Clip #${cur.index + 1} reuses analyzed scene ${cur.clip.shotId} already used at #${prev.index + 1}.`,
            exempted,
          });
          continue;
        }
      }

      // Perceptual frame similarity via 64-bit dHash (catches near-identical frames across ANY clips/videos!)
      const scPrev = prev.clip.shotId ? sceneById.get(prev.clip.shotId) : undefined;
      if (scCur?.dhash && scPrev?.dhash) {
        const dist = computeHammingDistanceHex(scCur.dhash, scPrev.dhash);
        if (dist <= dhashThreshold) {
          findings.push({
            kind: 'near_identical_visual',
            clipIndex: cur.index,
            conflictsWithIndex: prev.index,
            detail: `Clip #${cur.index + 1} visually resembles #${prev.index + 1} (dHash distance=${dist}/64 <= ${dhashThreshold}).`,
            hammingDistance: dist,
            exempted,
          });
        }
      }
    }
  }

  const active = findings.filter((f) => !f.exempted);
  const exemptedCount = findings.length - active.length;
  const uniqueRatio = footage.length > 0 ? Number((uniqueShotIds.size / footage.length).toFixed(3)) : 1;

  return {
    findings,
    activeDuplicateCount: active.length,
    exemptedCount,
    uniqueSceneCount: uniqueShotIds.size,
    footageClipCount: footage.length,
    uniqueRatio,
  };
}

/**
 * Intelligent short-timeline reconstruction (Phase 5).
 * Replaces blind `padGuard` loops that repeat already-used clips from `topPool`.
 * Computes missing duration, searches UNUSED and visually distinct (dHash-filtered)
 * scenes matching the current musical section energy, strictly enforces scene bounds
 * via `validateSourceRange()`, and anchors additions to real beat timestamps.
 */
export function reconstructShortTimeline(opts: {
  clips: ClipItem[];
  scenes: SceneRecord[];
  sceneById: Map<string, SceneRecord>;
  mediaDurations: Map<string, number>;
  music: MusicTimeline;
  plan: CreativeDirectionPlan;
  targetBodyDurationSec: number;
  currentRunningTimeSec: number;
  maxTotalClips?: number;
}): { clips: ClipItem[]; addedCount: number; newRunningTimeSec: number } {
  const maxClips = opts.maxTotalClips ?? 38;
  const clips = opts.clips.map((c) => ({ ...c }));
  let runningTime = opts.currentRunningTimeSec;
  const deficit = opts.targetBodyDurationSec - runningTime;
  if (deficit <= 0.85 || clips.length >= maxClips) {
    return { clips, addedCount: 0, newRunningTimeSec: runningTime };
  }

  const usable = opts.scenes.filter((s) => s.usable);
  const pool = usable.length > 0 ? usable : opts.scenes;
  const usedShotIds = new Set(clips.map((c) => c.shotId).filter((x): x is string => Boolean(x)));
  const usedHashes: string[] = [];
  for (const c of clips) {
    const sc = c.shotId ? opts.sceneById.get(c.shotId) : undefined;
    if (sc?.dhash) usedHashes.push(sc.dhash);
  }

  // Real beat anchors from MusicTimeline (prefer strong beats/downbeats when available)
  const anchors = Array.from(
    new Set([
      ...opts.music.downbeats,
      ...opts.music.strongBeats,
      ...opts.music.drops,
      ...opts.music.beats.map((b) => b.timeSec),
    ])
  ).sort((a, b) => a - b);

  const pickAnchorDur = (cursor: number, remaining: number): number => {
    const ideal = clampNum(
      Math.min(remaining, opts.plan.rules.targetAvgDurSec * 0.95),
      opts.plan.rules.minClipDurSec,
      Math.min(opts.plan.rules.maxClipDurSec, 1.55)
    );
    const minEnd = cursor + Math.max(0.32, opts.plan.rules.minClipDurSec * 0.85);
    const maxEnd = cursor + Math.min(remaining + 0.15, opts.plan.rules.maxClipDurSec);
    let best = cursor + ideal;
    let bestDiff = Infinity;
    for (const a of anchors) {
      if (a >= minEnd && a <= maxEnd) {
        const d = Math.abs(a - (cursor + ideal));
        if (d < bestDiff) {
          bestDiff = d;
          best = a;
        }
      }
    }
    return Number(clampNum(best - cursor, 0.3, Math.max(0.35, remaining)).toFixed(3));
  };

  let addedCount = 0;
  while (runningTime < opts.targetBodyDurationSec - 0.65 && clips.length < maxClips && addedCount < 14) {
    const remaining = opts.targetBodyDurationSec - runningTime;
    const prevClip = clips[clips.length - 1];
    const prevScene = prevClip?.shotId ? opts.sceneById.get(prevClip.shotId) : undefined;
    const targetDur = pickAnchorDur(runningTime, remaining);
    const isClimaxZone = remaining <= 3.0;
    const phase: EditPhase = isClimaxZone ? 'climax' : 'volley';

    // Prefer strictly UNUSED scenes with distinct dHash & sufficient duration inside scene bounds
    const ranked = pool
      .map((s) => {
        let score = s.qualityScore * 2.1 + (s.editingSuitability ?? s.qualityScore) * 0.9;
        if (usedShotIds.has(s.shotId)) score -= 6.5;
        // Also penalize timestamp overlap with any existing clip from same media
        const overlapsExisting = clips.some(
          (c) =>
            !c.blackCard &&
            c.mediaId === s.mediaId &&
            Math.min(c.sourceEnd, s.end) - Math.max(c.sourceStart, s.start) > 0.15
        );
        if (overlapsExisting) score -= 5.5;
        // Visual distinctness via 64-bit dHash
        if (s.dhash && usedHashes.length > 0) {
          const minDist = Math.min(...usedHashes.map((h) => computeHammingDistanceHex(s.dhash, h)));
          if (minDist <= 8) score -= 5.0;
          else if (minDist <= 12) score -= 2.2;
          else score += 0.4;
        }
        // Match intensity to climax vs volley
        const targetInt = isClimaxZone ? 0.85 : 0.6;
        score += (1 - Math.abs(s.actionIntensity - targetInt)) * 1.4;
        // Duration fit strictly inside analyzed scene
        if (s.duration >= targetDur * 0.9) score += 0.8;
        else if (s.duration < targetDur * 0.55) score -= 1.2;
        // Continuity with previous scene
        if (prevScene) {
          if (prevScene.mediaId !== s.mediaId) score += 0.35;
          if (Math.abs(prevScene.brightness - s.brightness) > 75) score -= 0.5;
        }
        return { s, score };
      })
      .sort((a, b) => b.score - a.score);

    const chosen = ranked[0]?.s;
    if (!chosen) break;

    const mediaDur = opts.mediaDurations.get(chosen.mediaId) || chosen.end + 0.1;
    const validated = validateSourceRange({
      requestedTimelineDuration: targetDur,
      requestedSpeed: isClimaxZone ? 0.95 : 1.0,
      scene: chosen,
      mediaDuration: mediaDur,
      minSpeed: 0.62,
      maxSpeed: 1.5,
      centerOnPeak: true,
    });

    if (!validated.valid || validated.timelineDuration < 0.25) {
      usedShotIds.add(chosen.shotId);
      continue;
    }

    const trans: TransitionKind =
      addedCount === 0 && isClimaxZone && opts.plan.rules.allowedTransitions.includes('zoom_punch')
        ? 'zoom_punch'
        : 'cut';

    const idx = clips.length;
    clips.push({
      id: `recon_${idx + 1}_${crypto.randomBytes(2).toString('hex')}`,
      mediaId: chosen.mediaId,
      shotId: chosen.shotId,
      label: isClimaxZone ? 'Climax Build' : `Scene ${chosen.shotType}`,
      phase,
      shotType: chosen.shotType,
      beatTime: Number(runningTime.toFixed(3)),
      sourceStart: validated.sourceStart,
      sourceEnd: validated.sourceEnd,
      speed: validated.speed,
      velocityCurve: isClimaxZone ? 'impact_ramp' : 'flat',
      transitionIn: trans,
      transitionDuration: trans === 'cut' ? 0.08 : 0.22,
      shake: 0,
      cutInZoom: 1,
      cutoutMode: 'none',
      nodes: [],
      brightnessLift: chosen.brightnessLift,
      blackCard: false,
      muted: true,
      volume: 0,
      editingPurpose: `reconstructed missing ${remaining.toFixed(1)}s using unused distinct scene`,
      musicalRef: isClimaxZone ? 'climax:reconstructed' : 'volley:reconstructed',
      boundaryValidated: true,
    });

    usedShotIds.add(chosen.shotId);
    if (chosen.dhash) usedHashes.push(chosen.dhash);
    runningTime += validated.timelineDuration;
    addedCount++;
  }

  return { clips, addedCount, newRunningTimeSec: Number(runningTime.toFixed(3)) };
}
