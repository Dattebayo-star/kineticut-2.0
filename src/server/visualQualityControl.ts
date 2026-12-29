import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { GoogleGenAI } from '@google/genai';
import {
  SLOW_TRANSITION_KINDS,
  computeTimelineTimings,
  type AudioTrack,
  type ClipItem,
  type CreativeDirectionPlan,
  type MusicTimeline,
  type QcIssue,
  type RenderedVideoQcReport,
  type SceneRecord,
  type TransitionKind,
  type VisualInspectionIssue,
} from '../types';
import {
  computeHammingDistanceHex,
  detectGlobalDuplicates,
  validateSourceRange,
} from './editingUtils';

const MODEL_ID = 'gemini-3.5-flash-lite';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function rgbDistance(a: [number, number, number], b: [number, number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function makeIssue(
  partial: Omit<QcIssue, 'id' | 'repaired'>
): QcIssue {
  return {
    id: `qc_${crypto.randomBytes(2).toString('hex')}`,
    repaired: false,
    ...partial,
  };
}

export interface TimelineQcResult {
  clips: ClipItem[];
  audio: AudioTrack;
  issues: QcIssue[];
  repairsApplied: number;
  qualityScore: number; // 0..100
}

/**
 * Inspects a generated timeline for concrete craft & technical defects and applies
 * TARGETED repairs only to offending clips/transitions/effects/audio fades
 * without regenerating the entire edit!
 */
export function runVisualQcAndTargetedRepair(opts: {
  clips: ClipItem[];
  audio: AudioTrack;
  sceneById: Map<string, SceneRecord>;
  scenePool: SceneRecord[];
  plan: CreativeDirectionPlan;
  music?: MusicTimeline;
  fps?: number;
  applyRepairs?: boolean;
}): TimelineQcResult {
  const fps = opts.fps === 60 ? 60 : 30;
  const doRepair = opts.applyRepairs !== false;
  const rules = opts.plan.rules;

  const clips = opts.clips.map((c) => ({
    ...c,
    nodes: c.nodes ? c.nodes.map((n) => ({ ...n })) : undefined,
    aiTransition: c.aiTransition ? { ...c.aiTransition } : undefined,
  }));
  const audio: AudioTrack = { ...opts.audio };
  const issues: QcIssue[] = [];
  let repairsApplied = 0;

  const usablePool = opts.scenePool.filter((s) => s.usable).sort((a, b) => b.qualityScore - a.qualityScore);

  const timings = computeTimelineTimings(clips, fps).items;

  // 1) Poor / unusable clip selection check
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    if (c.blackCard || !c.shotId) continue;
    const sc = opts.sceneById.get(c.shotId);
    if (!sc) continue;
    const isLowQuality = !sc.usable || sc.qualityScore < 0.24 || sc.brightness < 36;
    if (isLowQuality) {
      const issue = makeIssue({
        severity: 'warning',
        code: 'low_quality_clip',
        clipIndex: i,
        message: `Clip #${i + 1} (${sc.shotId}) has low visual quality (score=${sc.qualityScore}, luma=${sc.brightness}).`,
      });
      if (doRepair && usablePool.length > 0) {
        const prev = clips[i - 1];
        const next = clips[i + 1];
        const alt = usablePool.find(
          (cand) =>
            cand.qualityScore >= 0.35 &&
            (!prev || cand.shotId !== prev.shotId) &&
            (!next || cand.shotId !== next.shotId)
        );
        if (alt) {
          const span = Math.max(0.3, c.sourceEnd - c.sourceStart);
          c.mediaId = alt.mediaId;
          c.shotId = alt.shotId;
          c.shotType = alt.shotType;
          c.sourceStart = alt.start;
          c.sourceEnd = Number(Math.min(alt.end, alt.start + Math.min(span, alt.duration)).toFixed(3));
          c.brightnessLift = alt.brightnessLift;
          issue.repaired = true;
          issue.repairAction = `Swapped only clip #${i + 1} to higher-quality ${alt.shotId} (score=${alt.qualityScore}).`;
          repairsApplied++;
        }
      }
      issues.push(issue);
    }
  }

  // 2) GLOBAL timeline-wide duplicate detection (exact, overlap, scene reuse, AND perceptual dHash near-identical frames!)
  const dupReport = detectGlobalDuplicates(clips, opts.sceneById, { dhashThreshold: 9, maxSceneUses: 2 });
  const repairedDupIndices = new Set<number>();
  const usedShotSet = new Set(clips.map((c) => c.shotId).filter((x): x is string => Boolean(x)));
  const activeHashes: string[] = [];
  for (const c of clips) {
    if (c.blackCard) continue;
    const sc = c.shotId ? opts.sceneById.get(c.shotId) : undefined;
    if (sc?.dhash) activeHashes.push(sc.dhash);
  }

  for (const finding of dupReport.findings) {
    if (finding.exempted || repairedDupIndices.has(finding.clipIndex)) continue;
    const i = finding.clipIndex;
    const c = clips[i];
    if (!c || c.blackCard) continue;

    const code = finding.kind === 'near_identical_visual' ? 'visual_near_duplicate' : 'repeated_source';
    const issue = makeIssue({
      severity: finding.kind === 'exact_duplicate' || finding.kind === 'overlapping_segment' ? 'error' : 'warning',
      code,
      clipIndex: i,
      message: finding.detail,
    });

    if (doRepair && usablePool.length > 0) {
      const targetDur = Math.max(0.28, (c.sourceEnd - c.sourceStart) / Math.max(0.4, c.speed || 1));
      const alt = usablePool.find((cand) => {
        if (usedShotSet.has(cand.shotId)) return false;
        const overlapsAny = clips.some(
          (other, oi) =>
            oi !== i &&
            !other.blackCard &&
            other.mediaId === cand.mediaId &&
            Math.min(other.sourceEnd, cand.end) - Math.max(other.sourceStart, cand.start) >= 0.15
        );
        if (overlapsAny) return false;
        if (cand.dhash && activeHashes.length > 0) {
          const minDist = Math.min(...activeHashes.map((h) => computeHammingDistanceHex(cand.dhash, h)));
          if (minDist <= 9) return false;
        }
        return cand.duration >= Math.min(0.45, targetDur * 0.55);
      });

      if (alt) {
        const val = validateSourceRange({
          requestedTimelineDuration: targetDur,
          requestedSpeed: c.speed || 1,
          scene: alt,
          mediaDuration: Math.max(alt.end, 1.0),
          minSpeed: 0.52,
          maxSpeed: 1.9,
          centerOnPeak: true,
        });
        if (val.valid) {
          c.mediaId = alt.mediaId;
          c.shotId = alt.shotId;
          c.shotType = alt.shotType;
          c.sourceStart = val.sourceStart;
          c.sourceEnd = val.sourceEnd;
          c.speed = val.speed;
          c.brightnessLift = alt.brightnessLift;
          c.boundaryValidated = true;
          usedShotSet.add(alt.shotId);
          if (alt.dhash) activeHashes.push(alt.dhash);
          repairedDupIndices.add(i);
          issue.repaired = true;
          issue.repairAction = `Replaced duplicate clip #${i + 1} with globally unused, visually distinct scene ${alt.shotId}.`;
          repairsApplied++;
        }
      }
    }
    issues.push(issue);
  }

  // 2b) Enforce strict source boundaries against analyzed scene records
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    if (c.blackCard || !c.shotId) continue;
    const sc = opts.sceneById.get(c.shotId);
    if (!sc) continue;
    if (c.sourceStart < sc.start - 0.02 || c.sourceEnd > sc.end + 0.02) {
      const targetDur = Math.max(0.28, (c.sourceEnd - c.sourceStart) / Math.max(0.4, c.speed || 1));
      const issue = makeIssue({
        severity: 'error',
        code: 'source_boundary_clamped',
        clipIndex: i,
        message: `Clip #${i + 1} [${c.sourceStart.toFixed(2)}-${c.sourceEnd.toFixed(2)}s] spilled outside scene ${sc.shotId} [${sc.start.toFixed(2)}-${sc.end.toFixed(2)}s].`,
      });
      if (doRepair) {
        const val = validateSourceRange({
          requestedStart: c.sourceStart,
          requestedTimelineDuration: targetDur,
          requestedSpeed: c.speed || 1,
          scene: sc,
          mediaDuration: Math.max(sc.end, c.sourceEnd),
          centerOnPeak: true,
        });
        c.sourceStart = val.sourceStart;
        c.sourceEnd = val.sourceEnd;
        c.speed = val.speed;
        c.boundaryValidated = true;
        issue.repaired = true;
        issue.repairAction = `Clamped clip #${i + 1} strictly inside [${sc.start.toFixed(2)}-${sc.end.toFixed(2)}s] (spd=${val.speed}x).`;
        repairsApplied++;
      }
      issues.push(issue);
    }
  }

  // 3) Transition discipline: slow chains, fast dissolves, blocked transitions & repetition
  let lastNonCutTrans: TransitionKind | null = null;
  let sameTransStreak = 0;
  for (let i = 1; i < clips.length; i++) {
    const prev = clips[i - 1];
    const cur = clips[i];
    if (cur.blackCard && cur.phase === 'outro') continue;

    // Back-to-back slow transitions
    if (SLOW_TRANSITION_KINDS.has(prev.transitionIn) && SLOW_TRANSITION_KINDS.has(cur.transitionIn)) {
      const issue = makeIssue({
        severity: 'error',
        code: 'slow_transition_chain',
        clipIndex: i,
        message: `Clips #${i} and #${i + 1} chain slow transitions (${prev.transitionIn} -> ${cur.transitionIn}).`,
      });
      if (doRepair) {
        cur.transitionIn = 'cut';
        cur.transitionDuration = 0.08;
        cur.aiTransition = undefined;
        issue.repaired = true;
        issue.repairAction = `Converted clip #${i + 1} transition to clean hard cut.`;
        repairsApplied++;
      }
      issues.push(issue);
    }

    // Dissolves inside fast sections
    const isFast = cur.phase === 'drop' || cur.phase === 'volley' || cur.phase === 'climax';
    if (isFast && (cur.transitionIn === 'fade' || cur.transitionIn === 'ghost_dissolve')) {
      const issue = makeIssue({
        severity: 'warning',
        code: 'fast_dissolve',
        clipIndex: i,
        message: `Clip #${i + 1} uses slow dissolve (${cur.transitionIn}) during high-energy ${cur.phase}.`,
      });
      if (doRepair) {
        const replacement = rules.allowedTransitions.includes('whip_right') ? 'whip_right' : 'cut';
        cur.transitionIn = replacement;
        cur.transitionDuration = replacement === 'cut' ? 0.08 : 0.2;
        issue.repaired = true;
        issue.repairAction = `Swapped dissolve to ${replacement} on clip #${i + 1}.`;
        repairsApplied++;
      }
      issues.push(issue);
    }

    // Blocked transition for chosen creative style
    if (cur.transitionIn !== 'cut' && rules.blockedTransitions.includes(cur.transitionIn)) {
      const issue = makeIssue({
        severity: 'warning',
        code: 'repetitive_transition',
        clipIndex: i,
        message: `Clip #${i + 1} uses transition '${cur.transitionIn}', which conflicts with ${opts.plan.styleName}.`,
      });
      if (doRepair) {
        cur.transitionIn = 'cut';
        cur.transitionDuration = 0.08;
        cur.aiTransition = undefined;
        issue.repaired = true;
        issue.repairAction = `Replaced blocked transition with clean cut.`;
        repairsApplied++;
      }
      issues.push(issue);
    }

    // Repetitive non-cut transition streak
    if (cur.transitionIn !== 'cut') {
      if (cur.transitionIn === lastNonCutTrans) {
        sameTransStreak++;
      } else {
        lastNonCutTrans = cur.transitionIn;
        sameTransStreak = 1;
      }
      if (sameTransStreak >= 3) {
        const issue = makeIssue({
          severity: 'warning',
          code: 'repetitive_transition',
          clipIndex: i,
          message: `Transition '${cur.transitionIn}' repeats ${sameTransStreak} times consecutively.`,
        });
        if (doRepair) {
          cur.transitionIn = 'cut';
          cur.transitionDuration = 0.08;
          sameTransStreak = 0;
          issue.repaired = true;
          issue.repairAction = `Restored variety by replacing 3rd '${lastNonCutTrans}' with hard cut.`;
          repairsApplied++;
        }
        issues.push(issue);
      }
    }
  }

  // 4) Effect stacking excess & repetitive identical effect stacks
  let prevEffectSig = '';
  let sameEffectStreak = 0;
  for (let i = 0; i < clips.length; i++) {
    const c = clips[i];
    if (c.blackCard) continue;
    const enabled = (c.nodes || []).filter((n) => n.enabled);
    if (enabled.length > rules.maxEffectsPerClip) {
      const issue = makeIssue({
        severity: 'warning',
        code: 'effect_stack_excess',
        clipIndex: i,
        message: `Clip #${i + 1} stacks ${enabled.length} effects (style cap=${rules.maxEffectsPerClip}).`,
      });
      if (doRepair && c.nodes) {
        const kept = enabled.sort((a, b) => b.strength - a.strength).slice(0, rules.maxEffectsPerClip);
        c.nodes = kept;
        issue.repaired = true;
        issue.repairAction = `Trimmed clip #${i + 1} effects down to top ${rules.maxEffectsPerClip} by strength.`;
        repairsApplied++;
      }
      issues.push(issue);
    }

    if ((c.shake || 0) > rules.allowShakeMax + 0.05) {
      c.shake = Number(rules.allowShakeMax.toFixed(2));
      repairsApplied++;
    }
    if ((c.cutInZoom || 1) > rules.allowZoomMax + 0.04) {
      c.cutInZoom = Number(rules.allowZoomMax.toFixed(2));
      repairsApplied++;
    }

    const sig = (c.nodes || []).filter((n) => n.enabled).map((n) => n.kind).sort().join('+');
    if (sig && sig === prevEffectSig) {
      sameEffectStreak++;
      if (sameEffectStreak >= 4) {
        const issue = makeIssue({
          severity: 'info',
          code: 'repetitive_effects',
          clipIndex: i,
          message: `Effect combo '${sig}' repeats ${sameEffectStreak} clips in a row.`,
        });
        if (doRepair && c.nodes) {
          c.nodes = c.nodes.slice(0, 1);
          sameEffectStreak = 0;
          issue.repaired = true;
          issue.repairAction = `Lightened clip #${i + 1} effect stack to break visual monotony.`;
          repairsApplied++;
        }
        issues.push(issue);
      }
    } else {
      prevEffectSig = sig;
      sameEffectStreak = sig ? 1 : 0;
    }
  }

  // 5) Abrupt brightness / color jumps across hard cuts
  for (let i = 1; i < clips.length; i++) {
    const prev = clips[i - 1];
    const cur = clips[i];
    if (prev.blackCard || cur.blackCard) continue;
    const sa = prev.shotId ? opts.sceneById.get(prev.shotId) : undefined;
    const sb = cur.shotId ? opts.sceneById.get(cur.shotId) : undefined;
    if (!sa || !sb) continue;

    const lumaDiff = Math.abs(sa.brightness - sb.brightness);
    if (cur.transitionIn === 'cut' && lumaDiff >= 68) {
      const issue = makeIssue({
        severity: 'warning',
        code: 'luma_jump',
        clipIndex: i,
        message: `Sharp brightness jump (${Math.round(sa.brightness)} -> ${Math.round(sb.brightness)}) on hard cut #${i + 1}.`,
      });
      if (doRepair) {
        if (sb.brightness < sa.brightness) {
          cur.brightnessLift = Number(clamp(cur.brightnessLift + 0.08, 0, 0.18).toFixed(2));
          issue.repaired = true;
          issue.repairAction = `Applied +${Math.round(0.08 * 100)}% brightness lift on clip #${i + 1} to soften jump.`;
          repairsApplied++;
        } else if (rules.allowedTransitions.includes('exposure_flash')) {
          cur.transitionIn = 'exposure_flash';
          cur.transitionDuration = 0.12;
          issue.repaired = true;
          issue.repairAction = `Bridged dark->bright jump with brief exposure_flash.`;
          repairsApplied++;
        }
      }
      issues.push(issue);
    }

    const cDist = rgbDistance(sa.dominantRgb, sb.dominantRgb);
    if (cDist >= 115 && cur.transitionIn === 'cut' && opts.plan.styleId === 'emotional') {
      issues.push(
        makeIssue({
          severity: 'info',
          code: 'color_jump',
          clipIndex: i,
          message: `Strong color palette shift (${sa.dominantColorHex} -> ${sb.dominantColorHex}) on cut #${i + 1}.`,
        })
      );
    }
  }

  // 6) Strong-beat / music sync drift check
  if (opts.music && opts.music.beats.length > 4) {
    let totalDrift = 0;
    let measured = 0;
    for (let i = 1; i < timings.length; i++) {
      const t = timings[i];
      if (t.clip.blackCard) continue;
      let minD = Infinity;
      for (const b of opts.music.beats) {
        const d = Math.abs(t.start - b.timeSec);
        if (d < minD) minD = d;
      }
      if (minD < 1.5) {
        totalDrift += minD;
        measured++;
      }
    }
    const avgDrift = measured > 0 ? totalDrift / measured : 0;
    if (avgDrift > 0.16 && measured >= 4) {
      issues.push(
        makeIssue({
          severity: 'warning',
          code: 'beat_sync_drift',
          message: `Average cut offset from nearest beat is ${(avgDrift * 1000).toFixed(0)}ms (threshold 160ms).`,
        })
      );
    }
  }

  // 7) Over-cutting check against style floor
  const footageTimings = timings.filter((t) => !t.clip.blackCard);
  const avgDur = footageTimings.reduce((a, t) => a + t.duration, 0) / Math.max(1, footageTimings.length);
  if (avgDur < rules.minClipDurSec * 0.85 && footageTimings.length >= 6) {
    issues.push(
      makeIssue({
        severity: 'warning',
        code: 'over_cutting',
        message: `Average clip duration (${avgDur.toFixed(2)}s) is faster than ${opts.plan.styleName} floor (${rules.minClipDurSec}s).`,
      })
    );
  }

  // 8) Weak opening / weak ending check
  const firstFoot = footageTimings[0];
  if (firstFoot && firstFoot.duration < 0.42) {
    issues.push(
      makeIssue({
        severity: 'info',
        code: 'weak_opening',
        clipIndex: firstFoot.index,
        message: `Opening shot is very brief (${firstFoot.duration.toFixed(2)}s); viewers may miss establishing context.`,
      })
    );
  }
  const lastClip = clips[clips.length - 1];
  if (lastClip && !lastClip.blackCard && lastClip.phase !== 'outro' && timings[timings.length - 1]?.duration < 0.55) {
    issues.push(
      makeIssue({
        severity: 'info',
        code: 'weak_ending',
        clipIndex: clips.length - 1,
        message: `Final clip ends abruptly without a strong hold or outro card.`,
      })
    );
  }

  // 9) Audio continuity & fade checks
  if (audio.mediaId && !audio.muted) {
    if (audio.fadeIn < 0.02 || audio.fadeOut < 0.35) {
      const issue = makeIssue({
        severity: 'warning',
        code: 'audio_fade_missing',
        message: `Audio fades are abrupt (fadeIn=${audio.fadeIn}s, fadeOut=${audio.fadeOut}s).`,
      });
      if (doRepair) {
        audio.fadeIn = Math.max(0.05, audio.fadeIn);
        audio.fadeOut = Math.max(0.85, audio.fadeOut);
        issue.repaired = true;
        issue.repairAction = `Set smooth audio fadeIn=${audio.fadeIn}s and fadeOut=${audio.fadeOut}s.`;
        repairsApplied++;
      }
      issues.push(issue);
    }
    if (audio.volume > 1.25) {
      const issue = makeIssue({
        severity: 'warning',
        code: 'audio_level_risk',
        message: `Master audio volume (${audio.volume}) risks clipping.`,
      });
      if (doRepair) {
        audio.volume = 1.0;
        issue.repaired = true;
        issue.repairAction = `Clamped audio volume to 1.0 to avoid clipping.`;
        repairsApplied++;
      }
      issues.push(issue);
    }
  }

  // Compute honest 0..100 score reflecting remaining unrepaired issues
  let penalty = 0;
  for (const iss of issues) {
    if (iss.repaired) penalty += 1.5;
    else if (iss.severity === 'error') penalty += 14;
    else if (iss.severity === 'warning') penalty += 6;
    else penalty += 2;
  }
  const qualityScore = Math.round(clamp(100 - penalty, 20, 100));

  return { clips, audio, issues, repairsApplied, qualityScore };
}

export interface InspectionSheetEntry {
  cellIndex: number;
  row: number;
  col: number;
  timestampSec: number;
  clipIndex?: number;
  role: string;
}

export interface InspectionContactSheet {
  base64Jpeg: string;
  savedPath?: string;
  entries: InspectionSheetEntry[];
}

function runFfmpegBuf(args: string[], timeoutMs = 20000): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        /* ignore */
      }
    }, timeoutMs);
    proc.stdout.on('data', (d: Buffer) => chunks.push(d));
    proc.stderr.on('data', (d: Buffer) => {
      err += d.toString('utf8');
      if (err.length > 100000) err = err.slice(-100000);
    });
    proc.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, stdout: Buffer.concat(chunks), stderr: err });
    });
    proc.on('error', () => {
      clearTimeout(timer);
      resolve({ code: 1, stdout: Buffer.alloc(0), stderr: '' });
    });
  });
}

/**
 * Extracts real frames at critical edit points (opening, clip boundaries, transition midpoints,
 * climax, and outro) from a rendered MP4 into a 4x3 timestamped contact sheet for visual inspection.
 */
export async function extractInspectionContactSheetFromMp4(
  mp4Path: string,
  opts?: { durationSec?: number; sampleTimes?: Array<{ t: number; role: string; clipIndex?: number }>; savePath?: string }
): Promise<InspectionContactSheet | null> {
  if (!fs.existsSync(mp4Path)) return null;
  let durationSec = opts?.durationSec || 0;
  if (durationSec <= 0) {
    // Probe duration quickly via ffprobe
    durationSec = await new Promise<number>((resolve) => {
      const proc = spawn('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', mp4Path]);
      let out = '';
      proc.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
      proc.on('close', () => resolve(Math.max(1, Number(out.trim()) || 12)));
      proc.on('error', () => resolve(12));
    });
  }

  const cols = 4;
  const rows = 3;
  const maxFrames = cols * rows;
  const samplePoints: Array<{ t: number; role: string; clipIndex?: number }> =
    opts?.sampleTimes && opts.sampleTimes.length > 0
      ? opts.sampleTimes.slice(0, maxFrames)
      : Array.from({ length: maxFrames }, (_, i) => {
          const frac = maxFrames > 1 ? i / (maxFrames - 1) : 0;
          const t = clamp(frac * Math.max(0.5, durationSec - 0.15), 0.05, Math.max(0.1, durationSec - 0.08));
          const role = i === 0 ? 'opening' : i === maxFrames - 1 ? 'ending' : i >= maxFrames - 3 ? 'climax' : `check_${i}`;
          return { t: Number(t.toFixed(2)), role };
        });

  return buildInspectionSheetFromFrames(
    samplePoints.map((sp) => ({ filePath: mp4Path, timeSec: sp.t, role: sp.role, clipIndex: sp.clipIndex, timelineTs: sp.t })),
    { cols, rows, savePath: opts?.savePath }
  );
}

/**
 * Extracts real frames at timeline clip midpoints/boundaries directly from source media
 * for pre-render visual critique (replaces metadata-only critique!).
 */
export async function extractInspectionContactSheetFromTimeline(
  clips: ClipItem[],
  mediaPathById: Map<string, string>,
  fps = 30
): Promise<InspectionContactSheet | null> {
  const { items: timings } = computeTimelineTimings(clips, fps);
  const footage = timings.filter((t) => !t.clip.blackCard && mediaPathById.has(t.clip.mediaId));
  if (footage.length === 0) return null;

  const maxFrames = 12;
  const chosen =
    footage.length <= maxFrames
      ? footage
      : Array.from({ length: maxFrames }, (_, i) => footage[Math.floor((i * (footage.length - 1)) / (maxFrames - 1))]);

  const specs = chosen.map((t, idx) => {
    const midSrc = (t.clip.sourceStart + t.clip.sourceEnd) / 2;
    const role =
      idx === 0
        ? 'opening'
        : t.clip.phase === 'drop'
          ? 'drop'
          : t.clip.phase === 'climax'
            ? 'climax'
            : idx === chosen.length - 1
              ? 'ending'
              : t.clip.transitionIn !== 'cut'
                ? `tr:${t.clip.transitionIn}`
                : t.clip.phase || 'cut';
    return {
      filePath: mediaPathById.get(t.clip.mediaId)!,
      timeSec: Number(midSrc.toFixed(2)),
      role,
      clipIndex: t.index,
      timelineTs: Number(((t.start + t.end) / 2).toFixed(2)),
    };
  });

  return buildInspectionSheetFromFrames(specs, { cols: 4, rows: 3 });
}

async function buildInspectionSheetFromFrames(
  frames: Array<{ filePath: string; timeSec: number; role: string; clipIndex?: number; timelineTs: number }>,
  opts: { cols: number; rows: number; savePath?: string }
): Promise<InspectionContactSheet | null> {
  const tileW = 256;
  const tileH = 144;
  const perSheet = opts.cols * opts.rows;
  const slice = frames.slice(0, perSheet);
  if (slice.length === 0) return null;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kc_qc_'));
  try {
    const extracted: Array<{ fp: string; meta: (typeof slice)[number] }> = [];
    const results = await Promise.all(
      slice.map(async (item, k) => {
        const res = await runFfmpegBuf(
          [
            '-hide_banner',
            '-nostats',
            '-ss',
            Math.max(0.05, item.timeSec).toFixed(2),
            '-i',
            item.filePath,
            '-frames:v',
            '1',
            '-vf',
            `scale=${tileW}:${tileH}:force_original_aspect_ratio=decrease,pad=${tileW}:${tileH}:(ow-iw)/2:(oh-ih)/2`,
            '-q:v',
            '5',
            '-f',
            'image2',
            'pipe:1',
          ],
          10000
        );
        if (res.code !== 0 || res.stdout.length < 300) return null;
        const fp = path.join(tmpDir, `qc_${k}.jpg`);
        fs.writeFileSync(fp, res.stdout);
        return { fp, meta: item };
      })
    );
    for (const r of results) if (r) extracted.push(r);
    if (extracted.length === 0) return null;

    const inputs: string[] = [];
    const filterParts: string[] = [];
    extracted.forEach((ex, k) => {
      inputs.push('-i', ex.fp);
      filterParts.push(`[${k}:v]scale=${tileW}:${tileH},format=yuv420p[v${k}]`);
    });
    const padCount = perSheet - extracted.length;
    for (let p = 0; p < padCount; p++) {
      const k = extracted.length + p;
      filterParts.push(`color=c=black:s=${tileW}x${tileH}:d=1,format=yuv420p[v${k}]`);
    }
    const coords = Array.from({ length: perSheet }, (_, k) => `${(k % opts.cols) * tileW}_${Math.floor(k / opts.cols) * tileH}`);
    const streamNames = Array.from({ length: perSheet }, (_, k) => `[v${k}]`).join('');
    const filter = `${filterParts.join(';')};${streamNames}xstack=inputs=${perSheet}:layout=${coords.join('|')}[out]`;

    const outPath = opts.savePath || path.join(tmpDir, 'inspection_sheet.jpg');
    const ffRes = await runFfmpegBuf(
      ['-hide_banner', '-nostats', '-y', ...inputs, '-filter_complex', filter, '-map', '[out]', '-frames:v', '1', '-q:v', '5', outPath],
      18000
    );
    if (ffRes.code !== 0 || !fs.existsSync(outPath)) return null;
    const buf = fs.readFileSync(outPath);
    if (buf.length < 800) return null;

    return {
      base64Jpeg: buf.toString('base64'),
      savedPath: opts.savePath,
      entries: extracted.map((ex, k) => ({
        cellIndex: k + 1,
        row: Math.floor(k / opts.cols) + 1,
        col: (k % opts.cols) + 1,
        timestampSec: ex.meta.timelineTs,
        clipIndex: ex.meta.clipIndex,
        role: ex.meta.role,
      })),
    };
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/**
 * Gemini multimodal visual quality inspection on an actual extracted contact sheet.
 * Returns structured `{ timestamp, clipIndex, category, severity, explanation, recommendedCorrection }`.
 */
export async function inspectVisualSheetWithGemini(
  sheet: InspectionContactSheet,
  contextNote?: string
): Promise<{ issues: VisualInspectionIssue[]; visionSource: 'gemini_multimodal' | 'ffmpeg_pixel_only' }> {
  if (!process.env.GEMINI_API_KEY) {
    return { issues: [], visionSource: 'ffmpeg_pixel_only' };
  }
  try {
    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    const manifest = sheet.entries
      .map((e) => `#${e.cellIndex} (r${e.row},c${e.col}) @ ${e.timestampSec.toFixed(2)}s [${e.role}${typeof e.clipIndex === 'number' ? `, clipIdx=${e.clipIndex}` : ''}]`)
      .join('\n');

    const interaction = await Promise.race([
      ai.interactions.create({
        model: MODEL_ID,
        store: false,
        input: [
          {
            type: 'text',
            text: [
              'You are a strict video edit QC supervisor visually inspecting real frames from an edited anime/AMV timeline (4 cols x 3 rows).',
              contextNote ? `CONTEXT: ${contextNote}` : '',
              'Report ONLY real visible problems you actually see (e.g., duplicate/near-identical frames across different cells, overly dark/black frames, washed out/blurry frames, jarring color jumps between consecutive cells, weak opening/ending). Return JSON: {"issues":[{"timestamp":0.0,"clipIndex":0,"category":"poor_clip|bad_cut|awkward_transition|duplicate_visual|dark_or_black|freeze_or_blur|sync_issue|weak_opening|weak_ending|color_mismatch|effect_excess","severity":"error|warning|info","explanation":"<=20 words","recommendedCorrection":"<=20 words"}]}. Return empty issues array if everything looks clean.',
              '',
              'CELL MANIFEST:',
              manifest,
            ]
              .filter(Boolean)
              .join('\n'),
          },
          { type: 'image', mime_type: 'image/jpeg', data: sheet.base64Jpeg },
        ] as never,
        generation_config: { thinking_level: 'minimal' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              issues: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    timestamp: { type: 'number' },
                    clipIndex: { type: 'integer' },
                    category: { type: 'string' },
                    severity: { type: 'string', enum: ['error', 'warning', 'info'] },
                    explanation: { type: 'string' },
                    recommendedCorrection: { type: 'string' },
                  },
                  required: ['timestamp', 'category', 'severity', 'explanation', 'recommendedCorrection'],
                },
              },
            },
            required: ['issues'],
          },
        } as never,
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('visual qc timeout')), 22000)),
    ]);

    const txt = ((interaction as { output_text?: string }).output_text || '').trim();
    const cleaned = txt.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned) as { issues?: VisualInspectionIssue[] };
    const issues = Array.isArray(parsed.issues) ? parsed.issues.slice(0, 10) : [];
    return { issues, visionSource: 'gemini_multimodal' };
  } catch {
    return { issues: [], visionSource: 'ffmpeg_pixel_only' };
  }
}

/**
 * Real FFmpeg post-render MP4 inspection using `blackdetect` and `freezedetect`,
 * PLUS optional contact-sheet visual frame inspection via Gemini vision!
 */
export async function inspectRenderedMp4Quality(
  filePath: string,
  opts?: { inspectFramesWithVision?: boolean; saveContactSheetPath?: string; contextNote?: string }
): Promise<RenderedVideoQcReport> {
  const runProbe = (vf: string): Promise<string> =>
    new Promise((resolve) => {
      const proc = spawn(
        'ffmpeg',
        ['-hide_banner', '-nostats', '-i', filePath, '-vf', vf, '-an', '-f', 'null', '-'],
        { stdio: ['ignore', 'ignore', 'pipe'] }
      );
      let err = '';
      const timer = setTimeout(() => {
        try {
          proc.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, 45000);
      proc.stderr.on('data', (d: Buffer) => {
        err += d.toString('utf8');
        if (err.length > 200000) err = err.slice(-200000);
      });
      proc.on('close', () => {
        clearTimeout(timer);
        resolve(err);
      });
      proc.on('error', () => {
        clearTimeout(timer);
        resolve('');
      });
    });

  const stderr = await runProbe('blackdetect=d=0.18:pix_th=0.06,freezedetect=n=-55dB:d=0.65');

  const blackSegments: RenderedVideoQcReport['blackSegments'] = [];
  const blackRe = /black_start:([\d.]+)\s+black_end:([\d.]+)\s+black_duration:([\d.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = blackRe.exec(stderr)) !== null) {
    blackSegments.push({
      start: Number(Number(m[1]).toFixed(2)),
      end: Number(Number(m[2]).toFixed(2)),
      duration: Number(Number(m[3]).toFixed(2)),
    });
  }

  const freezeSegments: RenderedVideoQcReport['freezeSegments'] = [];
  const freezeStartRe = /lavfi\.freezedetect\.freeze_start:\s*([\d.]+)/g;
  const freezeEndRe = /lavfi\.freezedetect\.freeze_end:\s*([\d.]+)/g;
  const starts: number[] = [];
  const ends: number[] = [];
  while ((m = freezeStartRe.exec(stderr)) !== null) starts.push(Number(m[1]));
  while ((m = freezeEndRe.exec(stderr)) !== null) ends.push(Number(m[1]));
  for (let i = 0; i < Math.min(starts.length, ends.length); i++) {
    const dur = Math.max(0, ends[i] - starts[i]);
    if (dur >= 0.65) {
      freezeSegments.push({
        start: Number(starts[i].toFixed(2)),
        end: Number(ends[i].toFixed(2)),
        duration: Number(dur.toFixed(2)),
      });
    }
  }

  let visualIssues: VisualInspectionIssue[] | undefined;
  let framesInspected = 0;
  let visionSource: RenderedVideoQcReport['visionSource'] = 'ffmpeg_pixel_only';
  let contactSheetPath: string | undefined;

  if (opts?.inspectFramesWithVision !== false || opts?.saveContactSheetPath) {
    const sheet = await extractInspectionContactSheetFromMp4(filePath, { savePath: opts?.saveContactSheetPath });
    if (sheet) {
      framesInspected = sheet.entries.length;
      contactSheetPath = sheet.savedPath;
      if (opts?.inspectFramesWithVision) {
        const res = await inspectVisualSheetWithGemini(sheet, opts.contextNote);
        visualIssues = res.issues;
        visionSource = res.visionSource;
      }
    }
  }

  const severeVisual = (visualIssues || []).filter((v) => v.severity === 'error').length;

  return {
    filePath,
    blackSegments,
    freezeSegments,
    visualIssues,
    framesInspected,
    visionSource,
    contactSheetPath,
    passed: freezeSegments.length === 0 && blackSegments.filter((b) => b.duration >= 0.45).length <= 2 && severeVisual === 0,
    checkedAt: new Date().toISOString(),
  };
}
