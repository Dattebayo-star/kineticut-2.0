import crypto from 'crypto';
import {
  SLOW_TRANSITION_KINDS,
  computeTimelineTimings,
  type AITransitionSpec,
  type ClipItem,
  type CreativeDirectionPlan,
  type EditPhase,
  type EffectNode,
  type EffectNodeKind,
  type MusicSection,
  type MusicTimeline,
  type NarrativeAct,
  type SceneRecord,
  type ShotType,
  type TransitionBlueprintId,
  type TransitionKind,
  type TransitionSfxKind,
  type VelocityCurve,
} from '../types';
import {
  buildBlueprintTransition,
  runTransitionQualityControl,
} from '../utils/transitionKeyframes';
import { specToStructuredBlueprint } from '../utils/transitionBlueprint';
import {
  BLUR_TRANSITION_KINDS,
  FLASH_TRANSITION_KINDS,
  computeAdjacentCompatibility,
  pickSafeTransitionForTier,
} from './creativeQuality';
import { computeHammingDistanceHex, validateSourceRange } from './editingUtils';
import { describeMusicalMoment } from './musicIntelligence';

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

function phaseForSection(sec: MusicSection, isFirst: boolean, frac: number): EditPhase {
  if (isFirst || sec.kind === 'intro') return 'opening';
  if (sec.kind === 'outro') return 'dialogue';
  if (sec.kind === 'breakdown') return sec.vocalLikely ? 'dialogue' : 'breather';
  if (sec.kind === 'drop') return 'drop';
  if (sec.kind === 'climax' || frac >= 0.86) return 'climax';
  if (sec.kind === 'build') return 'volley';
  if (sec.kind === 'chorus') return frac > 0.55 ? 'hero' : 'volley';
  return sec.vocalLikely ? 'character' : 'volley';
}

export interface TimelineSlotPlan {
  startSec: number;
  endSec: number;
  durSec: number;
  phase: EditPhase;
  narrativeAct: NarrativeAct;
  sectionKind: MusicSection['kind'];
  musicalRef: string;
  targetIntensity: number; // 0..1
  preferredShots: ShotType[];
  isDropHit: boolean;
  isPauseHold: boolean;
  isBlackCard: boolean;
  startsNewArc: boolean;
  purpose: string;
}

function assignNarrativeAct(frac: number, phase: EditPhase, isFirstDrop: boolean, isPause: boolean): NarrativeAct {
  if (frac < 0.14 || phase === 'opening') return 'OPENING';
  if (isFirstDrop) return 'FIRST_IMPACT';
  if (frac < 0.34) return 'BUILD_UP';
  if (frac >= 0.72 || phase === 'climax') return isPause && frac < 0.78 ? 'MAIN' : 'CLIMAX';
  return 'MAIN';
}

/**
 * Intelligent Timeline Construction driven directly by MusicTimeline sections,
 * strong beats, downbeats, drops, and pauses — NEVER blindly cutting on every beat!
 * Organizes the edit into an explicit 6-act progression:
 * OPENING -> BUILD_UP -> FIRST_IMPACT -> MAIN -> CLIMAX -> ENDING
 * with organic, non-mechanical pacing and transition-overlap compensation.
 */
export function buildMusicDrivenTimelineSlots(opts: {
  music: MusicTimeline;
  plan: CreativeDirectionPlan;
  targetDurationSec: number;
  hasMultipleVideos: boolean;
}): TimelineSlotPlan[] {
  const { music, plan } = opts;
  const rules = plan.rules;
  const outroDur = plan.styleId === 'emotional' || plan.styleId === 'storytelling' ? 2.6 : 2.3;
  // Compensate ~1.1s for xfade overlaps & integrated outro fade so final runtime hits targetDurationSec!
  const overlapComp = Math.max(0.6, Math.min(2.0, opts.targetDurationSec * (1 - rules.targetHardCutRatio) * 0.24 + 0.55));
  const bodyEnd = Math.max(8, opts.targetDurationSec - outroDur + overlapComp);

  const slots: TimelineSlotPlan[] = [];
  let cursor = 0;
  let lastArcMediaFlipAt = 0;
  let firstDropSeen = false;
  let prevDesiredDur = 0;

  // Build sorted structural anchors strictly from real detected beats/downbeats/strongBeats/drops
  const hasRealBeats = music.analysisSource === 'ffmpeg_triband' && music.beats.length >= 4;
  const anchorBeats = rules.cutOnlyOnStrongBeats
    ? Array.from(new Set([...music.downbeats, ...music.strongBeats, ...music.drops])).sort((a, b) => a - b)
    : Array.from(new Set([...music.beats.map((b) => b.timeSec), ...music.drops])).sort((a, b) => a - b);

  const snapToAnchor = (target: number, minT: number, maxT: number): number => {
    const searchPool = anchorBeats.length > 0 ? anchorBeats : music.beats.map((b) => b.timeSec);
    let best = target;
    let bestD = Infinity;
    for (const a of searchPool) {
      if (a < minT || a > maxT) continue;
      const d = Math.abs(a - target);
      if (d < bestD) {
        bestD = d;
        best = a;
      }
    }
    // If real beats exist and a strong anchor lies slightly outside maxT, snap softly within tolerance
    if (hasRealBeats && bestD === Infinity && searchPool.length > 0) {
      for (const a of searchPool) {
        if (a < minT - 0.1 || a > maxT + 0.18) continue;
        const d = Math.abs(a - target);
        if (d < bestD) {
          bestD = d;
          best = a;
        }
      }
    }
    return Number(clamp(best, minT, Math.max(minT, maxT)).toFixed(3));
  };

  let segIdx = 0;
  while (cursor < bodyEnd - 0.32 && slots.length < 56) {
    const frac = cursor / Math.max(1, bodyEnd);
    const moment = describeMusicalMoment(music, cursor);
    const sec = moment.section || music.sections[music.sections.length - 1];
    const isOpening = slots.length === 0;
    const isInsidePause = music.pauses.some((p) => cursor >= p.startSec - 0.1 && cursor <= p.endSec);

    // Style-specific dramatic black title breather on Trailer / Character Showcase / Cinematic AMV
    const wantsBlackIntertitle =
      !isOpening &&
      slots.length >= 2 &&
      (plan.styleId === 'anime_trailer' ||
        plan.styleId === 'character_showcase' ||
        plan.styleId === 'aggressive_character_showcase' ||
        (plan.styleId === 'cinematic_amv' && opts.targetDurationSec >= 22)) &&
      sec.kind === 'breakdown' &&
      !slots.some((s) => s.isBlackCard) &&
      bodyEnd - cursor > 4.0;

    if (wantsBlackIntertitle) {
      const cardDur = Number(clamp(plan.styleId === 'anime_trailer' ? 1.15 : 0.85, 0.7, 1.35).toFixed(2));
      slots.push({
        startSec: Number(cursor.toFixed(3)),
        endSec: Number((cursor + cardDur).toFixed(3)),
        durSec: cardDur,
        phase: 'breather',
        narrativeAct: frac >= 0.62 ? 'MAIN' : 'BUILD_UP',
        sectionKind: sec.kind,
        musicalRef: `${sec.kind}:pause`,
        targetIntensity: 0.1,
        preferredShots: ['wide'],
        isDropHit: false,
        isPauseHold: true,
        isBlackCard: true,
        startsNewArc: true,
        purpose: 'intentional dramatic intertitle pause before act shift',
      });
      cursor += cardDur;
      lastArcMediaFlipAt = cursor;
      prevDesiredDur = cardDur;
      segIdx++;
      continue;
    }

    // Check upcoming drop for intentional pre-drop / pre-climax breathing room
    const upcomingDrop = music.drops.find((d) => d > cursor + 0.35 && d - cursor <= 1.65);
    const isPreClimaxBreath =
      !isOpening &&
      frac >= 0.62 &&
      frac <= 0.74 &&
      !slots.some((s) => s.narrativeAct === 'MAIN' && s.isPauseHold) &&
      rules.pauseWeight >= 0.25;

    // Organic, non-mechanical duration shaping guided by 6-act arc & musical impacts
    let desiredDur = rules.targetAvgDurSec;
    if (isOpening) {
      desiredDur = clamp(rules.targetAvgDurSec * 1.65, Math.max(1.1, rules.minClipDurSec), rules.maxClipDurSec);
    } else if (isInsidePause || isPreClimaxBreath) {
      desiredDur = clamp(rules.maxClipDurSec * 0.85, 1.12, rules.maxClipDurSec);
    } else if (upcomingDrop && upcomingDrop - cursor >= 0.65 && upcomingDrop - cursor <= 1.55) {
      // Hold slightly longer right before a drop to amplify release tension
      desiredDur = clamp(upcomingDrop - cursor, rules.minClipDurSec, rules.maxClipDurSec);
    } else if (plan.styleId === 'aggressive_character_showcase') {
      // Hybrid showcase pacing: crisp 1.0–1.9s cinematic hero holds alternating with 0.5–0.75s action volleys!
      const isHeroBeat = segIdx % 4 === 1 || (isPreClimaxBreath && segIdx % 2 === 0);
      desiredDur = isHeroBeat
        ? clamp(1.18 + (segIdx % 3) * 0.24, 1.02, 1.92)
        : clamp(0.54 + (segIdx % 3) * 0.09, 0.48, 0.76);
    } else if (frac >= 0.74 || sec.kind === 'climax') {
      // Climax mixes tight impact cuts with occasional hero holds (avoid robotic strobe!)
      const mult = segIdx % 3 === 2 ? 1.12 : 0.6;
      const base = plan.styleId === 'emotional' || plan.styleId === 'storytelling' ? 0.86 : mult;
      desiredDur = clamp(rules.targetAvgDurSec * base, rules.minClipDurSec, rules.maxClipDurSec);
    } else if (sec.kind === 'drop') {
      const mult = segIdx % 4 === 0 ? 0.86 : segIdx % 4 === 2 ? 1.18 : 0.62;
      desiredDur = clamp(rules.targetAvgDurSec * mult, rules.minClipDurSec, rules.maxClipDurSec);
    } else if (sec.kind === 'build' || frac < 0.34) {
      // Progressive tightening through BUILD_UP toward FIRST_IMPACT
      const buildProg = clamp(frac / 0.34, 0, 1);
      desiredDur = clamp(rules.targetAvgDurSec * (1.42 - buildProg * 0.56), rules.minClipDurSec, rules.maxClipDurSec);
    } else if (sec.kind === 'breakdown' || sec.kind === 'intro' || sec.kind === 'outro') {
      desiredDur = clamp(rules.targetAvgDurSec * (1.35 + rules.pauseWeight * 0.35), Math.max(0.85, rules.minClipDurSec), rules.maxClipDurSec);
    } else {
      // Organic golden-ratio-inspired swing contrasting short/long holds (no fixed uniform 4-step!)
      const wave = Math.sin(segIdx * 1.9 + frac * 4.2) * 0.32 + Math.cos(segIdx * 0.83) * 0.18;
      desiredDur = clamp(rules.targetAvgDurSec * (1.02 + wave), rules.minClipDurSec, rules.maxClipDurSec);
    }
    // Avoid two near-identical consecutive target durations (breaks mechanical feel!)
    if (!isOpening && Math.abs(desiredDur - prevDesiredDur) < 0.14) {
      desiredDur = clamp(desiredDur * (desiredDur > rules.targetAvgDurSec ? 0.72 : 1.32), rules.minClipDurSec, rules.maxClipDurSec);
    }
    prevDesiredDur = desiredDur;

    // Snap endpoint to an upcoming musical anchor when safe
    const minEnd = cursor + Math.max(rules.minClipDurSec, 0.28);
    const maxEnd = Math.min(bodyEnd, cursor + Math.min(rules.maxClipDurSec, desiredDur + 0.45));
    let endSec = snapToAnchor(cursor + desiredDur, minEnd, maxEnd);
    if (bodyEnd - endSec < 0.45) endSec = bodyEnd;
    const durSec = Number((endSec - cursor).toFixed(3));
    if (durSec < 0.26) break;

    const isDropHit = music.drops.some((d) => Math.abs(d - cursor) <= 0.42);
    const isFirstDrop = isDropHit && !firstDropSeen;
    if (isDropHit) firstDropSeen = true;

    const rawPhase = isDropHit ? 'drop' : phaseForSection(sec, isOpening, frac);
    const narrativeAct = assignNarrativeAct(frac, rawPhase, isFirstDrop, isInsidePause || isPreClimaxBreath);
    const phase: EditPhase =
      narrativeAct === 'OPENING'
        ? 'opening'
        : narrativeAct === 'FIRST_IMPACT'
          ? 'drop'
          : narrativeAct === 'CLIMAX'
            ? 'climax'
            : isPreClimaxBreath
              ? 'dialogue'
              : rawPhase;

    // Deliberately ramp targetIntensity upward across the 6 acts so climax peaks cleanly!
    const actIntensityBase =
      narrativeAct === 'OPENING'
        ? 0.26
        : narrativeAct === 'BUILD_UP'
          ? 0.42 + frac * 0.45
          : narrativeAct === 'FIRST_IMPACT'
            ? 0.84
            : narrativeAct === 'CLIMAX'
              ? 0.94
              : isPreClimaxBreath
                ? 0.28
                : 0.58;
    const targetIntensity = clamp(actIntensityBase * 0.72 + sec.avgEnergy * 0.28, 0.14, 1.0);

    // Deliberately rotate shot types across consecutive slots for rich cinematic shot grammar
    const shotGrammar: ShotType[][] = [
      ['wide', 'medium'],
      ['closeup', 'reaction'],
      ['medium', 'action'],
      ['action', 'closeup'],
      ['reaction', 'wide'],
    ];
    const preferredShots: ShotType[] =
      narrativeAct === 'OPENING'
        ? ['wide', 'medium']
        : isPreClimaxBreath || isInsidePause
          ? ['reaction', 'closeup', 'wide']
          : narrativeAct === 'FIRST_IMPACT' || narrativeAct === 'CLIMAX'
            ? segIdx % 2 === 0
              ? ['action', 'closeup']
              : ['closeup', 'action']
            : shotGrammar[segIdx % shotGrammar.length];

    const startsNewArc =
      isOpening ||
      isFirstDrop ||
      (opts.hasMultipleVideos && cursor - lastArcMediaFlipAt >= (plan.styleId === 'aggressive' || plan.styleId === 'phonk' ? 2.8 : 4.2));
    if (startsNewArc) lastArcMediaFlipAt = cursor;

    const purpose =
      narrativeAct === 'OPENING'
        ? 'establish world, tone & subject'
        : narrativeAct === 'BUILD_UP'
          ? 'escalate anticipation toward first impact'
          : narrativeAct === 'FIRST_IMPACT'
            ? 'deliver first musical drop payoff'
            : narrativeAct === 'CLIMAX'
              ? 'unleash peak climax hero shots'
              : isPreClimaxBreath || isInsidePause
                ? 'intentional breathing hold before release'
                : 'advance visual sequence with varied framing';

    slots.push({
      startSec: Number(cursor.toFixed(3)),
      endSec: Number(endSec.toFixed(3)),
      durSec,
      phase,
      narrativeAct,
      sectionKind: sec.kind,
      musicalRef: moment.label,
      targetIntensity: Number(targetIntensity.toFixed(2)),
      preferredShots,
      isDropHit,
      isPauseHold: isInsidePause || isPreClimaxBreath || phase === 'dialogue',
      isBlackCard: false,
      startsNewArc,
      purpose,
    });

    cursor = endSec;
    segIdx++;
  }

  return slots;
}

/**
 * Multi-factor Intelligent Clip Selector:
 * Evaluates theme/character relevance, visual quality, action intensity vs music energy,
 * character visibility, shot composition, motion direction compatibility, color continuity,
 * anti-repetition penalty, and avoids cutting mid-action by centering impacts on `actionPeakOffset`.
 */
export function selectClipsIntelligently(opts: {
  slots: TimelineSlotPlan[];
  scenes: SceneRecord[];
  plan: CreativeDirectionPlan;
  brief?: string;
  outroMediaId: string;
  outroDurSec?: number;
  mediaDurations?: Map<string, number>;
}): { clips: ClipItem[]; sceneById: Map<string, SceneRecord> } {
  const usable = opts.scenes.filter((s) => s.usable);
  const pool = usable.length > 0 ? usable : opts.scenes;
  const sceneById = new Map(opts.scenes.map((s) => [s.shotId, s]));

  const briefTokens = (opts.brief || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 3);

  const uniqueMediaIds = Array.from(new Set(pool.map((s) => s.mediaId)));
  const useCounts = new Map<string, number>();
  const mediaUseCounts = new Map<string, number>();
  const usedWindowsByMedia = new Map<string, Array<{ start: number; end: number }>>();
  const usedHashes: Array<{ dhash: string; headDhash?: string; tailDhash?: string; shotId: string }> = [];
  const usedMotifCounts = new Map<string, number>();
  const usedActionSigCounts = new Map<string, number>();

  // Reserve the top ~20% highest-intensity/suitability hero shots exclusively for CLIMAX & FIRST_IMPACT
  // so strongest shots are NEVER spent early in OPENING / BUILD_UP / MAIN!
  const climaxRankScore = (s: SceneRecord) => s.actionIntensity * 0.62 + (s.editingSuitability ?? s.qualityScore) * 0.38;
  const heroSorted = [...pool].sort((a, b) => climaxRankScore(b) - climaxRankScore(a));
  const reserveCount = Math.max(0, Math.min(Math.floor(pool.length * 0.22), 10));
  const reservedHeroShotIds = new Set(heroSorted.slice(0, reserveCount).map((s) => s.shotId));

  const selectedScenes: Array<SceneRecord | null> = new Array(opts.slots.length).fill(null);

  // Helper: score a scene for slot i considering 6-act climax reservation, boundary tail->head compatibility,
  // framing variation, action-signature diversity, and global perceptual duplicates
  const scoreCandidate = (
    s: SceneRecord,
    slotIdx: number,
    prevScene: SceneRecord | null,
    nextScene: SceneRecord | null,
    currentArcMediaId: string,
    ignoreSelfShotId?: string
  ): number => {
    const slot = opts.slots[slotIdx];
    const uses = (useCounts.get(s.shotId) || 0) - (ignoreSelfShotId === s.shotId ? 1 : 0);
    const prevWindows = usedWindowsByMedia.get(s.mediaId) || [];
    const overlapsUsed = prevWindows.some(
      (w) =>
        !(ignoreSelfShotId === s.shotId && Math.abs(w.start - s.start) < 0.05) &&
        Math.min(w.end, s.end) - Math.max(w.start, s.start) >= 0.16
    );
    const isBackToBackDup =
      prevScene !== null &&
      prevScene.mediaId === s.mediaId &&
      Math.abs(prevScene.start - s.start) < 0.85 &&
      ignoreSelfShotId !== s.shotId;
    const isNextDup =
      nextScene !== null &&
      nextScene.mediaId === s.mediaId &&
      Math.abs(nextScene.start - s.start) < 0.85;

    const desiredChapter: SceneRecord['chapter'] =
      slotIdx / Math.max(1, opts.slots.length) < 0.3
        ? 'early'
        : slotIdx / Math.max(1, opts.slots.length) < 0.7
          ? 'mid'
          : 'late';

    let score = 0;

    // 1) Visual quality & editing suitability (penalize hot white-flash peaks!)
    const flashPenalty = (s.peakLuma ?? s.brightness) > 205 ? 1.4 : 0;
    score += s.qualityScore * 1.9 + (s.editingSuitability ?? s.qualityScore) * 0.9 - flashPenalty;

    // 2) Theme, character, description & semantic action/emotion tag relevance
    if (briefTokens.length > 0) {
      const hay = `${s.mediaName} ${s.characterTags.join(' ')} ${s.tags.join(' ')} ${s.description || ''}`.toLowerCase();
      const hits = briefTokens.filter((tok) => hay.includes(tok)).length;
      score += Math.min(1.6, hits * 0.62);
    }

    // 3) 6-Act Climax Hero Shot Reservation!
    const isPeakAct = slot.narrativeAct === 'CLIMAX' || slot.narrativeAct === 'FIRST_IMPACT';
    if (reservedHeroShotIds.has(s.shotId)) {
      if (isPeakAct) score += 2.4; // reward deploying hero shots at climax / first impact
      else if (slot.narrativeAct === 'OPENING' || slot.narrativeAct === 'BUILD_UP') score -= 3.1; // protect from spending early!
      else score -= 1.25;
    }

    // 4) Action intensity matched to musical act target
    const intensityDelta = Math.abs(s.actionIntensity - slot.targetIntensity);
    score += (1 - intensityDelta) * 1.75;
    if (slot.isDropHit && (s.actionClass === 'energy_burst' || s.actionClass === 'combat' || s.actionClass === 'reveal')) {
      score += 0.65;
    }
    if (slot.isPauseHold && (s.actionClass === 'dialogue' || s.actionClass === 'static' || s.emotionClass === 'calm' || s.emotionClass === 'mysterious')) {
      score += 0.55;
    }

    // 5) Character / face visibility priority
    if (
      s.faceVisible &&
      (opts.plan.styleId === 'character_showcase' ||
        opts.plan.styleId === 'aggressive_character_showcase' ||
        opts.plan.styleId === 'emotional' ||
        slot.phase === 'dialogue' ||
        slot.phase === 'character' ||
        slot.narrativeAct === 'OPENING')
    ) {
      score += 0.72;
    }

    // 6) Shot type & intentional framing variation
    const shotRank = slot.preferredShots.indexOf(s.shotType);
    if (shotRank === 0) score += 0.8;
    else if (shotRank > 0) score += 0.42;

    // 7) Narrative chapter progression
    const chapterWeight =
      opts.plan.styleId === 'storytelling' || opts.plan.styleId === 'anime_trailer' ? 1.0 : 0.42;
    if (s.chapter === desiredChapter) score += chapterWeight;

    // 8) Arc continuity + multi-source balance
    if (uniqueMediaIds.length > 1) {
      if (currentArcMediaId && s.mediaId === currentArcMediaId) score += 0.44;
      const minUse = Math.min(...uniqueMediaIds.map((id) => mediaUseCounts.get(id) || 0));
      score -= ((mediaUseCounts.get(s.mediaId) || 0) - minUse) * 0.25;
    }

    // 9) Real BOUNDARY-FRAME (tail -> head) bidirectional compatibility + framing variety!
    const scoreBoundaryPair = (outSc: SceneRecord, inSc: SceneRecord, sameMediaBonus: boolean) => {
      const compat = computeAdjacentCompatibility(outSc, inSc, {
        sameMedia: outSc.mediaId === inSc.mediaId,
        isDrop: slot.isDropHit,
        isCalm: slot.isPauseHold,
      });
      score += (compat.total - 0.55) * 2.4;
      if (sameMediaBonus && outSc.mediaId === inSc.mediaId && inSc.start > outSc.start && inSc.start - outSc.start <= 7.0) {
        score += 0.35;
      }
      // Explicitly penalize consecutive identical framingClass + close subject position
      const fA = outSc.framingClass || outSc.shotType;
      const fB = inSc.framingClass || inSc.shotType;
      const pA = outSc.tailSubjectPos || outSc.subjectPosition;
      const pB = inSc.headSubjectPos || inSc.subjectPosition;
      if (fA === fB && Math.hypot(pA.x - pB.x, pA.y - pB.y) < 0.14) {
        score -= 2.2;
      } else if (fA !== fB) {
        score += 0.52;
      }
    };
    if (prevScene) scoreBoundaryPair(prevScene, s, true);
    if (nextScene) scoreBoundaryPair(s, nextScene, false);

    // 10) Sufficient duration strictly inside scene bounds
    if (s.duration >= slot.durSec * 0.95) score += 0.48;
    else if (s.duration < slot.durSec * 0.55) score -= 1.0;

    // 11) GLOBAL visual + action repetition penalties
    if (uses > 0) score -= uses * 3.8;
    if (overlapsUsed) score -= 3.2;
    if (isBackToBackDup || isNextDup) score -= 10.5;
    if (s.motifGroup && (usedMotifCounts.get(s.motifGroup) || 0) >= 1) {
      score -= 1.4;
    }
    if (s.actionSignature) {
      const sigUses = usedActionSigCounts.get(s.actionSignature) || 0;
      if (sigUses >= 2) score -= sigUses * 1.15;
      else if (sigUses === 1) score -= 0.4;
    }
    if (s.dhash && usedHashes.length > 0) {
      let minDist = 64;
      for (const h of usedHashes) {
        if (ignoreSelfShotId && h.shotId === ignoreSelfShotId) continue;
        const dPeak = computeHammingDistanceHex(s.dhash, h.dhash);
        const dHead = s.headDhash && h.headDhash ? computeHammingDistanceHex(s.headDhash, h.headDhash) : 64;
        const dTail = s.tailDhash && h.tailDhash ? computeHammingDistanceHex(s.tailDhash, h.tailDhash) : 64;
        minDist = Math.min(minDist, dPeak, dHead, dTail);
      }
      if (minDist <= 9) score -= 5.2; // near-identical visual frame anywhere in timeline!
      else if (minDist <= 13) score -= 2.4; // visually similar closeup/composition
      else if (minDist >= 22) score += 0.3; // reward strong visual variety
    }

    return score;
  };

  // PASS 1: Forward global-diversity-aware selection
  let prevScene: SceneRecord | null = null;
  let currentArcMediaId = uniqueMediaIds[0] || '';
  const arcMediaBySlot: string[] = new Array(opts.slots.length).fill('');

  for (let i = 0; i < opts.slots.length; i++) {
    const slot = opts.slots[i];
    if (slot.isBlackCard) {
      prevScene = null;
      continue;
    }

    if (slot.startsNewArc && uniqueMediaIds.length > 1) {
      const sortedMedia = [...uniqueMediaIds]
        .filter((id) => id !== currentArcMediaId)
        .sort((a, b) => (mediaUseCounts.get(a) || 0) - (mediaUseCounts.get(b) || 0));
      currentArcMediaId = sortedMedia[0] || currentArcMediaId;
    }
    arcMediaBySlot[i] = currentArcMediaId;

    const scored = pool
      .map((s) => ({ s, score: scoreCandidate(s, i, prevScene, null, currentArcMediaId) }))
      .sort((a, b) => b.score - a.score);

    const chosen = scored[0].s;
    selectedScenes[i] = chosen;
    useCounts.set(chosen.shotId, (useCounts.get(chosen.shotId) || 0) + 1);
    mediaUseCounts.set(chosen.mediaId, (mediaUseCounts.get(chosen.mediaId) || 0) + 1);
    const wList = usedWindowsByMedia.get(chosen.mediaId) || [];
    wList.push({ start: chosen.start, end: chosen.end });
    usedWindowsByMedia.set(chosen.mediaId, wList);
    if (chosen.dhash) {
      usedHashes.push({
        dhash: chosen.dhash,
        headDhash: chosen.headDhash,
        tailDhash: chosen.tailDhash,
        shotId: chosen.shotId,
      });
    }
    if (chosen.motifGroup) usedMotifCounts.set(chosen.motifGroup, (usedMotifCounts.get(chosen.motifGroup) || 0) + 1);
    if (chosen.actionSignature) usedActionSigCounts.set(chosen.actionSignature, (usedActionSigCounts.get(chosen.actionSignature) || 0) + 1);
    prevScene = chosen;
  }

  // PASS 2: Bidirectional (prev, cur, next) local refinement pass — swaps suboptimal clips
  // with unused visually distinct candidates when doing so improves triplet continuity!
  const unusedPool = pool.filter((s) => !useCounts.get(s.shotId));
  if (unusedPool.length >= 2) {
    for (let i = 1; i < opts.slots.length - 1; i++) {
      const cur = selectedScenes[i];
      if (!cur || opts.slots[i].isBlackCard) continue;
      const pSc = selectedScenes[i - 1];
      const nSc = selectedScenes[i + 1];
      const curScore = scoreCandidate(cur, i, pSc, nSc, arcMediaBySlot[i], cur.shotId);

      let bestAlt: SceneRecord | null = null;
      let bestAltScore = curScore + 0.5;
      for (const cand of unusedPool) {
        if ((useCounts.get(cand.shotId) || 0) > 0) continue;
        const sc = scoreCandidate(cand, i, pSc, nSc, arcMediaBySlot[i], cur.shotId);
        if (sc > bestAltScore) {
          bestAltScore = sc;
          bestAlt = cand;
        }
      }
      if (bestAlt) {
        useCounts.set(cur.shotId, Math.max(0, (useCounts.get(cur.shotId) || 1) - 1));
        useCounts.set(bestAlt.shotId, 1);
        const hIdx = usedHashes.findIndex((h) => h.shotId === cur.shotId);
        if (hIdx >= 0) usedHashes.splice(hIdx, 1);
        if (bestAlt.dhash) {
          usedHashes.push({
            dhash: bestAlt.dhash,
            headDhash: bestAlt.headDhash,
            tailDhash: bestAlt.tailDhash,
            shotId: bestAlt.shotId,
          });
        }
        if (cur.actionSignature) {
          usedActionSigCounts.set(cur.actionSignature, Math.max(0, (usedActionSigCounts.get(cur.actionSignature) || 1) - 1));
        }
        if (bestAlt.actionSignature) {
          usedActionSigCounts.set(bestAlt.actionSignature, (usedActionSigCounts.get(bestAlt.actionSignature) || 0) + 1);
        }
        const curW = usedWindowsByMedia.get(cur.mediaId);
        if (curW) {
          const wi = curW.findIndex((w) => Math.abs(w.start - cur.start) < 0.05);
          if (wi >= 0) curW.splice(wi, 1);
        }
        const newW = usedWindowsByMedia.get(bestAlt.mediaId) || [];
        newW.push({ start: bestAlt.start, end: bestAlt.end });
        usedWindowsByMedia.set(bestAlt.mediaId, newW);
        selectedScenes[i] = bestAlt;
      }
    }
  }

  // Materialize strictly bounds-validated ClipItem[]
  const clips: ClipItem[] = [];
  prevScene = null;
  for (let i = 0; i < opts.slots.length; i++) {
    const slot = opts.slots[i];
    if (slot.isBlackCard) {
      clips.push({
        id: `intel_card_${i}_${crypto.randomBytes(2).toString('hex')}`,
        mediaId: opts.outroMediaId,
        shotId: `card_${i + 1}`,
        shotType: 'wide',
        phase: 'breather',
        beatTime: slot.startSec,
        label: 'Black Intertitle',
        sourceStart: 0,
        sourceEnd: slot.durSec,
        speed: 1,
        velocityCurve: 'flat',
        transitionIn: 'cut',
        transitionDuration: 0.08,
        shake: 0,
        cutInZoom: 1,
        brightnessLift: 0,
        blackCard: true,
        muted: true,
        volume: 0,
        editingPurpose: slot.purpose,
        musicalRef: slot.musicalRef,
        boundaryValidated: true,
      });
      prevScene = null;
      continue;
    }

    const chosen = selectedScenes[i] || pool[i % pool.length];
    const reqSpeed = slot.isPauseHold
      ? 0.92
      : slot.isDropHit || slot.phase === 'climax'
        ? opts.plan.styleId === 'velocity'
          ? 0.88
          : 0.96
        : slot.durSec < 0.45
          ? 1.12
          : 1.0;

    const mediaDur = opts.mediaDurations?.get(chosen.mediaId) || Math.max(chosen.end, 1.0);
    const validated = validateSourceRange({
      requestedTimelineDuration: slot.durSec,
      requestedSpeed: reqSpeed,
      scene: chosen,
      mediaDuration: mediaDur,
      minSpeed: 0.52,
      maxSpeed: 2.0,
      centerOnPeak: true,
    });

    const motionNote = prevScene
      ? `dirΔ=${Math.round(angleDiffDeg(prevScene.motionDirectionDeg, chosen.motionDirectionDeg))}° lumaΔ=${Math.round(Math.abs(prevScene.brightness - chosen.brightness))} cam=${prevScene.cameraMotion}->${chosen.cameraMotion}`
      : `opener cam=${chosen.cameraMotion} peak@${Math.round(chosen.actionPeakOffset * 100)}%`;

    clips.push({
      id: `intel_${opts.plan.styleId}_${i}_${crypto.randomBytes(2).toString('hex')}`,
      mediaId: chosen.mediaId,
      shotId: chosen.shotId,
      shotType: chosen.shotType,
      phase: slot.phase,
      beatTime: slot.startSec,
      label: slot.isDropHit
        ? 'Drop Hit'
        : slot.isPauseHold
          ? 'Breather Hold'
          : slot.phase === 'climax'
            ? 'Climax Peak'
            : `${chosen.shotType} ${chosen.cameraMotion}`.slice(0, 32),
      sourceStart: validated.sourceStart,
      sourceEnd: validated.sourceEnd,
      speed: validated.speed,
      velocityCurve: 'flat',
      transitionIn: 'cut',
      transitionDuration: 0.08,
      shake: 0,
      cutInZoom: 1,
      cutoutMode: 'none',
      nodes: [],
      brightnessLift: chosen.brightnessLift,
      blackCard: false,
      muted: true,
      volume: 0,
      editingPurpose: slot.purpose,
      musicalRef: slot.musicalRef,
      motionMatchNote: motionNote,
      boundaryValidated: validated.valid,
      narrativeAct: slot.narrativeAct,
      transitionTier: 'hard_cut',
    });

    prevScene = chosen;
  }

  // Integrated Outro: bridge the final footage shot via slow-down + palette-matched fade resolve!
  const lastFootage = [...clips].reverse().find((c) => !c.blackCard);
  const lastScene = lastFootage?.shotId ? sceneById.get(lastFootage.shotId) : undefined;
  if (lastFootage) {
    lastFootage.velocityCurve = 'ramp_down';
    lastFootage.speed = Number(clamp(lastFootage.speed * 0.88, 0.58, 1.0).toFixed(2));
  }
  const outroDur = opts.outroDurSec ?? (opts.plan.styleId === 'emotional' || opts.plan.styleId === 'storytelling' ? 2.6 : 2.3);
  const lastEnd = opts.slots[opts.slots.length - 1]?.endSec ?? 20;
  clips.push({
    id: `intel_outro_${crypto.randomBytes(2).toString('hex')}`,
    mediaId: opts.outroMediaId,
    shotId: 'outro_card',
    shotType: 'wide',
    phase: 'outro',
    narrativeAct: 'ENDING',
    beatTime: lastEnd,
    label: 'Outro Card',
    sourceStart: 0,
    sourceEnd: outroDur,
    speed: 1,
    velocityCurve: 'flat',
    transitionIn: 'fade',
    transitionDuration: 0.62,
    transitionTier: 'dissolve',
    transitionReason: 'integrated fade resolve synced to final musical phrase',
    outroAccentHex: lastScene?.dominantColorHex || '#EF4444',
    outroRevealMode: 'fade_resolve',
    shake: 0,
    cutInZoom: 1,
    brightnessLift: 0,
    blackCard: true,
    muted: true,
    volume: 0,
    editingPurpose: 'integrated palette-matched ending resolve',
    musicalRef: 'outro',
  });

  return { clips, sceneById };
}

function chooseDirectionalWhip(dirDeg: number, allowed: TransitionKind[]): TransitionKind | null {
  const candidates: TransitionKind[] =
    dirDeg >= 45 && dirDeg < 135
      ? ['whip_down', 'whip_up', 'whip_right']
      : dirDeg >= 135 && dirDeg < 225
        ? ['whip_left', 'whip_right']
        : dirDeg >= 225 && dirDeg < 315
          ? ['whip_up', 'whip_down', 'whip_left']
          : ['whip_right', 'whip_left'];
  return candidates.find((c) => allowed.includes(c)) || null;
}

/**
 * Transition Intelligence:
 * Examines BOTH adjacent clips (motion direction, camera motion, subject position,
 * dominant color compatibility, brightness jump, musical timing, emotional continuity)
 * and prefers CLEAN HARD CUTS when motion flows or style demands restraint.
 */
export function applyIntelligentTransitions(opts: {
  clips: ClipItem[];
  sceneById: Map<string, SceneRecord>;
  plan: CreativeDirectionPlan;
  music?: MusicTimeline;
  fps?: number;
  accentHex?: string;
}): { clips: ClipItem[]; aiTransitionCount: number } {
  const fps = opts.fps === 60 ? 60 : 30;
  const rules = opts.plan.rules;
  const allowed = rules.allowedTransitions;
  const accentHex = opts.accentHex || '#EF4444';

  const clips = opts.clips.map((c) => ({ ...c }));
  const timings = computeTimelineTimings(clips, fps).items;
  const totalNonCard = clips.filter((c) => !c.blackCard).length;
  const targetNonCutBudget = Math.max(2, Math.round(totalNonCard * (1 - rules.targetHardCutRatio)));
  const isAggStyle = opts.plan.styleId === 'aggressive_character_showcase';
  const maxBlurBudget = Math.max(isAggStyle ? 4 : 1, Math.floor(totalNonCard * (isAggStyle ? 0.24 : 0.12)));
  const maxFlashBudget = Math.max(1, Math.floor(totalNonCard * 0.08));
  const maxAiTr = Math.max(1, Math.min(isAggStyle ? 7 : 5, Math.round(totalNonCard * rules.aiTransitionBudgetRatio)));

  // Score every junction using OUTGOING TAIL -> INCOMING HEAD boundary continuity
  // and the strict 7-tier transition hierarchy (hard_cut -> match_cut -> directional -> speed_based -> mask -> dissolve -> stylized).
  const junctionScores: Array<{
    idx: number;
    score: number;
    kind: TransitionKind;
    tier: NonNullable<ClipItem['transitionTier']>;
    compatTotal: number;
    blueprint: TransitionBlueprintId | null;
    reason: string;
    dirDeg: number;
  }> = [];

  for (let i = 1; i < clips.length; i++) {
    const prev = clips[i - 1];
    const cur = clips[i];
    if (cur.phase === 'outro') {
      cur.transitionIn = 'fade';
      cur.transitionDuration = 0.62;
      cur.transitionTier = 'dissolve';
      cur.transitionReason = 'integrated musical-phrase fade resolve';
      const lastSc = prev.shotId ? opts.sceneById.get(prev.shotId) : undefined;
      cur.outroAccentHex = lastSc?.dominantColorHex || accentHex;
      cur.outroRevealMode = 'fade_resolve';
      continue;
    }
    if (cur.blackCard || prev.blackCard) {
      cur.transitionIn = 'cut';
      cur.transitionDuration = 0.08;
      cur.transitionTier = 'hard_cut';
      continue;
    }

    const sa = prev.shotId ? opts.sceneById.get(prev.shotId) : undefined;
    const sb = cur.shotId ? opts.sceneById.get(cur.shotId) : undefined;
    const moment = describeMusicalMoment(opts.music, timings[i]?.start || 0);
    const sameMedia = prev.mediaId === cur.mediaId;
    const isActShift = Boolean(prev.narrativeAct && cur.narrativeAct && prev.narrativeAct !== cur.narrativeAct);
    const isClimaxPeak = cur.phase === 'climax' || cur.narrativeAct === 'CLIMAX';
    const isCalm = cur.phase === 'dialogue' || opts.plan.styleId === 'emotional' || opts.plan.styleId === 'storytelling';
    const minDur = Math.min(timings[i - 1]?.duration || 0.5, timings[i]?.duration || 0.5);

    const compat = computeAdjacentCompatibility(sa, sb, {
      isDrop: moment.isDrop || cur.phase === 'drop',
      isClimaxPeak,
      isActShift,
      isCalm,
      sameMedia,
    });
    cur.adjacentCompatibility = compat.total;
    cur.transitionTier = compat.recommendedTier;
    cur.transitionReason = compat.reason;

    // Default to clean hard cut or match cut — EXCEPT aggressive_character_showcase intentionally promotes
    // strong energy shifts / cross-character reveals into choreographed motion transitions!
    const isAggShowcase = opts.plan.styleId === 'aggressive_character_showcase';
    const earnsShowcaseChoreography =
      isAggShowcase &&
      minDur >= 0.44 &&
      (moment.isDrop ||
        cur.phase === 'drop' ||
        cur.phase === 'climax' ||
        cur.phase === 'hero' ||
        !sameMedia ||
        isActShift ||
        (sb?.actionIntensity ?? 0) >= 0.62);

    if (!earnsShowcaseChoreography && (compat.recommendedTier === 'hard_cut' || compat.recommendedTier === 'match_cut' || minDur < 0.42)) {
      cur.transitionIn = 'cut';
      cur.transitionDuration = 0.08;
      continue;
    }

    let chosenKind: TransitionKind =
      isClimaxPeak && !isCalm && isActShift && (sb?.actionIntensity ?? 0) >= 0.72 && allowed.includes('manga_split')
        ? 'manga_split'
        : pickSafeTransitionForTier(compat.recommendedTier, sa, allowed, false);

    if (isAggShowcase && chosenKind === 'cut') {
      const showcaseRotation: TransitionKind[] = !sameMedia
        ? ['iris_portal', 'whip_left', 'ghost_dissolve', 'whip_right']
        : cur.phase === 'drop' || cur.phase === 'climax'
          ? ['zoom_punch', 'manga_split', 'glitch', 'depth_push_3d', 'exposure_flash']
          : ['whip_right', 'zoom_punch', 'whip_left', 'ghost_dissolve'];
      chosenKind =
        showcaseRotation.find((k) => allowed.includes(k) && k !== prev.transitionIn) ||
        showcaseRotation.find((k) => allowed.includes(k)) ||
        'cut';
    }
    if (chosenKind === 'cut') continue;

    let score = 0;
    let blueprint: TransitionBlueprintId | null = null;
    if (chosenKind === 'manga_split') {
      score += 92;
    } else if (moment.isDrop || cur.phase === 'drop') {
      score += 96;
      blueprint = rules.preferredBlueprints[0] || 'cinematic_zoom_overlay';
    } else if (isClimaxPeak && (compat.recommendedTier === 'stylized' || chosenKind === 'glitch' || chosenKind === 'exposure_flash')) {
      score += 88;
      blueprint = rules.preferredBlueprints.includes('warp_impact') ? 'warp_impact' : 'cinematic_zoom_overlay';
    } else if (chosenKind === 'iris_portal' || (compat.recommendedTier === 'mask' && isActShift)) {
      score += 78;
      blueprint = 'eye_match';
    } else if (chosenKind === 'ghost_dissolve') {
      score += 74;
      blueprint = 'double_exposure_flow';
    } else if (chosenKind === 'zoom_punch' || chosenKind === 'depth_push_3d' || compat.recommendedTier === 'speed_based') {
      score += 68 + compat.total * 18;
      blueprint = 'cinematic_zoom_overlay';
    } else if (chosenKind === 'whip_left' || chosenKind === 'whip_right' || (compat.recommendedTier === 'directional' && sa && sa.motionEnergy >= 0.32)) {
      score += 64 + compat.motionDirScore * 20;
      blueprint = isAggShowcase ? 'rotational_impact' : null;
    } else if (compat.recommendedTier === 'dissolve' && isCalm && isActShift && minDur >= 0.95) {
      score += 54;
    }

    if (score >= 52) {
      junctionScores.push({
        idx: i,
        score,
        kind: chosenKind,
        tier: compat.recommendedTier === 'hard_cut' ? 'directional' : compat.recommendedTier,
        compatTotal: compat.total,
        blueprint,
        reason: isAggShowcase && compat.recommendedTier === 'hard_cut' ? 'showcase beat choreography' : compat.reason,
        dirDeg: sa?.motionDirectionDeg ?? (chosenKind === 'whip_left' ? 180 : 0),
      });
    }
  }

  junctionScores.sort((a, b) => b.score - a.score);

  const usedKinds = new Map<TransitionKind, number>();
  const pickedIndices: number[] = [];
  let blurUsed = 0;
  let flashUsed = 0;
  let aiTransitionCount = 0;

  for (const cand of junctionScores) {
    if (pickedIndices.length >= targetNonCutBudget) break;
    // Enforce breathing room between non-cut transitions (no effect soup!)
    if (pickedIndices.some((p) => Math.abs(p - cand.idx) < 2)) continue;

    // Hard caps on blur and flash transitions!
    if (BLUR_TRANSITION_KINDS.has(cand.kind)) {
      if (blurUsed >= maxBlurBudget) continue;
    }
    if (FLASH_TRANSITION_KINDS.has(cand.kind)) {
      if (flashUsed >= maxFlashBudget) continue;
    }

    const prevCount = usedKinds.get(cand.kind) || 0;
    const kindCap = cand.kind === 'glitch' ? 1 : cand.kind === 'manga_split' ? 2 : 2;
    if (prevCount >= kindCap) {
      const alt = allowed.find(
        (k) =>
          k !== 'cut' &&
          k !== 'glitch' &&
          !SLOW_TRANSITION_KINDS.has(k) &&
          !BLUR_TRANSITION_KINDS.has(k) &&
          !FLASH_TRANSITION_KINDS.has(k) &&
          (usedKinds.get(k) || 0) < 2
      );
      if (alt) cand.kind = alt;
      else continue;
    }
    const prevTrans = clips[cand.idx - 1]?.transitionIn || 'cut';
    if (prevTrans === cand.kind && cand.kind !== 'cut') continue;
    if (SLOW_TRANSITION_KINDS.has(prevTrans) && SLOW_TRANSITION_KINDS.has(cand.kind)) continue;

    const clip = clips[cand.idx];
    clip.transitionIn = cand.kind;
    clip.transitionTier = cand.tier;
    clip.transitionReason = cand.reason;
    clip.transitionDuration =
      cand.kind === 'impact_bw' || FLASH_TRANSITION_KINDS.has(cand.kind)
        ? 0.09
        : BLUR_TRANSITION_KINDS.has(cand.kind)
          ? 0.18
          : cand.kind === 'light_leak' || cand.kind === 'burn_bloom' || cand.kind === 'ghost_dissolve' || cand.kind === 'fade'
            ? 0.36
            : 0.22;
    clip.motionMatchNote = `${clip.motionMatchNote ? `${clip.motionMatchNote} | ` : ''}tier=${cand.tier}:${cand.reason}`;

    usedKinds.set(cand.kind, (usedKinds.get(cand.kind) || 0) + 1);
    if (BLUR_TRANSITION_KINDS.has(cand.kind)) blurUsed++;
    if (FLASH_TRANSITION_KINDS.has(cand.kind)) flashUsed++;
    pickedIndices.push(cand.idx);

    // Attach real AI Transition Engine blueprint ONLY for highest-impact junctions within strict budget
    if (cand.blueprint && aiTransitionCount < maxAiTr) {
      const prevT = timings[cand.idx - 1];
      const curT = timings[cand.idx];
      if (prevT && curT && Math.min(prevT.duration, curT.duration) >= 0.44) {
        const maxSafeDur = Math.max(0.16, Math.min(0.4, Math.min(prevT.duration, curT.duration) * 0.36));
        const isPeak = clip.phase === 'drop' || clip.phase === 'climax';
        const spec: AITransitionSpec = buildBlueprintTransition(cand.blueprint, {
          id: `aitr_${opts.plan.styleId}_${cand.idx}_${crypto.randomBytes(2).toString('hex')}`,
          duration: Number(clamp(maxSafeDur, 0.16, 0.4).toFixed(3)),
          intensity: opts.plan.transitionIntensity === 'aggressive' ? 0.78 : opts.plan.transitionIntensity === 'restrained' ? 0.5 : 0.66,
          directionDeg: cand.dirDeg,
          beatSyncMode: isPeak ? 'on_beat' : 'through_beat',
          easing: isPeak ? 'velocity_curve' : 'ease_in_out',
          aiReasoning: `${opts.plan.styleName}: ${cand.tier} -> ${cand.blueprint.replace(/_/g, ' ')} (${cand.reason}).`,
        });

        // Restraint: disable unnecessary flash & warp on non-peak junctions
        if (!isPeak) {
          spec.flash.enabled = false;
          spec.warp.enabled = false;
          spec.shake.enabled = false;
        } else if (cand.blueprint === 'character_mask_reveal') {
          spec.edge.enabled = true;
          spec.edge.color = accentHex;
          spec.edge.intensity = 0.52;
          spec.edge.glowRadius = 0.48;
        }

        const sfxMap: Record<TransitionBlueprintId, TransitionSfxKind> = {
          cinematic_zoom_overlay: 'whoosh',
          rotational_impact: 'swish',
          character_mask_reveal: 'riser',
          double_exposure_flow: 'swish',
          warp_impact: 'impact',
          eye_match: 'impact',
          custom: 'whoosh',
        };
        spec.sfx = {
          kind: opts.plan.styleId === 'emotional' ? 'swish' : isPeak ? 'bass_hit' : sfxMap[cand.blueprint],
          volume: opts.plan.styleId === 'emotional' ? 0.3 : isPeak ? 0.66 : 0.46,
          timingOffsetSec: -0.02,
          pitch: isPeak ? 0.92 : 1.0,
        };

        const { spec: qcSpec } = runTransitionQualityControl(spec, prevT.duration, curT.duration);
        qcSpec.blueprintV2 = specToStructuredBlueprint(qcSpec, fps);
        clip.aiTransition = qcSpec;
        clip.transitionDuration = qcSpec.duration;
        aiTransitionCount++;
      }
    }
  }

  return { clips, aiTransitionCount };
}

/**
 * Context-Aware Effects Intelligence with strict restraint:
 * - Motion blur ONLY when scene motionEnergy >= 0.42 + directional transition
 * - Camera shake ONLY on true drop/climax impacts
 * - Chromatic aberration (rgb_split) ONLY on climax peak
 * - Glow bloom sparingly on lighting/hero/climax moments
 * - Keeps subjects crisp and recognizable across the entire timeline!
 */
export function applyContextAwareEffects(opts: {
  clips: ClipItem[];
  plan: CreativeDirectionPlan;
  sceneById?: Map<string, SceneRecord>;
}): ClipItem[] {
  const rules = opts.plan.rules;

  return opts.clips.map((clip, idx) => {
    if (clip.blackCard || clip.phase === 'outro' || clip.phase === 'breather') {
      return { ...clip, shake: 0, cutInZoom: 1, velocityCurve: 'flat', nodes: [] };
    }

    const sc = clip.shotId && opts.sceneById ? opts.sceneById.get(clip.shotId) : undefined;
    const isPeak = clip.phase === 'drop' || clip.phase === 'climax';
    const isCalm = clip.phase === 'dialogue' || opts.plan.styleId === 'emotional' || opts.plan.styleId === 'storytelling';
    const tr = clip.transitionIn;

    // Velocity curve selected by style probability & clip role (preserve ramp_down on ending clip!)
    let velocityCurve: VelocityCurve = clip.velocityCurve || 'flat';
    if (!isCalm && velocityCurve === 'flat') {
      const roll = ((idx * 37) % 100) / 100;
      if (roll < rules.speedRampProbability) {
        if (isPeak && (sc?.duration ?? 1) >= 0.65) velocityCurve = 'impact_ramp';
        else if (clip.phase === 'hero' || clip.phase === 'character') velocityCurve = 'ramp_down';
        else if (opts.plan.styleId === 'velocity') velocityCurve = idx % 2 === 0 ? 'impact_ramp' : 'ramp_up';
      }
    }
    if (isCalm && velocityCurve !== 'ramp_down') velocityCurve = 'flat';

    // Context-gated shake: ONLY on true drop/climax impacts (never routine action!)
    let shake = 0;
    if (!isCalm && isPeak) {
      shake = rules.allowShakeMax * (clip.phase === 'climax' ? 0.78 : 0.62);
    } else if (!isCalm && tr === 'impact_bw') {
      shake = rules.allowShakeMax * 0.48;
    }
    shake = Number(clamp(shake, 0, rules.allowShakeMax).toFixed(2));

    let cutInZoom = 1.0;
    if (!isCalm) {
      if (clip.phase === 'climax') cutInZoom = clamp(1.16, 1.0, rules.allowZoomMax);
      else if (clip.phase === 'drop') cutInZoom = clamp(1.12, 1.0, rules.allowZoomMax);
      else if (tr === 'zoom_punch' || tr === 'depth_push_3d') cutInZoom = clamp(1.1, 1.0, rules.allowZoomMax);
    }
    cutInZoom = Number(clamp(cutInZoom, 1.0, rules.allowZoomMax).toFixed(2));

    // Strictly justified effect nodes — keep subjects clean & recognizable!
    const nodes: EffectNode[] = [];
    const maxAllowed = isPeak ? Math.min(3, Math.max(2, rules.maxEffectsPerClip)) : Math.min(1, rules.maxEffectsPerClip);
    const pushNode = (kind: EffectNodeKind, strength: number) => {
      if (nodes.length >= maxAllowed) return;
      if (nodes.some((n) => n.kind === kind)) return;
      nodes.push({
        id: `fx_${idx}_${kind}`,
        kind,
        enabled: true,
        strength: Number(clamp(strength, 0.2, 0.92).toFixed(2)),
      });
    };

    if (opts.plan.styleId === 'emotional' || opts.plan.styleId === 'storytelling') {
      if (isPeak || sc?.lighting === 'high_key') pushNode('glow_bloom', 0.26);
    } else {
      if (tr === 'impact_bw') pushNode('bw_impact', 0.85);
      else if (tr === 'exposure_flash' && isPeak) pushNode('exposure_bloom', 0.48);
      else if (BLUR_TRANSITION_KINDS.has(tr) && (sc?.motionEnergy ?? 0) >= 0.42) pushNode('directional_blur', 0.46);

      if (clip.phase === 'climax' && (opts.plan.styleId === 'aggressive' || opts.plan.styleId === 'phonk')) {
        pushNode('rgb_split', 0.44);
      }
      if (cutInZoom >= 1.12 && isPeak) pushNode('zoom_kick', 0.48);
      if (shake >= 0.34 && isPeak) pushNode('shake_rot', shake);
      if ((clip.phase === 'hero' || clip.phase === 'climax') && (sc?.lighting === 'high_contrast' || sc?.lighting === 'low_key')) {
        pushNode('glow_bloom', 0.32);
      }
    }

    return {
      ...clip,
      velocityCurve,
      shake,
      cutInZoom,
      keyframes:
        cutInZoom >= 1.12
          ? { scaleStart: cutInZoom, scaleEnd: 1.0, curve: 'ease_out_exp' }
          : undefined,
      nodes,
    };
  });
}
