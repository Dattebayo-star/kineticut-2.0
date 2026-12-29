import crypto from 'crypto';
import {
  computeTimelineTimings,
  type AITransitionSpec,
  type ClipItem,
  type ClipTiming,
  type EffectNode,
  type SceneRecord,
  type TextOverlay,
  type TextTone,
  type TransitionBlueprintId,
  type TransitionSfxKind,
  type VelocityCurve,
  type WordTimestamp,
} from '../types';
import {
  buildBlueprintTransition,
  runTransitionQualityControl,
} from '../utils/transitionKeyframes';
import { specToStructuredBlueprint } from '../utils/transitionBlueprint';
import { buildEchoSerifKeyframes, buildKeyframesForStyle, mapToCanonicalStyle } from './captionEngine';
import { computeNegativeSpacePosition } from './creativeQuality';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'your', 'edit', 'edits',
  'clip', 'clips', 'video', 'videos', 'raw', 'footage', 'amv', 'mp4', 'mov', 'mkv', 'webm',
  '1080p', '720p', '4k', 'hd', 'fps', 'screen', 'recording', 'naruto', 'shippuden', 'anime',
  'full', 'hd', 'official', 'twixtor', 'scene', 'scenes', 'pack', 'best', 'moments', 'part',
  'ep', 'episode', 'season', 'new', 'cut', 'final', 'v1', 'v2', 'v3', 'feat', 'ft',
  'make', 'create', 'style', 'high', 'energy', 'fast', 'paced', 'cinematic', 'sick', 'cool',
  'like', 'with', 'about', 'using', 'based', 'over', 'audio', 'song', 'track', 'music',
]);

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface MediaNameRef {
  id: string;
  name: string;
  displayName?: string;
}

/**
 * Extracts crisp, human-meaningful subject/character names from footage filenames
 * and the creative brief (e.g. "Itachi Uchiha Naruto Shippuden" -> "ITACHI").
 */
export function extractSubjectNamesFromMedia(
  videos: MediaNameRef[],
  brief = ''
): { heroWord: string; subjects: string[]; subjectByMediaId: Map<string, string> } {
  const subjectByMediaId = new Map<string, string>();
  const seen = new Set<string>();
  const subjects: string[] = [];

  for (const v of videos) {
    const raw = (v.displayName || v.name || '').replace(/\.[^.]+$/, '');
    const tokens = raw
      .replace(/[_-]+/g, ' ')
      .split(/\s+/)
      .map((t) => t.replace(/[^a-zA-Z0-9]/g, '').trim())
      .filter((t) => t.length >= 3 && !/^\d+$/.test(t) && !STOP_WORDS.has(t.toLowerCase()));

    const primary = tokens[0]?.toUpperCase();
    if (primary) {
      subjectByMediaId.set(v.id, primary);
      if (!seen.has(primary)) {
        seen.add(primary);
        subjects.push(primary);
      }
    }
  }

  const briefWords = brief
    .replace(/[_-]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/[^a-zA-Z0-9]/g, '').trim())
    .filter((t) => t.length >= 3 && !/^\d+$/.test(t) && !STOP_WORDS.has(t.toLowerCase()));

  const heroWord =
    briefWords.length > 0
      ? briefWords.slice(0, 2).join(' ').toUpperCase()
      : subjects[0] || 'LIMITLESS';

  return { heroWord, subjects, subjectByMediaId };
}

/** Picks an accent color hex & text tone tailored to the edit theme/subjects. */
export function pickThemeAccent(
  brief: string,
  subjects: string[] = []
): { hex: string; tone: TextTone } {
  const corpus = `${brief} ${subjects.join(' ')}`.toLowerCase();
  if (/uchiha|itachi|sasuke|sharingan|akatsuki|crimson|blood|fire|rage|demon|sukuna|red|dark/.test(corpus)) {
    return { hex: '#EF4444', tone: 'crimson' };
  }
  if (/cyber|edgerunner|neon|gojo|blue|ice|lightning|electric|thunder|cyan|water|storm/.test(corpus)) {
    return { hex: '#22D3EE', tone: 'cyan' };
  }
  if (/gold|sun|light|yellow|king|crown|super|naruto|amber|god|divine|legend/.test(corpus)) {
    return { hex: '#F59E0B', tone: 'gold' };
  }
  return { hex: '#EF4444', tone: 'crimson' };
}

function buildEnhancedNodesForClip(
  clip: ClipItem,
  idx: number,
  isDropOrPeak: boolean
): EffectNode[] {
  const existingByKind = new Map<EffectNode['kind'], EffectNode>();
  for (const n of clip.nodes || []) {
    existingByKind.set(n.kind, { ...n });
  }
  const ensure = (kind: EffectNode['kind'], strength: number) => {
    const prev = existingByKind.get(kind);
    if (prev) {
      prev.enabled = true;
      prev.strength = Number(Math.max(prev.strength, strength).toFixed(2));
      return;
    }
    existingByKind.set(kind, {
      id: `ai_n_${idx}_${kind}`,
      kind,
      enabled: true,
      strength: Number(clamp(strength, 0.25, 1.3).toFixed(2)),
    });
  };

  if (clip.blackCard || clip.phase === 'outro' || clip.phase === 'breather') {
    return [];
  }

  const tr = clip.transitionIn;
  const isClimax = clip.phase === 'climax';
  const isDrop = clip.phase === 'drop';
  if (tr === 'impact_bw') {
    ensure('bw_impact', 0.85);
  } else if ((tr === 'exposure_flash' || tr === 'flash') && (isDrop || isClimax)) {
    ensure('exposure_bloom', 0.48);
  } else if (
    (tr === 'whip_left' || tr === 'whip_right' || tr === 'whip_up' || tr === 'whip_down' || tr === 'spin_whip' || tr === 'speed_wipe') &&
    isDropOrPeak
  ) {
    ensure('directional_blur', 0.48);
  }
  if ((tr === 'zoom_punch' || tr === 'depth_push_3d') && (isDrop || isClimax)) {
    ensure('zoom_kick', 0.48);
  }
  if (isClimax && (tr === 'glitch' || clip.shake >= 0.45)) {
    ensure('rgb_split', 0.44);
  }
  if ((isClimax || clip.phase === 'hero') && existingByKind.size < 2) {
    ensure('glow_bloom', 0.34);
  }
  if (clip.shake >= 0.38 && (isDrop || isClimax)) {
    ensure('shake_rot', Math.min(0.68, clip.shake));
  }

  return Array.from(existingByKind.values()).slice(0, isClimax ? 3 : 2);
}

/**
 * Ensures AI-generated edits actually use dynamic velocity curves, shake, zoom punch,
 * and rich per-clip effect stacks instead of leaving clips flat with empty nodes.
 */
export function enhanceClipEffectsAndVelocity(
  clips: ClipItem[],
  opts?: { brief?: string }
): ClipItem[] {
  const highEnergy = !opts?.brief || !/calm|sad|slow|ambient|soft|chill|nostalgic/i.test(opts.brief);
  const velCycle: VelocityCurve[] = ['impact_ramp', 'ramp_up', 'ramp_down', 'impact_ramp'];

  return clips.map((clip, idx) => {
    if (clip.blackCard || clip.phase === 'outro' || clip.phase === 'breather') {
      return clip;
    }

    const isAction = clip.phase === 'drop' || clip.phase === 'volley' || clip.phase === 'climax' || clip.phase === 'hero';
    const isDropOrPeak =
      clip.phase === 'drop' ||
      clip.phase === 'climax' ||
      clip.transitionIn === 'flash' ||
      clip.transitionIn === 'strobe_finale' ||
      clip.transitionIn === 'impact_bw';

    let velocityCurve = clip.velocityCurve || 'flat';
    if (highEnergy && velocityCurve === 'flat') {
      if (clip.phase === 'drop' || clip.phase === 'climax') {
        velocityCurve = 'impact_ramp';
      } else if (clip.phase === 'volley' && idx % 2 === 0) {
        velocityCurve = velCycle[idx % velCycle.length];
      } else if (clip.phase === 'hero') {
        velocityCurve = 'ramp_down';
      } else if (clip.phase === 'opening' && idx > 0) {
        velocityCurve = 'ramp_up';
      }
    }

    let shake = clip.shake || 0;
    if (highEnergy && isAction && shake < 0.28) {
      if (clip.phase === 'drop' || clip.phase === 'climax') shake = 0.62;
      else if (isDropOrPeak) shake = 0.52;
      else if (clip.phase === 'volley' && clip.transitionIn !== 'cut') shake = 0.36;
      else if (clip.phase === 'hero') shake = 0.28;
    }

    let cutInZoom = clip.cutInZoom || 1;
    if (highEnergy && isAction && cutInZoom < 1.08 && clip.phase !== 'opening') {
      if (clip.phase === 'drop') cutInZoom = 1.24;
      else if (clip.phase === 'climax') cutInZoom = 1.22;
      else if (clip.phase === 'volley' && idx % 3 === 1) cutInZoom = 1.18;
    }

    const updated: ClipItem = {
      ...clip,
      velocityCurve,
      shake: Number(clamp(shake, 0, 1.15).toFixed(2)),
      cutInZoom: Number(clamp(cutInZoom, 1, 1.38).toFixed(2)),
      keyframes:
        clip.keyframes ||
        (cutInZoom >= 1.14
          ? { scaleStart: Math.max(1.14, cutInZoom), scaleEnd: 1.0, curve: 'ease_out_exp' }
          : undefined),
    };
    updated.nodes = buildEnhancedNodesForClip(updated, idx, isDropOrPeak);
    return updated;
  });
}

function nearestBeat(timeSec: number, beatsRel: number[]): number | undefined {
  if (!beatsRel || beatsRel.length === 0) return undefined;
  let best = beatsRel[0];
  let bestDiff = Math.abs(timeSec - best);
  for (let i = 1; i < beatsRel.length; i++) {
    const d = Math.abs(timeSec - beatsRel[i]);
    if (d < bestDiff) {
      best = beatsRel[i];
      bestDiff = d;
    }
  }
  return Number(best.toFixed(3));
}

/**
 * Connects AI Generate & Auto-Edit directly to the real AI Transition Engine:
 * attaches verified, beat-synced AITransitionSpec + v2 StructuredTransitionBlueprint
 * + procedural A3 SFX onto the edit's key emotional junctions in <5ms.
 */
export function attachAITransitionEngineToClips(
  clips: ClipItem[],
  opts: {
    fps?: number;
    brief?: string;
    subjects?: string[];
    beatsRel?: number[];
    maxTransitions?: number;
  }
): { clips: ClipItem[]; attachedCount: number } {
  const fps = opts.fps === 60 ? 60 : 30;
  const { items } = computeTimelineTimings(clips, fps);
  if (items.length < 3) return { clips, attachedCount: 0 };

  const accent = pickThemeAccent(opts.brief || '', opts.subjects);
  const maxCount = clamp(opts.maxTransitions ?? Math.max(5, Math.min(9, Math.round(items.length / 3.8))), 4, 10);

  // Score every eligible junction (prev & cur must both be real video footage!)
  const candidates: Array<{ idx: number; score: number; reason: string; preferred: TransitionBlueprintId }> = [];
  for (let i = 1; i < items.length; i++) {
    const prev = items[i - 1];
    const cur = items[i];
    if (prev.clip.blackCard || cur.clip.blackCard) continue;
    if (cur.clip.phase === 'outro' || cur.clip.phase === 'breather') continue;
    const minDur = Math.min(prev.duration, cur.duration);
    if (minDur < 0.34) continue;

    let score = 0;
    let reason = 'rhythmic accent';
    let preferred: TransitionBlueprintId = 'cinematic_zoom_overlay';

    if (cur.clip.phase === 'drop') {
      score += 100;
      reason = 'beat-drop impact entry';
      preferred = 'warp_impact';
    } else if (cur.clip.phase === 'climax') {
      score += 95;
      reason = 'climax escalation burst';
      preferred = 'rotational_impact';
    } else if (cur.clip.phase === 'character' || prev.clip.phase === 'breather') {
      score += 88;
      reason = 'character reveal transition';
      preferred = 'character_mask_reveal';
    } else if (cur.clip.phase === 'hero') {
      score += 76;
      reason = 'hero payoff shot';
      preferred = 'cinematic_zoom_overlay';
    }

    if (prev.clip.mediaId !== cur.clip.mediaId) {
      score += 34;
      if (score < 70) {
        reason = 'cross-character kinetic switch';
        preferred = i % 2 === 0 ? 'rotational_impact' : 'eye_match';
      }
    }

    if (cur.clip.transitionIn !== 'cut') {
      score += 18;
      if (cur.clip.transitionIn === 'whip_left' || cur.clip.transitionIn === 'whip_right') {
        preferred = 'rotational_impact';
      } else if (cur.clip.transitionIn === 'light_leak' || cur.clip.transitionIn === 'burn_bloom') {
        preferred = 'double_exposure_flow';
      } else if (cur.clip.transitionIn === 'glitch' || cur.clip.transitionIn === 'impact_bw') {
        preferred = 'warp_impact';
      } else if (cur.clip.transitionIn === 'zoom_punch' || cur.clip.transitionIn === 'depth_push_3d') {
        preferred = 'cinematic_zoom_overlay';
      }
    }

    if (minDur >= 0.55) score += 12;
    candidates.push({ idx: i, score, reason, preferred });
  }

  candidates.sort((a, b) => b.score - a.score);

  // Pick top junctions enforcing minimum spacing so hard beat cuts breathe cleanly
  const chosen: typeof candidates = [];
  for (const cand of candidates) {
    if (chosen.length >= maxCount) break;
    if (chosen.some((c) => Math.abs(c.idx - cand.idx) < 2)) continue;
    chosen.push(cand);
  }
  chosen.sort((a, b) => a.idx - b.idx);

  const bpRotation: TransitionBlueprintId[] = [
    'cinematic_zoom_overlay',
    'rotational_impact',
    'warp_impact',
    'character_mask_reveal',
    'double_exposure_flow',
    'eye_match',
  ];

  const sfxByBlueprint: Record<TransitionBlueprintId, TransitionSfxKind> = {
    cinematic_zoom_overlay: 'whoosh',
    rotational_impact: 'swish',
    character_mask_reveal: 'riser',
    double_exposure_flow: 'swish',
    warp_impact: 'glitch',
    eye_match: 'impact',
    custom: 'whoosh',
  };

  const outClips = clips.map((c) => ({ ...c }));
  const usedCounts = new Map<TransitionBlueprintId, number>();

  for (let k = 0; k < chosen.length; k++) {
    const pick = chosen[k];
    const prev = items[pick.idx - 1];
    const cur = items[pick.idx];
    const outDur = prev.duration;
    const inDur = cur.duration;
    const maxSafeDur = Math.max(0.16, Math.min(0.46, Math.min(outDur, inDur) * 0.42));

    let bp = pick.preferred;
    if ((usedCounts.get(bp) || 0) >= 2) {
      bp = bpRotation.find((b) => (usedCounts.get(b) || 0) < 2) || bpRotation[k % bpRotation.length];
    }
    usedCounts.set(bp, (usedCounts.get(bp) || 0) + 1);

    const isPeak = cur.clip.phase === 'drop' || cur.clip.phase === 'climax';
    const beatSec = nearestBeat(cur.start, opts.beatsRel || []);
    const dirDeg = [0, 180, 35, 325, 90, 270][k % 6];

    const spec: AITransitionSpec = buildBlueprintTransition(bp, {
      id: `aitr_auto_${pick.idx}_${crypto.randomBytes(2).toString('hex')}`,
      duration: Number(clamp(isPeak ? maxSafeDur : maxSafeDur * 0.88, 0.16, 0.46).toFixed(3)),
      intensity: isPeak ? 0.9 : 0.78,
      directionDeg: dirDeg,
      beatSyncMode: isPeak ? 'on_beat' : 'through_beat',
      easing: isPeak ? 'velocity_curve' : 'ease_in_out',
      aiReasoning: `AI Transition Engine applied ${bp.replace(/_/g, ' ')} on ${pick.reason}${
        beatSec !== undefined ? ` (locked to beat at ${beatSec.toFixed(2)}s)` : ''
      }.`,
    });

    // Enable theme-matched edge glow on character reveals, drops & climaxes
    if (isPeak || bp === 'character_mask_reveal' || bp === 'warp_impact') {
      spec.edge.enabled = true;
      spec.edge.color = accent.hex;
      spec.edge.intensity = isPeak ? 0.72 : 0.54;
      spec.edge.glowRadius = 0.6;
    }

    // Wire real transition SFX so A3 audio fires on live playback!
    spec.sfx = {
      kind: isPeak ? 'bass_hit' : sfxByBlueprint[bp],
      volume: isPeak ? 0.78 : 0.58,
      timingOffsetSec: -0.02,
      pitch: isPeak ? 0.9 : 1.0,
    };

    const { spec: qcSpec } = runTransitionQualityControl(spec, outDur, inDur);
    qcSpec.blueprintV2 = specToStructuredBlueprint(qcSpec, fps);
    if (beatSec !== undefined) {
      qcSpec.blueprintV2.audioSync.targetBeatSec = beatSec;
    }

    outClips[pick.idx] = {
      ...outClips[pick.idx],
      transitionDuration: qcSpec.duration,
      aiTransition: qcSpec,
    };
  }

  return { clips: outClips, attachedCount: chosen.length };
}

/**
 * Guarantees AI-generated edits include rich, readable, context-relevant text overlays
 * anchored to real footage subjects, creative brief, and audio lyrics — never a tiny 6-frame blink.
 */
export function ensureReadableRelevantTexts(
  existingTexts: TextOverlay[],
  clips: ClipItem[],
  timings: ClipTiming[],
  opts: {
    fps?: number;
    brief: string;
    videos: MediaNameRef[];
    lyricWords?: WordTimestamp[];
    customLyrics?: string;
    creatorName?: string;
    socialHandles?: string;
    avatarUrl?: string;
    sceneById?: Map<string, SceneRecord>;
    maxBodyOverlays?: number;
  }
): TextOverlay[] {
  const fps = opts.fps === 60 ? 60 : 30;
  const { heroWord, subjects, subjectByMediaId } = extractSubjectNamesFromMedia(opts.videos, opts.brief);
  const accent = pickThemeAccent(opts.brief, subjects);
  const totalFrames = Math.max(30, Math.round((timings[timings.length - 1]?.end || 20) * fps));

  const outroEntry = timings[timings.length - 1];
  const outroClipIdx = outroEntry?.clip.blackCard && outroEntry.clip.phase === 'outro' ? outroEntry.index : -1;

  // 1) Normalize every existing text so it stays readable (never clipped to 6 frames!)
  const normalized: TextOverlay[] = existingTexts
    .filter((ov) => ov.text?.trim())
    .map((ov) => {
      const owner = timings[clamp(ov.clipIndex, 0, Math.max(0, timings.length - 1))];
      if (!owner) return ov;
      if (ov.style === 'outro_card') {
        const sF = Math.max(owner.startFrame + 2, Math.round((owner.start + 0.12) * fps));
        const eF = Math.max(sF + 18, owner.endFrame);
        return { ...ov, startFrame: sF, endFrame: eF, keyframes: buildKeyframesForStyle('outro', fps) };
      }

      if (ov.style === 'echo_serif' && typeof ov.startFrame === 'number' && typeof ov.endFrame === 'number') {
        const sF = Math.max(0, Math.round(ov.startFrame));
        const maxEndLimit = outroClipIdx >= 0 ? Math.max(sF + 4, timings[outroClipIdx].startFrame - 2) : totalFrames - 2;
        const eF = Math.min(maxEndLimit, Math.max(sF + 4, Math.round(ov.endFrame)));
        return {
          ...ov,
          positionX: 0.5,
          positionY: 0.5,
          echoBack: ov.echoBack ?? true,
          chromatic: Boolean(ov.echoBack ?? true),
          startFrame: sF,
          endFrame: eF,
          keyframes: Array.isArray(ov.keyframes) && ov.keyframes.length >= 2 ? ov.keyframes : buildEchoSerifKeyframes(fps),
        };
      }

      const rawStart = owner.settledFrame;
      // Minimum readable window: 0.75s (22f @30fps), allowed to gently carry past short rapid cuts
      const minReadableFrames = Math.round(0.75 * fps);
      const maxEndLimit = outroClipIdx >= 0 ? Math.max(rawStart + 10, timings[outroClipIdx].startFrame - 2) : totalFrames - 2;
      const desiredEnd = Math.max(rawStart + minReadableFrames, owner.endFrame - 1);
      const endFrame = Math.min(maxEndLimit, desiredEnd);
      const startFrame = Math.max(0, Math.min(rawStart, endFrame - 8));
      const sc = owner.clip.shotId && opts.sceneById ? opts.sceneById.get(owner.clip.shotId) : undefined;
      const isHeroRole = ov.style === 'character_title' || ov.style === 'hero_title';
      const isClimaxRole = ov.style === 'chrome_impact' || ov.style === 'impact';
      const safePos =
        owner.clip.blackCard || !sc
          ? { x: ov.positionX ?? 0.5, y: ov.positionY ?? 0.78 }
          : computeNegativeSpacePosition(sc, isHeroRole ? 'title' : isClimaxRole ? 'climax' : ov.style === 'bg_giant_name' ? 'character' : 'lyric', owner.index);
      return {
        ...ov,
        positionX: owner.clip.blackCard ? 0.5 : safePos.x,
        positionY: owner.clip.blackCard ? 0.5 : safePos.y,
        chromatic: isClimaxRole || ov.style === 'impact',
        letterSpacing: ov.letterSpacing ?? (isHeroRole ? 3 : isClimaxRole ? 2 : 1),
        delayIn: Number(Math.max(0.06, (startFrame - owner.startFrame) / fps).toFixed(2)),
        startFrame,
        endFrame,
        keyframes: buildKeyframesForStyle(mapToCanonicalStyle(ov.style), fps),
      };
    });

  const nonOutro = normalized.filter((t) => t.style !== 'outro_card');
  const existingTextLower = new Set(nonOutro.map((t) => t.text.trim().toLowerCase()));
  const usedClipIndices = new Set(nonOutro.map((t) => t.clipIndex));

  const wordsOf = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, '')
      .split(/\s+/)
      .filter((w) => w.length >= 2);

  const isDuplicateText = (candidate: string): boolean => {
    const low = candidate.trim().toLowerCase();
    if (!low) return true;
    if (existingTextLower.has(low)) return true;
    const cw = new Set(wordsOf(candidate));
    if (cw.size === 0) return false;
    for (const prev of existingTextLower) {
      if (prev.includes(low) || low.includes(prev)) return true;
      const pw = wordsOf(prev);
      if (pw.length === 0) continue;
      let shared = 0;
      for (const w of pw) if (cw.has(w)) shared++;
      if (shared / Math.min(cw.size, pw.length) >= 0.6) return true;
    }
    return false;
  };

  const overlapsExistingWindow = (sF: number, eF: number): boolean =>
    normalized.some(
      (o) =>
        o.style !== 'outro_card' &&
        typeof o.startFrame === 'number' &&
        typeof o.endFrame === 'number' &&
        Math.max(sF, o.startFrame) < Math.min(eF, o.endFrame) - 3
    );

  const addOverlay = (
    timing: ClipTiming,
    text: string,
    style: TextOverlay['style'],
    tone: TextTone,
    optsOv?: { subtext?: string; x?: number; y?: number; minSec?: number }
  ) => {
    const clean = text.trim();
    if (!clean || isDuplicateText(clean)) return;

    const maxEndLimit = outroClipIdx >= 0 ? Math.max(timing.settledFrame + 10, timings[outroClipIdx].startFrame - 2) : totalFrames - 2;
    const minFrames = Math.round((optsOv?.minSec ?? 0.9) * fps);
    const startFrame = Math.max(0, Math.min(timing.settledFrame, maxEndLimit - 8));
    const endFrame = Math.min(maxEndLimit, Math.max(startFrame + minFrames, timing.endFrame - 1));
    if (overlapsExistingWindow(startFrame, endFrame)) return;

    existingTextLower.add(clean.toLowerCase());
    usedClipIndices.add(timing.index);

    normalized.push({
      id: `ai_rel_${timing.index}_${crypto.randomBytes(2).toString('hex')}`,
      clipIndex: timing.index,
      text: clean.slice(0, 40),
      subtext: optsOv?.subtext,
      style,
      anim: style === 'bg_giant_name' ? 'fade' : 'pop',
      tone,
      blendMode: style === 'scene_ink' ? 'multiply' : style === 'outro_card' ? 'normal' : 'screen',
      chromatic: style !== 'outro_card',
      tiltDeg: style === 'scene_ink' ? -4 : 0,
      positionX: optsOv?.x ?? (style === 'scene_ink' ? 0.28 : 0.5),
      positionY: optsOv?.y ?? (style === 'character_title' || style === 'bg_giant_name' ? 0.5 : style === 'thin_glow' ? 0.76 : 0.72),
      delayIn: Number(Math.max(0.04, (startFrame - timing.startFrame) / fps).toFixed(2)),
      tailPad: 0.03,
      startFrame,
      endFrame,
      keyframes: buildKeyframesForStyle(mapToCanonicalStyle(style), fps),
    });
  };

  const maxBodyOverlays = opts.maxBodyOverlays ?? Math.max(3, Math.min(5, Math.round((timings[timings.length - 1]?.end || 22) / 5.2)));
  const sceneFor = (t: ClipTiming) => (t.clip.shotId && opts.sceneById ? opts.sceneById.get(t.clip.shotId) : undefined);

  // 2) Ensure opening/hero brief title exists in negative space (never hiding faces!)
  const openingTiming = timings.find((t) => !t.clip.blackCard && t.index >= 0 && t.index <= 2);
  if (openingTiming && !existingTextLower.has(heroWord.toLowerCase())) {
    const pos = computeNegativeSpacePosition(sceneFor(openingTiming), 'title', 0);
    addOverlay(openingTiming, heroWord, 'character_title', 'white', {
      subtext: subjects.length > 1 ? subjects.slice(0, 2).join(' · ') : 'ACT I',
      x: pos.x,
      y: pos.y,
      minSec: 1.15,
    });
  }

  // 3) Restrained character/subject accents (max 2 subjects so footage breathes!)
  for (let sIdx = 0; sIdx < Math.min(2, subjects.length); sIdx++) {
    if (normalized.filter((t) => t.style !== 'outro_card').length >= maxBodyOverlays - 1) break;
    const subj = subjects[sIdx];
    if (existingTextLower.has(subj.toLowerCase())) continue;
    const targetTiming =
      timings.find(
        (t) =>
          !t.clip.blackCard &&
          t.index > 0 &&
          t.index !== outroClipIdx &&
          !usedClipIndices.has(t.index) &&
          subjectByMediaId.get(t.clip.mediaId) === subj &&
          t.index >= Math.floor(timings.length * (0.22 + sIdx * 0.28))
      ) ||
      timings.find(
        (t) =>
          !t.clip.blackCard &&
          t.index > 0 &&
          t.index !== outroClipIdx &&
          !usedClipIndices.has(t.index) &&
          subjectByMediaId.get(t.clip.mediaId) === subj
      );

    if (targetTiming) {
      const pos = computeNegativeSpacePosition(sceneFor(targetTiming), 'character', sIdx);
      addOverlay(targetTiming, subj, 'thin_glow', sIdx === 0 ? accent.tone : 'white', {
        x: pos.x,
        y: pos.y,
        minSec: 0.95,
      });
    }
  }

  // 4) Word-by-word centered high-contrast `echo_serif` lyrics synced strictly to real word-level timestamps.
  //    Never invent fake word timings when only untimed custom lyrics are supplied, and skip on pure instrumentals.
  if (opts.lyricWords && opts.lyricWords.length > 0) {
    const outroLimitFrame = outroClipIdx >= 0 ? timings[outroClipIdx].startFrame - 2 : totalFrames - 2;
    const minWordFrames = Math.max(5, Math.round(0.18 * fps));
    const minEmitFrames = Math.max(4, Math.round(0.14 * fps));
    let lastEndFrame = -1;
    let placedCount = 0;
    const echoedPhaseClips = new Set<number>();

    for (let wi = 0; wi < opts.lyricWords.length; wi++) {
      const w = opts.lyricWords[wi];
      const cleanWord = String(w.word || '').trim();
      if (!cleanWord) continue;
      const wStartFrame = Math.round(typeof w.start_frame === 'number' ? w.start_frame : w.start_sec * fps);
      const wEndFrame = Math.round(typeof w.end_frame === 'number' ? w.end_frame : w.end_sec * fps);
      if (wStartFrame >= outroLimitFrame - minWordFrames) break;

      const owner =
        timings.find((t) => wStartFrame >= t.startFrame && wStartFrame < t.endFrame) ||
        timings.find((t) => !t.clip.blackCard && t.endFrame > wStartFrame);
      if (!owner || owner.clip.blackCard || owner.clip.phase === 'dialogue' || owner.clip.phase === 'outro') continue;

      const safeStart = Math.max(owner.startFrame, wStartFrame, lastEndFrame);
      const nextWord = opts.lyricWords[wi + 1];
      const nextStartFrame = nextWord
        ? Math.round(typeof nextWord.start_frame === 'number' ? nextWord.start_frame : nextWord.start_sec * fps)
        : outroLimitFrame;
      const maxEndByNext = Math.max(safeStart + minWordFrames, nextStartFrame - 1);
      const safeEnd = Math.min(outroLimitFrame, maxEndByNext, Math.max(safeStart + minWordFrames, wEndFrame));
      if (safeEnd - safeStart < minEmitFrames) continue;

      const wordDurSec = (safeEnd - safeStart) / fps;
      const cleanUpper = cleanWord.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
      const isFiller =
        cleanUpper.length < 3 ||
        /^(THE|AND|FOR|THAT|THIS|WITH|FROM|GOT|SOME|BUT|ARE|WAS|YOU|YOUR|ALL|OUT|OFF|NOW|THEN|WHEN|JUST|LIKE|INTO|OVER|HAVE|BEEN|THEY|THEM|WILL)$/.test(
          cleanUpper
        );
      const isPhaseEntry =
        (owner.clip.phase === 'drop' || owner.clip.phase === 'climax') &&
        !echoedPhaseClips.has(owner.index) &&
        !isFiller;
      const isKeyMoment = Boolean(w.is_impact || isPhaseEntry || (wordDurSec >= 0.44 && !isFiller));
      if (isPhaseEntry || (isKeyMoment && (owner.clip.phase === 'drop' || owner.clip.phase === 'climax'))) {
        echoedPhaseClips.add(owner.index);
      }

      // Avoid stacking a decorative body text directly over the same active word window
      if (
        normalized.some(
          (o) =>
            o.style !== 'outro_card' &&
            o.style !== 'echo_serif' &&
            typeof o.startFrame === 'number' &&
            typeof o.endFrame === 'number' &&
            Math.max(safeStart, o.startFrame) < Math.min(safeEnd, o.endFrame) - 2
        )
      ) {
        continue;
      }

      normalized.push({
        id: `ai_echo_${placedCount}_${crypto.randomBytes(2).toString('hex')}`,
        clipIndex: owner.index,
        text: cleanWord.toUpperCase(),
        style: 'echo_serif',
        anim: 'pop',
        tone: isKeyMoment ? accent.tone : 'white',
        blendMode: 'normal',
        chromatic: isKeyMoment,
        positionX: 0.5,
        positionY: 0.5,
        echoBack: isKeyMoment,
        delayIn: Number((Math.max(0, safeStart - owner.startFrame) / fps).toFixed(3)),
        tailPad: Number((Math.max(0, owner.endFrame - safeEnd) / fps).toFixed(3)),
        startFrame: safeStart,
        endFrame: safeEnd,
        whisperStartFrame: wStartFrame,
        keyframes: buildEchoSerifKeyframes(fps),
      });
      usedClipIndices.add(owner.index);
      lastEndFrame = safeEnd;
      placedCount++;
    }
  }

  // 5) Single climax impact accent placed in negative space on the climax peak
  const climaxTiming = timings.find(
    (t) => !t.clip.blackCard && t.clip.phase === 'climax' && !usedClipIndices.has(t.index)
  );
  if (climaxTiming && normalized.filter((t) => t.style !== 'outro_card').length < maxBodyOverlays) {
    const corpus = `${opts.brief} ${subjects.join(' ')}`.toLowerCase();
    const peakWord = /uchiha|itachi|sasuke|sharingan/.test(corpus)
      ? 'MANGEKYOU'
      : /cyber|edgerunner|neon/.test(corpus)
        ? 'OVERDRIVE'
        : /gojo|jujutsu|sukuna/.test(corpus)
          ? 'DOMAIN'
          : 'UNLEASHED';
    const pos = computeNegativeSpacePosition(sceneFor(climaxTiming), 'climax', 0);
    addOverlay(climaxTiming, peakWord, 'chrome_impact', accent.tone === 'crimson' ? 'gold' : accent.tone, {
      x: pos.x,
      y: pos.y,
      minSec: 0.95,
    });
  }

  // 6) Guarantee clean Outro Creator Card exists
  if (outroEntry && !normalized.some((t) => t.style === 'outro_card')) {
    const sF = Math.max(outroEntry.startFrame + 2, Math.round((outroEntry.start + 0.14) * fps));
    normalized.push({
      id: `ai_outro_${crypto.randomBytes(2).toString('hex')}`,
      clipIndex: outroEntry.index,
      text: opts.creatorName || 'XADER',
      subtext: opts.socialHandles || '@tiktok · @instagram · @youtube',
      style: 'outro_card',
      anim: 'fade',
      tone: 'white',
      avatarUrl: opts.avatarUrl,
      positionX: 0.5,
      positionY: 0.5,
      delayIn: 0.14,
      tailPad: 0,
      startFrame: sF,
      endFrame: Math.max(sF + 18, outroEntry.endFrame),
      keyframes: buildKeyframesForStyle('outro', fps),
    });
  }

  return normalized.sort((a, b) => (a.startFrame ?? 0) - (b.startFrame ?? 0));
}
