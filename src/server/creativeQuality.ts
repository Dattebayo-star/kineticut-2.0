import {
  computeTimelineTimings,
  type AdjacentCompatibilityScore,
  type ClipItem,
  type CreativeDirectionPlan,
  type CreativeQualityDimensions,
  type CreativeQualityReport,
  type CreativeQualityWeakSection,
  type MusicTimeline,
  type NarrativeAct,
  type ProjectData,
  type SceneRecord,
  type TextOverlay,
  type TransitionKind,
  type TransitionTier,
} from '../types';
import { computeHammingDistanceHex } from './editingUtils';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function angleDiffDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function rgbDist(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

export const BLUR_TRANSITION_KINDS = new Set<TransitionKind>([
  'whip_left',
  'whip_right',
  'whip_up',
  'whip_down',
  'spin_whip',
  'speed_wipe',
  'zoom_in',
  'smooth_left',
  'smooth_right',
]);

export const FLASH_TRANSITION_KINDS = new Set<TransitionKind>([
  'flash',
  'exposure_flash',
  'invert_hit',
  'strobe_finale',
]);

export const MASK_TRANSITION_KINDS = new Set<TransitionKind>([
  'manga_split',
  'manga_bars',
  'venetian_diag',
  'iris_portal',
  'circle_open',
  'slice_h',
  'slice_v',
  'diag_wipe',
  'paper_tear',
]);

export const DISSOLVE_TRANSITION_KINDS = new Set<TransitionKind>([
  'fade',
  'ghost_dissolve',
  'light_leak',
  'burn_bloom',
]);

export function classifyTransitionTier(kind: TransitionKind, hasMaskAi = false, isMatchCut = false): TransitionTier {
  if (kind === 'cut' || kind === 'slow_pan') return isMatchCut ? 'match_cut' : 'hard_cut';
  if (kind === 'depth_push_3d' || kind === 'zoom_punch') return 'speed_based';
  if (BLUR_TRANSITION_KINDS.has(kind)) return 'directional';
  if (MASK_TRANSITION_KINDS.has(kind) || hasMaskAi) return 'mask';
  if (DISSOLVE_TRANSITION_KINDS.has(kind)) return 'dissolve';
  if (FLASH_TRANSITION_KINDS.has(kind) || kind === 'impact_bw' || kind === 'glitch' || kind === 'pixel_pop' || kind === 'zoom_warp' || kind === 'kaleidoscope_warp' || kind === 'black_dip') {
    return 'stylized';
  }
  return 'hard_cut';
}

/**
 * Evaluates visual continuity strictly between the OUTGOING clip's final/tail frame
 * and the INCOMING clip's opening/head frame (never just scene averages!).
 * Recommends the SIMPLEST effective transition tier following the 7-level hierarchy:
 * 1. hard_cut -> 2. match_cut -> 3. directional -> 4. speed_based -> 5. mask -> 6. dissolve -> 7. stylized
 */
export function computeAdjacentCompatibility(
  outgoing: SceneRecord | undefined,
  incoming: SceneRecord | undefined,
  opts?: {
    isDrop?: boolean;
    isClimaxPeak?: boolean;
    isActShift?: boolean;
    isCalm?: boolean;
    sameMedia?: boolean;
  }
): AdjacentCompatibilityScore {
  if (!outgoing || !incoming) {
    return {
      total: 0.72,
      subjectPosScore: 0.75,
      motionDirScore: 0.7,
      cameraScore: 0.75,
      colorScore: 0.7,
      lightingScore: 0.7,
      compositionScore: 0.75,
      intensityScore: 0.7,
      recommendedTier: 'hard_cut',
      reason: 'clean editorial cut',
    };
  }

  // Use tail frame of outgoing & head frame of incoming whenever available
  const outPos = outgoing.tailSubjectPos || outgoing.subjectPosition;
  const inPos = incoming.headSubjectPos || incoming.subjectPosition;
  const posDist = Math.hypot(outPos.x - inPos.x, outPos.y - inPos.y);
  const subjectPosScore = clamp(1 - posDist / 0.72, 0, 1);

  const dirDiff = angleDiffDeg(outgoing.motionDirectionDeg, incoming.motionDirectionDeg);
  const bothCalm = outgoing.motionEnergy < 0.14 && incoming.motionEnergy < 0.14;
  const motionDirScore = bothCalm ? 0.85 : clamp(1 - dirDiff / 165, 0, 1);

  // Camera compatibility: aligned/complementary camera motion flows smoothly; opposing pans jar
  let cameraScore = 0.72;
  if (outgoing.cameraMotion === incoming.cameraMotion) {
    cameraScore = 0.9;
  } else if (
    (outgoing.cameraMotion === 'zoom_in' && incoming.cameraMotion === 'zoom_out') ||
    (outgoing.cameraMotion === 'pan_left' && incoming.cameraMotion === 'pan_right') ||
    (outgoing.cameraMotion === 'pan_right' && incoming.cameraMotion === 'pan_left')
  ) {
    cameraScore = 0.25;
  } else if (outgoing.cameraMotion === 'static' || incoming.cameraMotion === 'static') {
    cameraScore = 0.78;
  }

  const outRgb = outgoing.tailRgb || outgoing.dominantRgb;
  const inRgb = incoming.headRgb || incoming.dominantRgb;
  const cDist = rgbDist(outRgb, inRgb);
  const colorScore = clamp(1 - cDist / 210, 0, 1);

  const outLuma = outgoing.tailLuma ?? outgoing.brightness;
  const inLuma = incoming.headLuma ?? incoming.brightness;
  const lumaDiff = Math.abs(outLuma - inLuma);
  const lightingScore = clamp(1 - lumaDiff / 115, 0, 1);

  // Framing/composition score rewards intentional shot-size contrast while penalizing nearly identical framing
  const outFrame = outgoing.framingClass || outgoing.shotType;
  const inFrame = incoming.framingClass || incoming.shotType;
  const headTailDist =
    outgoing.tailDhash && incoming.headDhash
      ? computeHammingDistanceHex(outgoing.tailDhash, incoming.headDhash)
      : outgoing.dhash && incoming.dhash
        ? computeHammingDistanceHex(outgoing.dhash, incoming.dhash)
        : 24;

  let compositionScore = 0.82;
  if (headTailDist <= 9 && !opts?.sameMedia) {
    compositionScore = 0.18; // visually near-duplicate cut
  } else if (outFrame === inFrame && posDist < 0.14) {
    compositionScore = 0.34; // nearly identical framing + subject spot back-to-back
  } else if (outFrame !== inFrame) {
    const bigJump =
      ((outFrame === 'wide' || outFrame === 'environmental') && (inFrame === 'closeup' || inFrame === 'extreme_closeup')) ||
      ((outFrame === 'closeup' || outFrame === 'extreme_closeup') && (inFrame === 'wide' || inFrame === 'environmental'));
    compositionScore = bigJump ? 0.96 : 0.88;
  }

  const intDiff = Math.abs(outgoing.actionIntensity - incoming.actionIntensity);
  const intensityScore = clamp(1 - intDiff / 0.85, 0, 1);

  const total = clamp(
    subjectPosScore * 0.16 +
      motionDirScore * 0.18 +
      cameraScore * 0.13 +
      colorScore * 0.14 +
      lightingScore * 0.15 +
      compositionScore * 0.14 +
      intensityScore * 0.1,
    0,
    1
  );

  // 7-Tier Transition Hierarchy — choose the SIMPLEST effective transition!
  let recommendedTier: TransitionTier = 'hard_cut';
  let reason = `clean cut (tail→head compat=${Math.round(total * 100)}%)`;

  if (opts?.isClimaxPeak && opts?.isDrop) {
    recommendedTier = 'stylized';
    reason = 'climax primary drop accent';
  } else if (opts?.isCalm && opts?.isActShift && (colorScore < 0.62 || !opts?.sameMedia)) {
    recommendedTier = 'dissolve';
    reason = 'emotional act transition';
  } else if (subjectPosScore >= 0.78 && colorScore >= 0.68 && compositionScore >= 0.72 && outFrame !== inFrame) {
    recommendedTier = 'match_cut';
    reason = `eye/subject match cut (${outFrame}→${inFrame}, posΔ=${posDist.toFixed(2)})`;
  } else if (
    !opts?.isCalm &&
    outgoing.motionEnergy >= 0.34 &&
    incoming.motionEnergy >= 0.28 &&
    motionDirScore >= 0.72 &&
    dirDiff <= 50 &&
    !opts?.sameMedia
  ) {
    recommendedTier = 'directional';
    reason = `aligned fast motion (${Math.round(dirDiff)}°)`;
  } else if (
    !opts?.isCalm &&
    (outgoing.cameraMotion === 'zoom_in' || incoming.cameraMotion === 'zoom_in') &&
    total >= 0.56
  ) {
    recommendedTier = 'speed_based';
    reason = 'camera push speed-ramp bridge';
  } else if (!opts?.isCalm && opts?.isActShift && incoming.faceVisible && !opts?.sameMedia) {
    recommendedTier = 'mask';
    reason = 'character act reveal';
  } else if (opts?.isDrop && !opts?.isCalm) {
    recommendedTier = 'speed_based';
    reason = 'impact cut-on-action punch';
  } else {
    recommendedTier = 'hard_cut';
    reason =
      total < 0.45
        ? 'hard cut preferred over blur-masking weak continuity'
        : `clean hard cut (${outFrame}→${inFrame}, lumaΔ=${Math.round(lumaDiff)})`;
  }

  return {
    total: Number(total.toFixed(3)),
    subjectPosScore: Number(subjectPosScore.toFixed(3)),
    motionDirScore: Number(motionDirScore.toFixed(3)),
    cameraScore: Number(cameraScore.toFixed(3)),
    colorScore: Number(colorScore.toFixed(3)),
    lightingScore: Number(lightingScore.toFixed(3)),
    compositionScore: Number(compositionScore.toFixed(3)),
    intensityScore: Number(intensityScore.toFixed(3)),
    recommendedTier,
    reason,
  };
}

/** Maps a 7-tier transition decision onto a supported concrete TransitionKind while honoring style blocks & restraint. */
export function pickSafeTransitionForTier(
  tier: TransitionTier,
  outgoing: SceneRecord | undefined,
  allowed: TransitionKind[],
  preferNoBlur = false
): TransitionKind {
  if (tier === 'hard_cut' || tier === 'match_cut') return 'cut';
  if (tier === 'directional' && !preferNoBlur) {
    const dir = outgoing?.motionDirectionDeg ?? 0;
    const cands: TransitionKind[] =
      dir >= 45 && dir < 135
        ? ['whip_down', 'whip_up', 'whip_right']
        : dir >= 135 && dir < 225
          ? ['whip_left', 'whip_right']
          : dir >= 225 && dir < 315
            ? ['whip_up', 'whip_down', 'whip_left']
            : ['whip_right', 'whip_left'];
    return cands.find((c) => allowed.includes(c)) || 'cut';
  }
  if (tier === 'speed_based') {
    if (allowed.includes('zoom_punch')) return 'zoom_punch';
    if (allowed.includes('depth_push_3d')) return 'depth_push_3d';
    return 'cut';
  }
  if (tier === 'mask') {
    const maskCands: TransitionKind[] = ['manga_split', 'iris_portal', 'diag_wipe', 'circle_open'];
    return maskCands.find((c) => allowed.includes(c)) || 'cut';
  }
  if (tier === 'dissolve') {
    const dCands: TransitionKind[] = ['fade', 'ghost_dissolve', 'light_leak', 'burn_bloom'];
    return dCands.find((c) => allowed.includes(c)) || 'cut';
  }
  if (tier === 'stylized') {
    const sCands: TransitionKind[] = ['impact_bw', 'zoom_punch', 'exposure_flash'];
    return sCands.find((c) => allowed.includes(c)) || 'cut';
  }
  return 'cut';
}

export interface RepetitionAuditResult {
  compositionDupIndices: number[];
  actionDupIndices: number[];
  boundaryVisualDupPairs: Array<{ a: number; b: number; dist: number }>;
  framingMonotonyPairs: Array<{ a: number; b: number; framing: string }>;
}

/**
 * Deeper visual & action repetition audit beyond simple timestamps:
 * checks peak/head/tail dHash across the whole timeline, repeated action signatures,
 * and consecutive nearly-identical framing + character positions.
 */
export function detectVisualAndActionRepetition(
  clips: ClipItem[],
  sceneById: Map<string, SceneRecord>
): RepetitionAuditResult {
  const compositionDupIndices = new Set<number>();
  const actionDupIndices = new Set<number>();
  const boundaryVisualDupPairs: Array<{ a: number; b: number; dist: number }> = [];
  const framingMonotonyPairs: Array<{ a: number; b: number; framing: string }> = [];

  const footage = clips
    .map((clip, index) => ({ clip, index, sc: clip.shotId ? sceneById.get(clip.shotId) : undefined }))
    .filter((x) => !x.clip.blackCard && x.clip.phase !== 'outro' && Boolean(x.sc));

  const actionSeen = new Map<string, number[]>();

  for (let i = 0; i < footage.length; i++) {
    const cur = footage[i];
    const sc = cur.sc!;

    // Action signature repetition globally (same framing + camera + energy + direction + subject band)
    if (sc.actionSignature && !cur.clip.intentionalReuse) {
      const prevs = actionSeen.get(sc.actionSignature) || [];
      if (prevs.length >= 2) {
        actionDupIndices.add(cur.index);
      }
      prevs.push(cur.index);
      actionSeen.set(sc.actionSignature, prevs);
    }

    // Consecutive identical framing + close character position
    if (i > 0) {
      const prev = footage[i - 1];
      const pSc = prev.sc!;
      const fA = pSc.framingClass || pSc.shotType;
      const fB = sc.framingClass || sc.shotType;
      const pPos = pSc.tailSubjectPos || pSc.subjectPosition;
      const cPos = sc.headSubjectPos || sc.subjectPosition;
      if (fA === fB && Math.hypot(pPos.x - cPos.x, pPos.y - cPos.y) < 0.14 && !cur.clip.intentionalReuse) {
        framingMonotonyPairs.push({ a: prev.index, b: cur.index, framing: fB });
        compositionDupIndices.add(cur.index);
      }
    }

    // Cross-timeline head/tail/peak perceptual similarity
    for (let j = 0; j < i; j++) {
      const prev = footage[j];
      if (cur.clip.intentionalReuse || prev.clip.intentionalReuse) continue;
      const pSc = prev.sc!;
      const dPeak = sc.dhash && pSc.dhash ? computeHammingDistanceHex(sc.dhash, pSc.dhash) : 64;
      const dHead = sc.headDhash && pSc.headDhash ? computeHammingDistanceHex(sc.headDhash, pSc.headDhash) : 64;
      const dTail = sc.tailDhash && pSc.tailDhash ? computeHammingDistanceHex(sc.tailDhash, pSc.tailDhash) : 64;
      const minD = Math.min(dPeak, dHead, dTail);
      if (minD <= 9) {
        boundaryVisualDupPairs.push({ a: prev.index, b: cur.index, dist: minD });
        compositionDupIndices.add(cur.index);
      }
    }
  }

  return {
    compositionDupIndices: Array.from(compositionDupIndices),
    actionDupIndices: Array.from(actionDupIndices),
    boundaryVisualDupPairs,
    framingMonotonyPairs,
  };
}

/**
 * Places typography into real negative space opposite the scene's detected subject/face centroid
 * so captions complement footage instead of covering eyes or action centers.
 */
export function computeNegativeSpacePosition(
  scene: SceneRecord | undefined,
  role: 'title' | 'character' | 'lyric' | 'climax',
  fallbackIdx = 0
): { x: number; y: number } {
  if (!scene) {
    if (role === 'title') return { x: 0.5, y: 0.78 };
    if (role === 'climax') return { x: 0.5, y: 0.8 };
    return { x: fallbackIdx % 2 === 0 ? 0.28 : 0.72, y: 0.78 };
  }

  const sx = scene.subjectPosition.x;
  const sy = scene.subjectPosition.y;
  const isClose = scene.framingClass === 'extreme_closeup' || scene.framingClass === 'closeup' || scene.faceVisible;

  // Horizontal choice: push away from subject X when subject isn't dead center
  let x = 0.5;
  if (sx < 0.42) x = 0.7;
  else if (sx > 0.58) x = 0.3;
  else if (role === 'character' || role === 'lyric') x = fallbackIdx % 2 === 0 ? 0.28 : 0.72;

  // Vertical choice: keep well off faces/center band!
  let y = 0.79;
  if (sy > 0.62) {
    y = 0.2;
  } else if (isClose) {
    y = role === 'title' ? 0.8 : 0.82;
  } else if (sy < 0.36) {
    y = 0.8;
  } else {
    y = role === 'lyric' && fallbackIdx % 2 === 1 ? 0.22 : 0.8;
  }

  return { x: Number(clamp(x, 0.22, 0.78).toFixed(2)), y: Number(clamp(y, 0.18, 0.84).toFixed(2)) };
}

function textOverlapsSubject(ov: TextOverlay, scene: SceneRecord | undefined): boolean {
  if (!scene || ov.style === 'outro_card') return false;
  const tx = ov.positionX ?? 0.5;
  const ty = ov.positionY ?? 0.5;
  const dist = Math.hypot(tx - scene.subjectPosition.x, ty - scene.subjectPosition.y);
  const tightFace = scene.faceVisible || scene.framingClass === 'extreme_closeup' || scene.framingClass === 'closeup';
  return tightFace ? dist < 0.2 : dist < 0.14;
}

/**
 * Computes the objective, measurable 10-dimension Creative Quality Score +
 * timestamped weak-section diagnostics for targeted refinement.
 */
export function computeCreativeQualityScore(
  project: ProjectData,
  sceneById: Map<string, SceneRecord>,
  music?: MusicTimeline
): CreativeQualityReport {
  const fps = 30;
  const clips = project.clips || [];
  const { items: timings, totalDuration } = computeTimelineTimings(clips, fps);
  const footageTimings = timings.filter((t) => !t.clip.blackCard && t.clip.phase !== 'outro');
  const footageClips = footageTimings.map((t) => t.clip);
  const weakSections: CreativeQualityWeakSection[] = [];

  // 1) Scene Diversity & Repetition
  const rep = detectVisualAndActionRepetition(clips, sceneById);
  const uniqueShots = new Set(footageClips.map((c) => c.shotId || `${c.mediaId}:${c.sourceStart.toFixed(1)}`));
  const uniqueSceneRatio = footageClips.length > 0 ? uniqueShots.size / footageClips.length : 1;
  const sceneDiversity = Math.round(
    clamp(
      uniqueSceneRatio * 100 -
        rep.boundaryVisualDupPairs.length * 9 -
        rep.framingMonotonyPairs.length * 4 -
        rep.actionDupIndices.length * 5,
      15,
      100
    )
  );
  for (const p of rep.framingMonotonyPairs.slice(0, 4)) {
    const t = timings[p.b];
    if (t) {
      weakSections.push({
        startSec: Number(t.start.toFixed(2)),
        endSec: Number(t.end.toFixed(2)),
        clipIndex: p.b,
        dimension: 'sceneDiversity',
        severity: 'warning',
        explanation: `Back-to-back ${p.framing} framing with nearly identical subject placement.`,
        suggestedFix: 'Swap clip with contrasting framingClass (e.g. wide/medium vs closeup).',
      });
    }
  }
  for (const d of rep.boundaryVisualDupPairs.slice(0, 4)) {
    const t = timings[d.b];
    if (t) {
      weakSections.push({
        startSec: Number(t.start.toFixed(2)),
        endSec: Number(t.end.toFixed(2)),
        clipIndex: d.b,
        dimension: 'sceneDiversity',
        severity: 'error',
        explanation: `Near-duplicate visual frame with clip #${d.a + 1} (dHash=${d.dist}/64).`,
        suggestedFix: 'Replace with an unused scene having dHash distance > 12.',
      });
    }
  }

  // 2) Visual Continuity (measured tail -> head compatibility)
  let compatSum = 0;
  let compatN = 0;
  for (let i = 1; i < footageTimings.length; i++) {
    const prevT = footageTimings[i - 1];
    const curT = footageTimings[i];
    const sa = prevT.clip.shotId ? sceneById.get(prevT.clip.shotId) : undefined;
    const sb = curT.clip.shotId ? sceneById.get(curT.clip.shotId) : undefined;
    const compat = computeAdjacentCompatibility(sa, sb, { sameMedia: prevT.clip.mediaId === curT.clip.mediaId });
    compatSum += compat.total;
    compatN++;
    if (compat.total < 0.42 && curT.clip.transitionIn === 'cut') {
      weakSections.push({
        startSec: Number(curT.start.toFixed(2)),
        endSec: Number(curT.end.toFixed(2)),
        clipIndex: curT.index,
        dimension: 'visualContinuity',
        severity: 'warning',
        explanation: `Low tail→head continuity (${Math.round(compat.total * 100)}%, lighting=${Math.round(compat.lightingScore * 100)}%).`,
        suggestedFix: 'Swap incoming shot for better luma/color/motion match rather than blur.',
      });
    }
  }
  const avgBoundaryCompatibility = compatN > 0 ? compatSum / compatN : 0.72;
  const visualContinuity = Math.round(clamp(avgBoundaryCompatibility * 112, 20, 100));

  // 3) Pacing Variation (Coefficient of Variation of footage clip durations!)
  const durs = footageTimings.map((t) => t.duration);
  const meanDur = durs.reduce((a, b) => a + b, 0) / Math.max(1, durs.length);
  const variance = durs.reduce((a, d) => a + (d - meanDur) ** 2, 0) / Math.max(1, durs.length);
  const durationCV = meanDur > 0 ? Math.sqrt(variance) / meanDur : 0;
  // Professional AMVs typically have duration CV between ~0.28 and ~0.68
  const pacingVariation = Math.round(
    clamp(durationCV < 0.14 ? 42 : durationCV < 0.24 ? 66 + (durationCV - 0.14) * 140 : durationCV <= 0.75 ? 84 + Math.min(16, (durationCV - 0.24) * 35) : 78, 25, 100)
  );
  if (durationCV < 0.18 && durs.length >= 6) {
    weakSections.push({
      startSec: 0,
      endSec: Number(totalDuration.toFixed(2)),
      dimension: 'pacingVariation',
      severity: 'warning',
      explanation: `Mechanical pacing detected (duration CV=${durationCV.toFixed(2)}; clips feel uniform).`,
      suggestedFix: 'Contrast longer holds on calm/emotional beats with tighter impact cuts.',
    });
  }

  // 4) Narrative Progression & 6-Act Climax Quality
  const actsPresent = new Set<NarrativeAct>(footageClips.map((c) => c.narrativeAct).filter((a): a is NarrativeAct => Boolean(a)));
  const intensities = footageClips.map((c) => (c.shotId ? sceneById.get(c.shotId)?.actionIntensity ?? 0.5 : 0.5));
  const third = Math.max(1, Math.floor(intensities.length / 3));
  const earlyInt = intensities.slice(0, third).reduce((a, b) => a + b, 0) / third;
  const climaxClips = footageClips.filter((c) => c.phase === 'climax' || c.narrativeAct === 'CLIMAX');
  const climaxInt =
    climaxClips.length > 0
      ? climaxClips.reduce((a, c) => a + (c.shotId ? sceneById.get(c.shotId)?.actionIntensity ?? 0.5 : 0.5), 0) / climaxClips.length
      : intensities.slice(-third).reduce((a, b) => a + b, 0) / third;
  const maxAvailableInt = Math.max(...intensities, 0.5);
  const climaxIntensityRank = clamp(climaxInt / maxAvailableInt, 0, 1);
  const buildsTowardClimax = climaxInt > earlyInt + 0.04;
  const narrativeProgression = Math.round(
    clamp(56 + actsPresent.size * 6.5 + (buildsTowardClimax ? 12 : -10), 25, 100)
  );
  const climaxQuality = Math.round(clamp(climaxIntensityRank * 92 + (climaxClips.length >= 2 ? 8 : -8), 25, 100));
  if (!buildsTowardClimax && footageClips.length >= 6) {
    weakSections.push({
      startSec: Number((totalDuration * 0.65).toFixed(2)),
      endSec: Number(totalDuration.toFixed(2)),
      dimension: 'climaxQuality',
      severity: 'warning',
      explanation: `Climax intensity (${climaxInt.toFixed(2)}) does not clearly surpass opening (${earlyInt.toFixed(2)}).`,
      suggestedFix: 'Reserve highest-intensity hero shots for CLIMAX instead of spending them early.',
    });
  }

  // 5) Musical Synchronization
  const beats = music?.beats || project.musicTimeline?.beats || [];
  let driftSum = 0;
  let driftN = 0;
  for (let i = 1; i < footageTimings.length; i++) {
    if (beats.length === 0) break;
    let minD = Infinity;
    for (const b of beats) minD = Math.min(minD, Math.abs(footageTimings[i].start - b.timeSec));
    if (minD < 1.5) {
      driftSum += minD;
      driftN++;
    }
  }
  const avgBeatDriftMs = driftN > 0 ? Math.round((driftSum / driftN) * 1000) : 0;
  const musicalSync =
    beats.length === 0 ? 70 : Math.round(clamp(100 - Math.max(0, avgBeatDriftMs - 55) * 0.34, 25, 100));

  // 6) Transition Appropriateness (penalize blur/flash spam!)
  const hardCount = footageClips.filter((c, i) => i === 0 || c.transitionIn === 'cut' || c.transitionIn === 'slow_pan').length;
  const hardCutRatio = footageClips.length > 0 ? hardCount / footageClips.length : 1;
  const blurTransitionCount = footageClips.filter((c) => BLUR_TRANSITION_KINDS.has(c.transitionIn)).length;
  const flashTransitionCount = footageClips.filter((c) => FLASH_TRANSITION_KINDS.has(c.transitionIn)).length;
  const blurLimit = Math.max(2, Math.floor(footageClips.length * 0.14));
  const flashLimit = Math.max(1, Math.floor(footageClips.length * 0.09));
  let trScore = 94;
  if (blurTransitionCount > blurLimit) {
    trScore -= (blurTransitionCount - blurLimit) * 10;
    weakSections.push({
      startSec: 0,
      endSec: Number(totalDuration.toFixed(2)),
      dimension: 'transitionAppropriateness',
      severity: 'warning',
      explanation: `Excessive blur transitions (${blurTransitionCount} used, recommended <= ${blurLimit}).`,
      suggestedFix: 'Downgrade low-value whip/blur transitions to hard cuts or match cuts.',
    });
  }
  if (flashTransitionCount > flashLimit) {
    trScore -= (flashTransitionCount - flashLimit) * 12;
    weakSections.push({
      startSec: 0,
      endSec: Number(totalDuration.toFixed(2)),
      dimension: 'transitionAppropriateness',
      severity: 'warning',
      explanation: `Excessive flash/invert transitions (${flashTransitionCount} used, recommended <= ${flashLimit}).`,
      suggestedFix: 'Reserve flashes strictly for primary drop or climax peak.',
    });
  }
  if (hardCutRatio < 0.58) trScore -= Math.round((0.58 - hardCutRatio) * 80);
  const transitionAppropriateness = Math.round(clamp(trScore, 20, 100));

  // 7) Effect Restraint
  const totalFx = footageClips.reduce((a, c) => a + (c.nodes || []).filter((n) => n.enabled).length, 0);
  const avgEffectsPerClip = footageClips.length > 0 ? totalFx / footageClips.length : 0;
  let fxScore = 96;
  if (avgEffectsPerClip > 1.75) fxScore -= (avgEffectsPerClip - 1.75) * 28;
  const overloaded = footageTimings.filter((t) => (t.clip.nodes || []).filter((n) => n.enabled).length >= 4);
  fxScore -= overloaded.length * 8;
  for (const ov of overloaded.slice(0, 3)) {
    weakSections.push({
      startSec: Number(ov.start.toFixed(2)),
      endSec: Number(ov.end.toFixed(2)),
      clipIndex: ov.index,
      dimension: 'effectRestraint',
      severity: 'warning',
      explanation: `Clip #${ov.index + 1} stacks ${(ov.clip.nodes || []).filter((n) => n.enabled).length} effects, risking visual clutter.`,
      suggestedFix: 'Trim to max 2-3 context-justified effects keeping subject clear.',
    });
  }
  const effectRestraint = Math.round(clamp(fxScore, 20, 100));

  // 8) Typography (non-overlap with subject/face + restrained density)
  // Word-by-word `echo_serif` lyrics are intentionally centered on vocals, so exclude them from corner-push scoring.
  const nonOutroTexts = (project.texts || []).filter((t) => t.style !== 'outro_card' && t.style !== 'echo_serif');
  let textFaceOverlapCount = 0;
  for (const ov of nonOutroTexts) {
    const owner = timings[clamp(ov.clipIndex, 0, Math.max(0, timings.length - 1))];
    const sc = owner?.clip.shotId ? sceneById.get(owner.clip.shotId) : undefined;
    if (textOverlapsSubject(ov, sc)) {
      textFaceOverlapCount++;
      weakSections.push({
        startSec: Number((owner?.start ?? 0).toFixed(2)),
        endSec: Number((owner?.end ?? 0).toFixed(2)),
        clipIndex: owner?.index,
        dimension: 'typography',
        severity: 'warning',
        explanation: `Overlay "${ov.text.slice(0, 20)}" overlaps subject/face area.`,
        suggestedFix: 'Move text into opposite negative space (lower third / side band).',
      });
    }
  }
  const maxComfortTexts = Math.max(4, Math.round(totalDuration / 4.2));
  const textPenalty = textFaceOverlapCount * 14 + Math.max(0, nonOutroTexts.length - maxComfortTexts) * 7;
  const typography = Math.round(clamp(96 - textPenalty, 25, 100));

  // 9) Ending / Integrated Outro Quality
  const lastClip = clips[clips.length - 1];
  const lastFoot = footageTimings[footageTimings.length - 1]?.clip;
  const hasOutro = Boolean(lastClip && (lastClip.phase === 'outro' || lastClip.blackCard));
  const outroIntegrated = Boolean(
    hasOutro &&
      lastClip.transitionIn === 'fade' &&
      lastClip.transitionDuration >= 0.45 &&
      (lastClip.outroAccentHex || lastClip.outroRevealMode || lastFoot?.velocityCurve === 'ramp_down')
  );
  const endingQuality = outroIntegrated ? 94 : hasOutro ? 68 : 48;
  if (!outroIntegrated) {
    weakSections.push({
      startSec: Number(Math.max(0, totalDuration - 2.6).toFixed(2)),
      endSec: Number(totalDuration.toFixed(2)),
      clipIndex: clips.length - 1,
      dimension: 'endingQuality',
      severity: 'warning',
      explanation: 'Outro feels abrupt rather than bridging the final shot palette & slow-down.',
      suggestedFix: 'Apply ramp_down on final footage shot, palette-matched accent, and >=0.55s fade resolve.',
    });
  }

  const dimensions: CreativeQualityDimensions = {
    sceneDiversity,
    visualContinuity,
    narrativeProgression,
    musicalSync,
    transitionAppropriateness,
    effectRestraint,
    pacingVariation,
    climaxQuality,
    typography,
    endingQuality,
  };

  const overallScore = Math.round(
    sceneDiversity * 0.14 +
      visualContinuity * 0.12 +
      narrativeProgression * 0.1 +
      musicalSync * 0.1 +
      transitionAppropriateness * 0.12 +
      effectRestraint * 0.1 +
      pacingVariation * 0.08 +
      climaxQuality * 0.09 +
      typography * 0.07 +
      endingQuality * 0.08
  );

  return {
    overallScore,
    dimensions,
    measurableMetrics: {
      uniqueSceneRatio: Number(uniqueSceneRatio.toFixed(3)),
      compositionDupCount: rep.compositionDupIndices.length,
      actionDupCount: rep.actionDupIndices.length,
      durationCV: Number(durationCV.toFixed(3)),
      hardCutRatio: Number(hardCutRatio.toFixed(3)),
      blurTransitionCount,
      flashTransitionCount,
      avgEffectsPerClip: Number(avgEffectsPerClip.toFixed(2)),
      avgBeatDriftMs,
      avgBoundaryCompatibility: Number(avgBoundaryCompatibility.toFixed(3)),
      textFaceOverlapCount,
      climaxIntensityRank: Number(climaxIntensityRank.toFixed(3)),
      outroIntegrated,
    },
    weakSections,
    evaluatedAt: new Date().toISOString(),
  };
}

/**
 * Surgical, targeted post-score refinement pass:
 * patches ONLY offending clips/transitions/effects/text/outro flagged in `weakSections`
 * instead of regenerating the entire edit!
 */
export function applyTargetedCreativeRefinements(opts: {
  clips: ClipItem[];
  texts: TextOverlay[];
  sceneById: Map<string, SceneRecord>;
  scenePool: SceneRecord[];
  plan: CreativeDirectionPlan;
  accentHex: string;
}): { clips: ClipItem[]; texts: TextOverlay[]; refinementsApplied: number } {
  const clips = opts.clips.map((c) => ({
    ...c,
    nodes: c.nodes ? c.nodes.map((n) => ({ ...n })) : undefined,
    aiTransition: c.aiTransition ? { ...c.aiTransition } : undefined,
  }));
  const texts = opts.texts.map((t) => ({ ...t }));
  let refinementsApplied = 0;

  const footageIndices = clips
    .map((c, idx) => ({ c, idx }))
    .filter((x) => !x.c.blackCard && x.c.phase !== 'outro');

  // 1) Enforce strict blur & flash restraint budgets (keep ONLY the highest-impact ones!)
  const blurLimit = Math.max(2, Math.floor(footageIndices.length * 0.14));
  const blurCandidates = footageIndices
    .filter((x) => BLUR_TRANSITION_KINDS.has(x.c.transitionIn))
    .map((x) => {
      const sc = x.c.shotId ? opts.sceneById.get(x.c.shotId) : undefined;
      const keepScore =
        (x.c.phase === 'climax' ? 4 : x.c.phase === 'drop' ? 3 : 0) + (sc?.motionEnergy ?? 0) * 2;
      return { ...x, keepScore };
    })
    .sort((a, b) => b.keepScore - a.keepScore);
  for (const dropBlur of blurCandidates.slice(blurLimit)) {
    dropBlur.c.transitionIn = 'cut';
    dropBlur.c.transitionDuration = 0.08;
    dropBlur.c.transitionTier = 'hard_cut';
    dropBlur.c.transitionReason = 'refined: removed excess blur transition';
    if (dropBlur.c.nodes) {
      dropBlur.c.nodes = dropBlur.c.nodes.filter((n) => n.kind !== 'directional_blur');
    }
    refinementsApplied++;
  }

  const flashLimit = Math.max(1, Math.floor(footageIndices.length * 0.09));
  const flashCandidates = footageIndices
    .filter((x) => FLASH_TRANSITION_KINDS.has(x.c.transitionIn))
    .map((x) => ({
      ...x,
      keepScore: x.c.phase === 'drop' ? 4 : x.c.phase === 'climax' ? 3 : 0,
    }))
    .sort((a, b) => b.keepScore - a.keepScore);
  for (const dropFlash of flashCandidates.slice(flashLimit)) {
    dropFlash.c.transitionIn = 'cut';
    dropFlash.c.transitionDuration = 0.08;
    dropFlash.c.transitionTier = 'hard_cut';
    dropFlash.c.transitionReason = 'refined: removed unnecessary beat flash';
    if (dropFlash.c.nodes) {
      dropFlash.c.nodes = dropFlash.c.nodes.filter((n) => n.kind !== 'exposure_bloom' && n.kind !== 'invert_flash');
    }
    refinementsApplied++;
  }

  // 2) Trim effect stacking > maxEffectsPerClip or excess non-climax chromatic aberration / shake
  for (const { c } of footageIndices) {
    if (!c.nodes) continue;
    const isPeak = c.phase === 'climax' || c.phase === 'drop';
    const sc = c.shotId ? opts.sceneById.get(c.shotId) : undefined;
    const beforeLen = c.nodes.length;

    c.nodes = c.nodes.filter((n) => {
      if (n.kind === 'directional_blur' && (sc?.motionEnergy ?? 0) < 0.34) return false;
      if (n.kind === 'rgb_split' && !isPeak) return false;
      if (n.kind === 'shake_rot' && !isPeak && c.transitionIn === 'cut') return false;
      return n.enabled;
    });

    const maxAllowed = isPeak ? Math.min(3, Math.max(2, opts.plan.rules.maxEffectsPerClip)) : Math.min(2, opts.plan.rules.maxEffectsPerClip);
    if (c.nodes.length > maxAllowed) {
      c.nodes = c.nodes.sort((a, b) => b.strength - a.strength).slice(0, maxAllowed);
    }
    if (c.nodes.length !== beforeLen) refinementsApplied++;
  }

  // 3) Fix framing monotony pairs by swapping ONLY the 2nd clip with an unused contrasting framing shot
  const rep = detectVisualAndActionRepetition(clips, opts.sceneById);
  const usedIds = new Set(clips.map((c) => c.shotId).filter((x): x is string => Boolean(x)));
  const usedScenes: SceneRecord[] = clips
    .map((c) => (c.shotId ? opts.sceneById.get(c.shotId) : undefined))
    .filter((s): s is SceneRecord => Boolean(s));
  const unused = opts.scenePool.filter((s) => s.usable && !usedIds.has(s.shotId));

  for (const pair of rep.framingMonotonyPairs.slice(0, 8)) {
    const target = clips[pair.b];
    if (!target || target.blackCard || target.phase === 'climax' || target.phase === 'drop') continue;
    const prevSc = clips[pair.a]?.shotId ? opts.sceneById.get(clips[pair.a].shotId!) : undefined;
    const nextClip = clips[pair.b + 1];
    const nextSc = nextClip && !nextClip.blackCard && nextClip.shotId ? opts.sceneById.get(nextClip.shotId) : undefined;
    const alt = unused.find((cand) => {
      if (usedIds.has(cand.shotId)) return false;
      const candFraming = cand.framingClass || cand.shotType;
      if (candFraming === pair.framing) return false;
      if (nextSc && (nextSc.framingClass || nextSc.shotType) === candFraming) return false;
      if (cand.duration < Math.max(0.45, (target.sourceEnd - target.sourceStart) * 0.65)) return false;
      if (prevSc?.dhash && cand.dhash && computeHammingDistanceHex(prevSc.dhash, cand.dhash) <= 12) return false;
      // Reject candidates visually similar to ANY already-used clip in the timeline
      for (const us of usedScenes) {
        if (cand.dhash && us.dhash && computeHammingDistanceHex(us.dhash, cand.dhash) <= 11) return false;
        if (cand.headDhash && us.headDhash && computeHammingDistanceHex(us.headDhash, cand.headDhash) <= 10) return false;
        if (cand.tailDhash && us.tailDhash && computeHammingDistanceHex(us.tailDhash, cand.tailDhash) <= 10) return false;
      }
      return true;
    });
    if (alt) {
      const span = Math.min(alt.duration, Math.max(0.35, target.sourceEnd - target.sourceStart));
      target.mediaId = alt.mediaId;
      target.shotId = alt.shotId;
      target.shotType = alt.shotType;
      target.sourceStart = Number(Math.max(alt.start, alt.start + (alt.duration - span) * 0.45).toFixed(3));
      target.sourceEnd = Number(Math.min(alt.end, target.sourceStart + span).toFixed(3));
      target.brightnessLift = alt.brightnessLift;
      target.boundaryValidated = true;
      usedIds.add(alt.shotId);
      usedScenes.push(alt);
      refinementsApplied++;
    }
  }

  // 4) Move any text overlay overlapping subject/face into negative space (preserve intentionally centered echo_serif lyrics)
  for (let i = 0; i < texts.length; i++) {
    const ov = texts[i];
    if (ov.style === 'outro_card' || ov.style === 'echo_serif') continue;
    const owner = clips[clamp(ov.clipIndex, 0, Math.max(0, clips.length - 1))];
    const sc = owner?.shotId ? opts.sceneById.get(owner.shotId) : undefined;
    if (textOverlapsSubject(ov, sc)) {
      const role =
        ov.style === 'character_title' || ov.style === 'hero_title'
          ? 'title'
          : ov.style === 'chrome_impact' || ov.style === 'impact'
            ? 'climax'
            : ov.style === 'bg_giant_name'
              ? 'character'
              : 'lyric';
      const pos = computeNegativeSpacePosition(sc, role, i);
      ov.positionX = pos.x;
      ov.positionY = pos.y;
      refinementsApplied++;
    }
  }

  // 5) Ensure integrated outro (final clip ramp_down + palette-matched fade resolve)
  const lastClip = clips[clips.length - 1];
  const lastFoot = footageIndices[footageIndices.length - 1]?.c;
  if (lastClip && (lastClip.phase === 'outro' || lastClip.blackCard)) {
    const lastSc = lastFoot?.shotId ? opts.sceneById.get(lastFoot.shotId) : undefined;
    if (lastFoot && lastFoot.velocityCurve !== 'ramp_down') {
      lastFoot.velocityCurve = 'ramp_down';
      refinementsApplied++;
    }
    if (lastClip.transitionIn !== 'fade' || lastClip.transitionDuration < 0.55 || !lastClip.outroRevealMode) {
      lastClip.transitionIn = 'fade';
      lastClip.transitionDuration = 0.62;
      lastClip.outroAccentHex = lastSc?.dominantColorHex || opts.accentHex;
      lastClip.outroRevealMode = 'fade_resolve';
      lastClip.transitionTier = 'dissolve';
      lastClip.transitionReason = 'integrated musical-phrase fade resolve';
      refinementsApplied++;
    }
  }

  return { clips, texts, refinementsApplied };
}
