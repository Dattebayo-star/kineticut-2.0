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
import { resolveCharacterColorProfile } from './creativeDirection';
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

/** Picks a character-aware accent color hex & text tone tailored to the edit theme/subjects. */
export function pickThemeAccent(
  brief: string,
  subjects: string[] = []
): { hex: string; tone: TextTone; palette: 'itachi' | 'sasuke' | 'madara' | 'neutral' } {
  const corpus = `${brief} ${subjects.join(' ')}`.toLowerCase();
  const profile = resolveCharacterColorProfile(corpus);
  if (profile.palette !== 'neutral') {
    return { hex: profile.accentHex, tone: profile.tone, palette: profile.palette };
  }
  if (/cyber|edgerunner|neon|gojo|blue|ice|lightning|electric|thunder|cyan|water|storm/.test(corpus)) {
    return { hex: '#22D3EE', tone: 'cyan', palette: 'neutral' };
  }
  if (/gold|sun|light|yellow|king|crown|super|naruto|amber|god|divine|legend/.test(corpus)) {
    return { hex: '#F59E0B', tone: 'gold', palette: 'neutral' };
  }
  return { hex: '#EF4444', tone: 'crimson', palette: 'neutral' };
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
    styleId?: import('../types').EditingStyleId;
  }
): TextOverlay[] {
  const fps = opts.fps === 60 ? 60 : 30;
  const isExpressive =
    opts.styleId === 'aggressive_character_showcase' || opts.styleId === 'character_showcase';
  const { heroWord, subjects, subjectByMediaId } = extractSubjectNamesFromMedia(opts.videos, opts.brief);
  const accent = pickThemeAccent(opts.brief, subjects);
  const totalFrames = Math.max(30, Math.round((timings[timings.length - 1]?.end || 20) * fps));

  const outroEntry = timings[timings.length - 1];
  const outroClipIdx = outroEntry?.clip.blackCard && outroEntry.clip.phase === 'outro' ? outroEntry.index : -1;

  // 1) Normalize every existing text while PRESERVING intentional kinetic/behind-subject properties!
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
          positionX: ov.positionX ?? 0.5,
          positionY: ov.positionY ?? 0.5,
          echoBack: ov.echoBack ?? true,
          chromatic: ov.chromatic ?? Boolean(ov.echoBack ?? true),
          startFrame: sF,
          endFrame: eF,
          keyframes: Array.isArray(ov.keyframes) && ov.keyframes.length >= 2 ? ov.keyframes : buildEchoSerifKeyframes(fps),
        };
      }

      const rawStart = typeof ov.startFrame === 'number' ? Math.max(0, Math.round(ov.startFrame)) : owner.settledFrame;
      // Minimum readable window: 0.55s for expressive rapid kinetic accents, 0.75s default
      const minReadableFrames = Math.round((isExpressive ? 0.55 : 0.75) * fps);
      const maxEndLimit = outroClipIdx >= 0 ? Math.max(rawStart + 10, timings[outroClipIdx].startFrame - 2) : totalFrames - 2;
      const desiredEnd = typeof ov.endFrame === 'number'
        ? Math.max(rawStart + minReadableFrames, Math.round(ov.endFrame))
        : Math.max(rawStart + minReadableFrames, owner.endFrame - 1);
      const endFrame = Math.min(maxEndLimit, desiredEnd);
      const startFrame = Math.max(0, Math.min(rawStart, endFrame - 8));
      const sc = owner.clip.shotId && opts.sceneById ? opts.sceneById.get(owner.clip.shotId) : undefined;
      const isIntentionalBackdrop =
        ov.behindSubject === true || ov.style === 'bg_giant_name' || ov.kineticLayout === 'frame_bleed';
      const isHeroRole = ov.style === 'character_title' || ov.style === 'hero_title';
      const isClimaxRole = ov.style === 'chrome_impact' || ov.style === 'impact';
      const hasExplicitPos = typeof ov.positionX === 'number' && typeof ov.positionY === 'number';
      const safePos =
        owner.clip.blackCard || !sc || isIntentionalBackdrop || hasExplicitPos
          ? { x: ov.positionX ?? 0.5, y: ov.positionY ?? (isIntentionalBackdrop ? 0.5 : 0.78) }
          : computeNegativeSpacePosition(sc, isHeroRole ? 'title' : isClimaxRole ? 'climax' : 'lyric', owner.index);
      return {
        ...ov,
        positionX: owner.clip.blackCard ? 0.5 : safePos.x,
        positionY: owner.clip.blackCard ? 0.5 : safePos.y,
        behindSubject: ov.behindSubject ?? (ov.style === 'bg_giant_name' ? true : undefined),
        fontSizeScale: ov.fontSizeScale,
        blendMode: ov.blendMode,
        echoBack: ov.echoBack,
        tiltDeg: ov.tiltDeg,
        customColor: ov.customColor,
        opacity: ov.opacity,
        kineticLayout: ov.kineticLayout,
        scaleEnd: ov.scaleEnd,
        trackingEnd: ov.trackingEnd,
        maskReveal: ov.maskReveal,
        outlineEcho: ov.outlineEcho,
        chromatic: ov.chromatic ?? (isClimaxRole || ov.style === 'impact' || ov.kineticLayout === 'split_letters'),
        letterSpacing: ov.letterSpacing ?? (isHeroRole ? 3 : isClimaxRole ? 2 : 1),
        delayIn: Number(Math.max(0.04, (startFrame - owner.startFrame) / fps).toFixed(2)),
        startFrame,
        endFrame,
        keyframes: Array.isArray(ov.keyframes) && ov.keyframes.length >= 2
          ? ov.keyframes
          : buildKeyframesForStyle(mapToCanonicalStyle(ov.style), fps),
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

  const isDuplicateText = (candidate: string, allowSameTextForLayer = false): boolean => {
    const low = candidate.trim().toLowerCase();
    if (!low) return true;
    if (allowSameTextForLayer) return false;
    if (existingTextLower.has(low)) return true;
    const cw = new Set(wordsOf(candidate));
    if (cw.size === 0) return false;
    for (const prev of existingTextLower) {
      if (prev.includes(low) || low.includes(prev)) return true;
      const pw = wordsOf(prev);
      if (pw.length === 0) continue;
      let shared = 0;
      for (const w of pw) if (cw.has(w)) shared++;
      if (shared / Math.min(cw.size, pw.length) >= 0.65) return true;
    }
    return false;
  };

  // Allow up to 3 coordinated layers on the same clip ONLY when pairing a behind-subject backdrop with a crisp foreground element!
  const canLayerOnClip = (sF: number, eF: number, clipIndex: number, isBackdrop: boolean): boolean => {
    const overlapping = normalized.filter(
      (o) =>
        o.style !== 'outro_card' &&
        typeof o.startFrame === 'number' &&
        typeof o.endFrame === 'number' &&
        Math.max(sF, o.startFrame) < Math.min(eF, o.endFrame) - 3
    );
    if (overlapping.length === 0) return true;
    const sameClipLayers = normalized.filter((o) => o.clipIndex === clipIndex && o.style !== 'outro_card');
    if (sameClipLayers.length >= 3) return false;
    if (isBackdrop) {
      return !overlapping.some((o) => o.behindSubject === true || o.style === 'bg_giant_name');
    }
    return overlapping.every((o) => o.behindSubject === true || o.style === 'bg_giant_name');
  };

  const addOverlay = (
    timing: ClipTiming,
    text: string,
    style: TextOverlay['style'],
    tone: TextTone,
    optsOv?: {
      subtext?: string;
      x?: number;
      y?: number;
      minSec?: number;
      behindSubject?: boolean;
      fontSizeScale?: number;
      letterSpacing?: number;
      blendMode?: TextOverlay['blendMode'];
      tiltDeg?: number;
      opacity?: number;
      customColor?: string;
      kineticLayout?: TextOverlay['kineticLayout'];
      scaleEnd?: number;
      maskReveal?: TextOverlay['maskReveal'];
      outlineEcho?: boolean;
      allowSameTextForLayer?: boolean;
    }
  ) => {
    const clean = text.trim();
    if (!clean || isDuplicateText(clean, optsOv?.allowSameTextForLayer)) return;

    const isBackdrop = Boolean(optsOv?.behindSubject || style === 'bg_giant_name');
    const maxEndLimit = outroClipIdx >= 0 ? Math.max(timing.settledFrame + 8, timings[outroClipIdx].startFrame - 2) : totalFrames - 2;
    const minFrames = Math.round((optsOv?.minSec ?? (isExpressive ? 0.65 : 0.9)) * fps);
    const startFrame = Math.max(0, Math.min(timing.settledFrame, maxEndLimit - 6));
    const endFrame = Math.min(maxEndLimit, Math.max(startFrame + minFrames, timing.endFrame - 1));
    if (!canLayerOnClip(startFrame, endFrame, timing.index, isBackdrop)) return;

    existingTextLower.add(clean.toLowerCase());
    usedClipIndices.add(timing.index);

    normalized.push({
      id: `ai_rel_${timing.index}_${crypto.randomBytes(2).toString('hex')}`,
      clipIndex: timing.index,
      text: clean.slice(0, 44),
      subtext: optsOv?.subtext,
      style,
      anim: isBackdrop ? 'fade' : 'pop',
      tone,
      blendMode: optsOv?.blendMode ?? (style === 'scene_ink' ? 'multiply' : style === 'outro_card' ? 'normal' : 'screen'),
      chromatic: style !== 'outro_card',
      tiltDeg: optsOv?.tiltDeg ?? (style === 'scene_ink' ? -4 : 0),
      fontSizeScale: optsOv?.fontSizeScale,
      letterSpacing: optsOv?.letterSpacing,
      opacity: optsOv?.opacity,
      customColor: optsOv?.customColor,
      kineticLayout: optsOv?.kineticLayout,
      scaleEnd: optsOv?.scaleEnd,
      maskReveal: optsOv?.maskReveal,
      outlineEcho: optsOv?.outlineEcho,
      behindSubject: isBackdrop ? true : undefined,
      positionX: optsOv?.x ?? (style === 'scene_ink' ? 0.28 : 0.5),
      positionY: optsOv?.y ?? (style === 'character_title' || isBackdrop ? 0.5 : style === 'thin_glow' ? 0.76 : 0.72),
      delayIn: Number(Math.max(0.04, (startFrame - timing.startFrame) / fps).toFixed(2)),
      tailPad: 0.03,
      startFrame,
      endFrame,
      keyframes: buildKeyframesForStyle(mapToCanonicalStyle(style), fps),
    });
  };

  const maxBodyOverlays =
    opts.maxBodyOverlays ??
    (opts.styleId === 'aggressive_character_showcase'
      ? Math.max(8, Math.min(12, Math.round((timings[timings.length - 1]?.end || 24) / 2.6)))
      : Math.max(3, Math.min(6, Math.round((timings[timings.length - 1]?.end || 22) / 4.4))));
  const sceneFor = (t: ClipTiming) => (t.clip.shotId && opts.sceneById ? opts.sceneById.get(t.clip.shotId) : undefined);

  // 2) Ensure opening/hero brief title uses bold editorial motion design (giant cropped word + clean kicker)
  const cleanHeroWord = heroWord
    .replace(/\b(CHARACTER|SHOWCASE|EDIT|AMV|VIDEO|MONTAGE|TRAILER)\b/gi, '')
    .trim()
    .split(/\s+/)[0] || heroWord.split(/\s+/)[0] || heroWord;
  const openingTiming = timings.find((t) => !t.clip.blackCard && t.index >= 0 && t.index <= 2);
  if (openingTiming && !existingTextLower.has(cleanHeroWord.toLowerCase())) {
    if (isExpressive) {
      addOverlay(openingTiming, cleanHeroWord, 'bg_giant_name', accent.tone, {
        x: 0.5,
        y: 0.48,
        minSec: 0.85,
        behindSubject: true,
        fontSizeScale: 1.48,
        letterSpacing: 8,
        blendMode: 'screen',
        opacity: 0.88,
        customColor: accent.hex,
        kineticLayout: 'frame_bleed',
        maskReveal: 'center_split',
        outlineEcho: true,
        scaleEnd: 1.08,
        allowSameTextForLayer: true,
      });
      addOverlay(openingTiming, subjects.length > 1 ? subjects.slice(0, 2).join(' × ') : 'ACT I', 'thin_glow', 'white', {
        x: 0.28,
        y: 0.8,
        minSec: 0.72,
        fontSizeScale: 0.52,
        letterSpacing: 12,
        blendMode: 'screen',
        opacity: 0.94,
        maskReveal: 'rise',
        allowSameTextForLayer: true,
      });
    } else {
      const pos = computeNegativeSpacePosition(sceneFor(openingTiming), 'title', 0);
      addOverlay(openingTiming, cleanHeroWord, 'character_title', 'white', {
        subtext: subjects.length > 1 ? subjects.slice(0, 2).join(' · ') : 'ACT I',
        x: pos.x,
        y: pos.y,
        minSec: 1.15,
      });
    }
  }

  // 3) Expressive character/subject depth reveals (giant behind-subject frame-bleed word + contrasting foreground kicker!)
  for (let sIdx = 0; sIdx < Math.min(isExpressive ? 3 : 2, subjects.length); sIdx++) {
    if (normalized.filter((t) => t.style !== 'outro_card' && t.style !== 'echo_serif').length >= maxBodyOverlays - 1) break;
    const subj = subjects[sIdx];
    const targetTiming =
      timings.find(
        (t) =>
          !t.clip.blackCard &&
          t.index > 0 &&
          t.index !== outroClipIdx &&
          !usedClipIndices.has(t.index) &&
          !usedClipIndices.has(t.index - 1) && // preserve at least 1 breathing-room shot between typographic hero reveals!
          subjectByMediaId.get(t.clip.mediaId) === subj &&
          t.index >= Math.floor(timings.length * (0.14 + sIdx * 0.22))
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
      const charProfile = resolveCharacterColorProfile(subj);
      if (isExpressive) {
        // Coordinated Layer A: oversized frame-bleeding character name BEHIND isolated character matte (45–80% frame height)
        addOverlay(targetTiming, subj, 'bg_giant_name', charProfile.palette !== 'neutral' ? charProfile.tone : accent.tone, {
          x: 0.5,
          y: sIdx % 2 === 0 ? 0.46 : 0.52,
          minSec: 0.78,
          behindSubject: true,
          fontSizeScale: 1.52,
          letterSpacing: 4,
          blendMode: 'screen',
          opacity: 0.9,
          customColor: charProfile.palette !== 'neutral' ? charProfile.accentHex : accent.hex,
          kineticLayout: 'frame_bleed',
          maskReveal: sIdx % 2 === 0 ? 'wipe_right' : 'wipe_left',
          outlineEcho: true,
          scaleEnd: 1.1,
          allowSameTextForLayer: true,
        });
        // Coordinated Layer B: contrasting crisp minimal kicker label anchored asymmetrically in dark lower edge
        const kickerText = charProfile.palette === 'itachi'
          ? 'MANGEKYOU'
          : charProfile.palette === 'sasuke'
            ? 'CHIDORI'
            : charProfile.palette === 'madara'
              ? 'GHOST OF UCHIHA'
              : 'SHOWCASE';
        addOverlay(targetTiming, kickerText, sIdx % 2 === 0 ? 'technique' : 'thin_glow', 'white', {
          x: sIdx % 2 === 0 ? 0.22 : 0.78,
          y: 0.8,
          minSec: 0.7,
          fontSizeScale: 0.58,
          letterSpacing: 11,
          blendMode: 'screen',
          opacity: 0.95,
          maskReveal: 'rise',
          scaleEnd: 1.05,
          allowSameTextForLayer: true,
        });
      } else if (!existingTextLower.has(subj.toLowerCase())) {
        const pos = computeNegativeSpacePosition(sceneFor(targetTiming), 'character', sIdx);
        addOverlay(targetTiming, subj, 'thin_glow', sIdx === 0 ? accent.tone : 'white', {
          x: pos.x,
          y: pos.y,
          minSec: 0.95,
        });
      }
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

  // 5) Climax impact kinetic split-lettering & optional staggered edge accent
  const climaxTiming = timings.find(
    (t) => !t.clip.blackCard && t.clip.phase === 'climax' && !usedClipIndices.has(t.index)
  );
  if (climaxTiming && normalized.filter((t) => t.style !== 'outro_card' && t.style !== 'echo_serif').length < maxBodyOverlays) {
    const corpus = `${opts.brief} ${subjects.join(' ')}`.toLowerCase();
    const peakWord = /uchiha|itachi|sasuke|madara|sharingan/.test(corpus)
      ? (isExpressive ? 'TSUKUYOMI' : 'MANGEKYOU')
      : /cyber|edgerunner|neon/.test(corpus)
        ? 'OVERDRIVE'
        : /gojo|jujutsu|sukuna/.test(corpus)
          ? 'DOMAIN'
          : 'UNLEASHED';
    if (isExpressive) {
      addOverlay(climaxTiming, peakWord, 'chrome_impact', accent.tone, {
        x: 0.5,
        y: 0.48,
        minSec: 0.65,
        behindSubject: true,
        fontSizeScale: 1.34,
        letterSpacing: 16,
        tiltDeg: -3,
        blendMode: 'screen',
        opacity: 0.92,
        customColor: accent.hex,
        kineticLayout: 'split_letters',
        maskReveal: 'center_split',
        outlineEcho: true,
        scaleEnd: 1.14,
        allowSameTextForLayer: true,
      });
      addOverlay(climaxTiming, 'ACT III', 'thin_glow', 'white', {
        x: 0.5,
        y: 0.82,
        minSec: 0.58,
        fontSizeScale: 0.48,
        letterSpacing: 16,
        blendMode: 'screen',
        opacity: 0.9,
        maskReveal: 'rise',
        allowSameTextForLayer: true,
      });
    } else {
      const pos = computeNegativeSpacePosition(sceneFor(climaxTiming), 'climax', 0);
      addOverlay(climaxTiming, peakWord, 'chrome_impact', accent.tone === 'crimson' ? 'gold' : accent.tone, {
        x: pos.x,
        y: pos.y,
        minSec: 0.95,
      });
    }
  }

  // 5B) Extra staggered edge impact word for aggressive_character_showcase drop energy
  if (opts.styleId === 'aggressive_character_showcase') {
    const dropTiming = timings.find(
      (t) => !t.clip.blackCard && t.clip.phase === 'drop' && !usedClipIndices.has(t.index)
    );
    if (dropTiming && normalized.filter((t) => t.style !== 'outro_card' && t.style !== 'echo_serif').length < maxBodyOverlays) {
      const dropPhrase = /uchiha|itachi|sasuke|madara|sharingan/.test(`${opts.brief} ${subjects.join(' ')}`.toLowerCase())
        ? 'SHARINGAN\nEYES'
        : 'IMPACT\nDROP';
      addOverlay(dropTiming, dropPhrase.replace('\n', ' '), 'impact', 'white', {
        x: 0.14,
        y: 0.46,
        minSec: 0.62,
        fontSizeScale: 1.05,
        letterSpacing: 6,
        tiltDeg: -5,
        blendMode: 'screen',
        kineticLayout: 'stacked_edge',
        maskReveal: 'rise',
        outlineEcho: true,
        scaleEnd: 1.08,
        allowSameTextForLayer: true,
      });
    }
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
