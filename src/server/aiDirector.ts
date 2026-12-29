import { GoogleGenAI } from '@google/genai';
import { spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  SLOW_TRANSITION_KINDS,
  TRANSITION_LABELS,
  computeTimelineTimings,
  getTransitionSettleFrames,
  type AudioTrack,
  type ClipItem,
  type ColorGrade,
  type CritiqueDimension,
  type CritiqueReport,
  type DirectorDecisionLog,
  type EditPhase,
  type EditingKnowledgeBase,
  type EffectNode,
  type PrincipleCategory,
  type ProjectData,
  type ReferenceTelemetry,
  type ShotListEntry,
  type TextOverlay,
  type TextStyle,
  type TextTone,
  type TimelineRefinementPatch,
  type TransitionKind,
  type VelocityCurve,
} from '../types';
import {
  analyzeAudioTrack,
  analyzeVideoShots,
  type AnalyzedAudio,
  type AnalyzedShot,
  type MediaRecordLike,
} from './autoEditor';
import { buildCaptionTracks, buildKeyframesForStyle, mapToCanonicalStyle } from './captionEngine';
import {
  ensureReadableRelevantTexts,
  extractSubjectNamesFromMedia,
  pickThemeAccent,
} from './aiEditEnhancer';
import { formatCreativeDirectionForPrompt } from './creativeDirection';
import { finalizeSharedTimeline, prepareSharedMediaIntelligence } from './editingCore';
import {
  computeHammingDistanceHex,
  emitProgress,
  reconstructShortTimeline,
  validateSourceRange,
  type ProgressCallback,
} from './editingUtils';
import {
  extractInspectionContactSheetFromTimeline,
  type InspectionContactSheet,
} from './visualQualityControl';
import {
  loadKnowledgeBase,
  recordStudiedReference,
  saveDirectorAndCritiqueState,
} from './knowledgeStore';
import { runVerificationPass } from './verifier';

const MODEL_ID = 'gemini-3.5-flash-lite';

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${Math.round(ms / 1000)}s. Please try again.`) as Error & {
        statusCode?: number;
      };
      err.statusCode = 504;
      reject(err);
    }, ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

const VALID_CATEGORIES = new Set<PrincipleCategory>([
  'pacing',
  'sequencing',
  'transitions',
  'motion_flow',
  'speed_ramping',
  'beat_sync',
  'sound_design',
  'color',
  'typography',
  'vfx_compositing',
  'storytelling',
]);

const VALID_TRANSITIONS = new Set<TransitionKind>(Object.keys(TRANSITION_LABELS) as TransitionKind[]);

const VALID_VELOCITY = new Set<VelocityCurve>(['flat', 'impact_ramp', 'ramp_down', 'ramp_up']);

const VALID_PHASES = new Set<EditPhase>([
  'opening',
  'character',
  'breather',
  'drop',
  'volley',
  'hero',
  'climax',
  'dialogue',
  'outro',
]);

const VALID_TEXT_STYLES = new Set<TextStyle>([
  'thin_glow',
  'scene_ink',
  'bg_giant_name',
  'lyric_box',
  'impact',
  'character_title',
  'technique',
  'retro_pixel',
  'punch_quote',
  'clean_dialogue',
  'echo_serif',
  'hero_title',
  'floating_lyric',
  'stacked_dialogue',
  'quote_title',
  'power_3d',
  'chrome_impact',
  'outro_card',
]);

const VALID_TONES = new Set<TextTone>(['white', 'crimson', 'cyan', 'gold']);

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    const err = new Error(
      'GEMINI_API_KEY is not configured on the server. Set GEMINI_API_KEY in the environment to use AI study, direction, and critique.'
    ) as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function runFf(args: string[], timeoutMs = 35000): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    const outChunks: Buffer[] = [];
    let errText = '';
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, timeoutMs);
    proc.stdout.on('data', (d: Buffer) => outChunks.push(d));
    proc.stderr.on('data', (d: Buffer) => {
      errText += d.toString('utf8');
      if (errText.length > 200000) errText = errText.slice(-200000);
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

async function extractSingleJpegBase64(
  filePath: string,
  timestampSec: number,
  width = 480,
  height = 270
): Promise<string | null> {
  const tmpFile = path.join(os.tmpdir(), `kc_frame_${crypto.randomBytes(6).toString('hex')}.jpg`);
  try {
    const res = await runFf(
      [
        '-y',
        '-v',
        'error',
        '-ss',
        Math.max(0, timestampSec).toFixed(2),
        '-i',
        filePath,
        '-frames:v',
        '1',
        '-vf',
        `scale=${width}:${height}:force_original_aspect_ratio=decrease`,
        '-q:v',
        '6',
        tmpFile,
      ],
      10000
    );
    if (res.code === 0 && fs.existsSync(tmpFile)) {
      const buf = fs.readFileSync(tmpFile);
      if (buf.length > 200) return buf.toString('base64');
    }
    return null;
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore
    }
  }
}

async function loadResizedImageBase64(filePath: string): Promise<{ data: string; mimeType: string }> {
  const tmpFile = path.join(os.tmpdir(), `kc_img_${crypto.randomBytes(6).toString('hex')}.jpg`);
  try {
    const res = await runFf(
      [
        '-y',
        '-v',
        'error',
        '-i',
        filePath,
        '-frames:v',
        '1',
        '-vf',
        `scale='min(512,iw)':-2`,
        '-q:v',
        '6',
        tmpFile,
      ],
      10000
    );
    if (res.code === 0 && fs.existsSync(tmpFile)) {
      const buf = fs.readFileSync(tmpFile);
      if (buf.length > 200) return { data: buf.toString('base64'), mimeType: 'image/jpeg' };
    }
  } finally {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // ignore
    }
  }
  const raw = fs.readFileSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const mimeType = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
  return { data: raw.toString('base64'), mimeType };
}

function extractInteractionJsonText(interaction: unknown): string {
  const obj = interaction as {
    output_text?: string;
    outputs?: Array<{ type?: string; text?: string }>;
  };
  if (typeof obj?.output_text === 'string' && obj.output_text.trim()) {
    return obj.output_text.trim();
  }
  if (Array.isArray(obj?.outputs)) {
    for (let i = obj.outputs.length - 1; i >= 0; i--) {
      const out = obj.outputs[i];
      if (out?.type === 'text' && typeof out.text === 'string' && out.text.trim()) {
        return out.text.trim();
      }
    }
  }
  throw new Error('Gemini returned an empty response with no structured JSON output.');
}

function parseJsonStrict<T>(rawText: string): T {
  const cleaned = rawText
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned) as T;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function summarizeKnowledgeForPrompt(kb: EditingKnowledgeBase, maxPrinciples = 22): string {
  const sortedPrinciples = [...kb.principles]
    .sort((a, b) => b.weight * b.confidence - a.weight * a.confidence)
    .slice(0, maxPrinciples);

  const principleLines =
    sortedPrinciples.length > 0
      ? sortedPrinciples
          .map(
            (p) =>
              `- [${p.category}] "${p.title}" (weight ${p.weight.toFixed(2)}, conf ${p.confidence.toFixed(2)}, refs: ${p.sourceRefNames.join(', ') || 'manual'})\n` +
              `  Rule: ${p.principle}\n` +
              `  Why: ${p.whyItWorks}\n` +
              `  Use when: ${p.whenToUse} | Avoid when: ${p.whenToAvoid}`
          )
          .join('\n')
      : '- (No references studied yet — rely on foundational cinema/AMV craft while noting uncertainties.)';

  const feedbackLines =
    kb.feedback.length > 0
      ? kb.feedback
          .slice(0, 14)
          .map(
            (f) =>
              `- [${f.rating.toUpperCase()} · ${f.scope}${f.clipLabel ? ` · ${f.clipLabel}` : ''}] ${f.summary} => Lesson: ${f.lesson}`
          )
          .join('\n')
      : '- (No user feedback recorded yet.)';

  return [
    `CREATIVE IDENTITY (${kb.identity.maturityLevel}, ${kb.references.length} references studied):`,
    `Manifesto: ${kb.identity.manifesto}`,
    kb.identity.signatureStrengths.length
      ? `Signature Strengths: ${kb.identity.signatureStrengths.join(' | ')}`
      : '',
    kb.identity.preferredCombos.length
      ? `Cross-Reference Combos: ${kb.identity.preferredCombos.join(' | ')}`
      : '',
    kb.identity.guardrails.length
      ? `Learned Guardrails (STRICTLY RESPECT): ${kb.identity.guardrails.join(' | ')}`
      : '',
    '',
    'ACCUMULATED EDITING PRINCIPLES:',
    principleLines,
    '',
    'USER FEEDBACK MEMORY (Honor approvals & avoid rejected mistakes):',
    feedbackLines,
  ]
    .filter(Boolean)
    .join('\n');
}

// ============================================================
// 1. REFERENCE-BASED DEEP LEARNING
// ============================================================

async function measureReferenceVideoTelemetry(media: MediaRecordLike): Promise<{
  telemetry: ReferenceTelemetry;
  sampleTimes: number[];
}> {
  const dur = Math.max(1, media.duration || 15);
  const scanDur = Math.min(dur, 90);

  const [cutRes, statRes, audioInfo] = await Promise.all([
    runFf(
      [
        '-v',
        'info',
        '-t',
        scanDur.toFixed(2),
        '-i',
        media.filePath,
        '-vf',
        `scale=160:90:flags=fast_bilinear,select='gt(scene,0.26)',showinfo`,
        '-an',
        '-f',
        'null',
        '-',
      ],
      28000
    ),
    runFf(
      [
        '-v',
        'info',
        '-t',
        scanDur.toFixed(2),
        '-i',
        media.filePath,
        '-vf',
        `fps=2,scale=120:68:flags=fast_bilinear,signalstats,metadata=print:file=-`,
        '-an',
        '-f',
        'null',
        '-',
      ],
      25000
    ),
    analyzeAudioTrack(media, Math.min(45, scanDur)).catch(() => null),
  ]);

  const cuts: number[] = [0];
  for (const m of cutRes.stderr.matchAll(/pts_time:\s*([\d.]+)/g)) {
    const t = Number(m[1]);
    if (Number.isFinite(t) && t - cuts[cuts.length - 1] >= 0.16 && t < scanDur - 0.15) {
      cuts.push(t);
    }
  }
  cuts.push(scanDur);

  const shotDurs: number[] = [];
  for (let i = 1; i < cuts.length; i++) {
    shotDurs.push(cuts[i] - cuts[i - 1]);
  }
  const avgShotSec =
    shotDurs.length > 0 ? shotDurs.reduce((a, b) => a + b, 0) / shotDurs.length : scanDur;
  const minShotSec = shotDurs.length > 0 ? Math.min(...shotDurs) : scanDur;
  const maxShotSec = shotDurs.length > 0 ? Math.max(...shotDurs) : scanDur;
  const fastCuts = shotDurs.filter((d) => d <= 0.7).length;
  const fastCutRatio = shotDurs.length > 0 ? fastCuts / shotDurs.length : 0;

  const statTxt = `${statRes.stdout.toString('utf8')}\n${statRes.stderr}`;
  const yVals = Array.from(statTxt.matchAll(/YAVG=([\d.]+)/g)).map((m) => Number(m[1]));
  const sVals = Array.from(statTxt.matchAll(/SATAVG=([\d.]+)/g)).map((m) => Number(m[1]));
  const avgLuma = yVals.length ? Math.round(yVals.reduce((a, b) => a + b, 0) / yVals.length) : 108;
  const avgSat = sVals.length ? Math.round(sVals.reduce((a, b) => a + b, 0) / sVals.length) : 28;

  // Pick 4 representative timestamps spanning opening, build, fast cuts, and late climax
  const sampleCount = Math.min(4, Math.max(3, Math.ceil(scanDur / 4)));
  const sampleTimes: number[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const frac = (i + 0.5) / sampleCount;
    sampleTimes.push(Number((frac * scanDur).toFixed(2)));
  }

  return {
    telemetry: {
      duration: Number(dur.toFixed(2)),
      detectedCuts: Math.max(0, cuts.length - 2),
      avgShotSec: Number(avgShotSec.toFixed(2)),
      minShotSec: Number(minShotSec.toFixed(2)),
      maxShotSec: Number(maxShotSec.toFixed(2)),
      fastCutRatio: Number(fastCutRatio.toFixed(2)),
      avgLuma,
      avgSat,
      bpm: audioInfo && audioInfo.bpm >= 60 ? Math.round(audioInfo.bpm) : undefined,
    },
    sampleTimes,
  };
}

interface GeminiStudyResponse {
  summary: string;
  creativeIntent: string;
  emotionalArc: string;
  uncertainties: string[];
  principles: Array<{
    category: PrincipleCategory;
    title: string;
    principle: string;
    whyItWorks: string;
    whenToUse: string;
    whenToAvoid: string;
    confidence: number;
  }>;
  identityUpdate?: {
    manifesto?: string;
    signatureStrengths?: string[];
    preferredCombos?: string[];
  };
}

const STUDY_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    creativeIntent: { type: 'string' },
    emotionalArc: { type: 'string' },
    uncertainties: { type: 'array', items: { type: 'string' } },
    principles: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: [
              'pacing',
              'sequencing',
              'transitions',
              'motion_flow',
              'speed_ramping',
              'beat_sync',
              'sound_design',
              'color',
              'typography',
              'vfx_compositing',
              'storytelling',
            ],
          },
          title: { type: 'string' },
          principle: { type: 'string' },
          whyItWorks: { type: 'string' },
          whenToUse: { type: 'string' },
          whenToAvoid: { type: 'string' },
          confidence: { type: 'number' },
        },
        required: ['category', 'title', 'principle', 'whyItWorks', 'whenToUse', 'whenToAvoid', 'confidence'],
      },
    },
    identityUpdate: {
      type: 'object',
      properties: {
        manifesto: { type: 'string' },
        signatureStrengths: { type: 'array', items: { type: 'string' } },
        preferredCombos: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  required: ['summary', 'creativeIntent', 'emotionalArc', 'uncertainties', 'principles'],
};

export async function studyReferenceAsset(opts: {
  media: MediaRecordLike;
  userNotes?: string;
}): Promise<{
  kb: EditingKnowledgeBase;
  reference: EditingKnowledgeBase['references'][number];
  addedCount: number;
  reinforcedCount: number;
}> {
  const ai = getGeminiClient();
  const currentKb = loadKnowledgeBase();

  const contentParts: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; mime_type: string; data: string }
  > = [];

  let telemetry: ReferenceTelemetry | undefined;

  if (opts.media.type === 'video') {
    const measured = await measureReferenceVideoTelemetry(opts.media);
    telemetry = measured.telemetry;
    const frameResults = await Promise.all(
      measured.sampleTimes.map(async (t) => ({
        t,
        b64: await extractSingleJpegBase64(opts.media.filePath, t, 320, 180),
      }))
    );

    const frameManifest = frameResults
      .filter((f) => Boolean(f.b64))
      .map((f, i) => `Frame ${i + 1} @ ${f.t.toFixed(2)}s`)
      .join(', ');

    contentParts.push({
      type: 'text',
      text: [
        'You are a master film & high-craft edit apprentice studying a reference video to understand the UNDERLYING PRINCIPLES of editing — NOT to save a static preset or copy a timeline.',
        'Analyze WHY every visible decision works (rhythm, sequencing, motion flow, transitions, speed/timing, beat sync, color/mood, typography integration, optical VFX, storytelling).',
        'CRITICAL HONESTY RULE: Because you are inspecting sampled storyboard frames + FFmpeg cut/audio telemetry rather than raw project files, explicitly list anything you CANNOT verify with certainty in `uncertainties` (e.g., exact easing curves, sub-frame audio risers, masking layers) instead of inventing details!',
        '',
        `REFERENCE VIDEO: "${opts.media.displayName}"`,
        `MEASURED FFmpeg TELEMETRY: duration=${telemetry.duration}s, detectedSceneCuts=${telemetry.detectedCuts}, avgShot=${telemetry.avgShotSec}s, minShot=${telemetry.minShotSec}s, maxShot=${telemetry.maxShotSec}s, fastCutRatio(<=0.7s)=${Math.round(telemetry.fastCutRatio * 100)}%, avgLuma=${telemetry.avgLuma}/255, avgSaturation=${telemetry.avgSat}${telemetry.bpm ? `, estimatedAudioBPM=${telemetry.bpm}` : ', audioBPM=unavailable'}`,
        `SAMPLED FRAMES ATTACHED: ${frameManifest}`,
        opts.userNotes?.trim() ? `USER NOTES ON THIS REFERENCE: ${opts.userNotes.trim()}` : '',
        '',
        'EXISTING KNOWLEDGE BASE (Build on this, cross-pollinate, and evolve the creative identity — do not treat this reference in isolation):',
        summarizeKnowledgeForPrompt(currentKb, 16),
        '',
        'Extract 4 to 5 deeply transferable, reusable editing principles (each explaining the principle, WHY it works psychologically/visually, WHEN to use it on completely different footage, WHEN to avoid it, and honest confidence 0.35..0.95). Keep every text field crisp and concise (1-2 sentences max, <=30 words per field). Also refine `identityUpdate` briefly to reflect how your original editing voice evolves.',
      ]
        .filter(Boolean)
        .join('\n'),
    });

    for (const f of frameResults) {
      if (f.b64) {
        contentParts.push({ type: 'image', mime_type: 'image/jpeg', data: f.b64 });
      }
    }
  } else {
    const img = await loadResizedImageBase64(opts.media.filePath);
    contentParts.push({
      type: 'text',
      text: [
        'You are a master film & high-craft edit apprentice studying a reference STILL FRAME / SCREENSHOT to extract reusable visual editing principles — typography scene-blending, optical effects (halation, lens flare, chromatic aberration), framing, negative space, color grading, contrast, and emotional composition.',
        'Analyze WHY each visual decision works so it can be applied creatively to completely different footage.',
        'CRITICAL HONESTY RULE: Because this is a still image rather than a full video, explicitly note temporal/audio/motion things you cannot infer from a single frame in `uncertainties` rather than fabricating them!',
        '',
        `REFERENCE IMAGE: "${opts.media.displayName}"`,
        opts.userNotes?.trim() ? `USER NOTES ON THIS REFERENCE: ${opts.userNotes.trim()}` : '',
        '',
        'EXISTING KNOWLEDGE BASE (Connect new visual craft lessons to prior knowledge):',
        summarizeKnowledgeForPrompt(currentKb, 16),
        '',
        'Extract 4 to 5 deeply transferable editing principles (typography, color, vfx_compositing, storytelling, sequencing/framing) with honest confidence scores (0.4..0.95) and update `identityUpdate`. Keep every text field crisp and concise (1-2 sentences max, <=30 words per field).',
      ]
        .filter(Boolean)
        .join('\n'),
    });
    contentParts.push({ type: 'image', mime_type: img.mimeType, data: img.data });
  }

  const interaction = await withTimeout(
    ai.interactions.create({
      model: MODEL_ID,
      store: false,
      input: contentParts as never,
      generation_config: { thinking_level: 'minimal' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: STUDY_RESPONSE_SCHEMA,
      } as never,
    }),
    45000,
    'AI reference study'
  );

  const parsed = parseJsonStrict<GeminiStudyResponse>(extractInteractionJsonText(interaction));
  const cleanPrinciples = (Array.isArray(parsed.principles) ? parsed.principles : [])
    .slice(0, 8)
    .map((p) => ({
      category: VALID_CATEGORIES.has(p.category) ? p.category : ('storytelling' as PrincipleCategory),
      title: String(p.title || 'Editing Principle').slice(0, 100),
      principle: String(p.principle || '').slice(0, 420),
      whyItWorks: String(p.whyItWorks || '').slice(0, 420),
      whenToUse: String(p.whenToUse || '').slice(0, 300),
      whenToAvoid: String(p.whenToAvoid || '').slice(0, 300),
      confidence: clamp(Number(p.confidence) || 0.72, 0.25, 0.98),
    }))
    .filter((p) => p.principle.length > 8);

  return recordStudiedReference(
    {
      mediaId: opts.media.id,
      name: opts.media.displayName || opts.media.name,
      mediaType: opts.media.type === 'video' ? 'video' : 'image',
      studiedAt: new Date().toISOString(),
      userNotes: opts.userNotes?.trim() || undefined,
      telemetry,
      summary: String(parsed.summary || 'Reference analyzed.').slice(0, 600),
      creativeIntent: String(parsed.creativeIntent || '').slice(0, 400),
      emotionalArc: String(parsed.emotionalArc || '').slice(0, 400),
      uncertainties: Array.isArray(parsed.uncertainties)
        ? parsed.uncertainties.map((u) => String(u).slice(0, 260)).slice(0, 6)
        : [],
    },
    cleanPrinciples,
    parsed.identityUpdate
  );
}

// ============================================================
// 2. SELF-CRITIQUE & EXECUTABLE REFINEMENT ENGINE
// ============================================================

const CRITIQUE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    overallScore: { type: 'number' },
    summary: { type: 'string' },
    strengths: { type: 'array', items: { type: 'string' } },
    weaknesses: { type: 'array', items: { type: 'string' } },
    dimensions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          key: {
            type: 'string',
            enum: [
              'flow',
              'cut_intentionality',
              'music_pacing',
              'transitions',
              'color_consistency',
              'sound_design',
              'storytelling',
              'overall_polish',
            ],
          },
          label: { type: 'string' },
          score: { type: 'number' },
          assessment: { type: 'string' },
        },
        required: ['key', 'label', 'score', 'assessment'],
      },
    },
    refinements: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          clipIndex: { type: 'integer' },
          reason: { type: 'string' },
          transitionIn: { type: 'string' },
          transitionDuration: { type: 'number' },
          speed: { type: 'number' },
          velocityCurve: { type: 'string' },
          shake: { type: 'number' },
          cutInZoom: { type: 'number' },
          brightnessLift: { type: 'number' },
          durationScale: { type: 'number' },
          gradeContrast: { type: 'number' },
          gradeSaturation: { type: 'number' },
          gradeWarmth: { type: 'number' },
          gradeHalation: { type: 'number' },
          gradeVignette: { type: 'number' },
        },
        required: ['reason'],
      },
    },
  },
  required: ['overallScore', 'summary', 'strengths', 'weaknesses', 'dimensions', 'refinements'],
};

interface GeminiCritiqueRaw {
  overallScore: number;
  summary: string;
  strengths: string[];
  weaknesses: string[];
  dimensions: CritiqueDimension[];
  refinements: Array<{
    clipIndex?: number;
    reason: string;
    transitionIn?: string;
    transitionDuration?: number;
    speed?: number;
    velocityCurve?: string;
    shake?: number;
    cutInZoom?: number;
    brightnessLift?: number;
    durationScale?: number;
    gradeContrast?: number;
    gradeSaturation?: number;
    gradeWarmth?: number;
    gradeHalation?: number;
    gradeVignette?: number;
  }>;
}

export function applyRefinementsToProject(
  clips: ClipItem[],
  grade: ColorGrade,
  refinements: TimelineRefinementPatch[]
): { clips: ClipItem[]; grade: ColorGrade; appliedCount: number } {
  const nextClips = clips.map((c) => ({ ...c, nodes: c.nodes ? c.nodes.map((n) => ({ ...n })) : undefined }));
  const nextGrade: ColorGrade = { ...grade };
  let appliedCount = 0;

  for (const ref of refinements) {
    if (ref.gradePatch) {
      if (typeof ref.gradePatch.contrast === 'number') {
        nextGrade.contrast = Number(clamp(ref.gradePatch.contrast, 0.88, 1.32).toFixed(2));
      }
      if (typeof ref.gradePatch.saturation === 'number') {
        nextGrade.saturation = Number(clamp(ref.gradePatch.saturation, 0.5, 1.55).toFixed(2));
      }
      if (typeof ref.gradePatch.warmth === 'number') {
        nextGrade.warmth = Number(clamp(ref.gradePatch.warmth, -0.3, 0.3).toFixed(2));
      }
      if (typeof ref.gradePatch.halation === 'number') {
        nextGrade.halation = Number(clamp(ref.gradePatch.halation, 0, 0.85).toFixed(2));
      }
      if (typeof ref.gradePatch.vignette === 'number') {
        nextGrade.vignette = Number(clamp(ref.gradePatch.vignette, 0, 0.45).toFixed(2));
      }
      appliedCount++;
    }

    if (typeof ref.clipIndex === 'number' && ref.clipPatch) {
      const idx = ref.clipIndex;
      if (idx < 0 || idx >= nextClips.length) continue;
      const c = nextClips[idx];
      if (c.blackCard) continue;
      const patch = ref.clipPatch;

      if (patch.transitionIn && VALID_TRANSITIONS.has(patch.transitionIn) && idx > 0) {
        const isFast = c.phase === 'drop' || c.phase === 'volley' || c.phase === 'climax';
        const isDissolve = patch.transitionIn === 'fade' || patch.transitionIn === 'ghost_dissolve';
        const prevSlow = SLOW_TRANSITION_KINDS.has(nextClips[idx - 1].transitionIn);
        const curSlow = SLOW_TRANSITION_KINDS.has(patch.transitionIn);
        if (!(isFast && isDissolve) && !(prevSlow && curSlow)) {
          c.transitionIn = patch.transitionIn;
        }
      }
      if (typeof patch.transitionDuration === 'number') {
        c.transitionDuration = Number(clamp(patch.transitionDuration, 0.08, 0.48).toFixed(2));
      }
      if (typeof patch.speed === 'number') {
        c.speed = Number(clamp(patch.speed, 0.45, 2.2).toFixed(2));
      }
      if (patch.velocityCurve && VALID_VELOCITY.has(patch.velocityCurve)) {
        c.velocityCurve = patch.velocityCurve;
      }
      if (typeof patch.shake === 'number') {
        c.shake = Number(clamp(patch.shake, 0, 1.35).toFixed(2));
      }
      if (typeof patch.cutInZoom === 'number') {
        c.cutInZoom = Number(clamp(patch.cutInZoom, 1.0, 1.48).toFixed(2));
      }
      if (typeof patch.brightnessLift === 'number') {
        c.brightnessLift = Number(clamp(patch.brightnessLift, 0, 0.16).toFixed(2));
      }
      if (typeof patch.durationScale === 'number') {
        const scale = clamp(patch.durationScale, 0.6, 1.4);
        const curSpan = Math.max(0.24, c.sourceEnd - c.sourceStart);
        const nextSpan = clamp(curSpan * scale, 0.26, 3.2);
        c.sourceEnd = Number((c.sourceStart + nextSpan).toFixed(3));
      }
      appliedCount++;
    }
  }

  return { clips: nextClips, grade: nextGrade, appliedCount };
}

export async function critiqueAndRefineTimeline(opts: {
  clips: ClipItem[];
  texts: TextOverlay[];
  grade: ColorGrade;
  audio?: AudioTrack;
  bpm?: number;
  creativeBrief?: string;
  autoApply?: boolean;
  mediaPathById?: Map<string, string>;
}): Promise<{
  critique: CritiqueReport;
  refinedClips: ClipItem[];
  refinedGrade: ColorGrade;
  verification: ReturnType<typeof runVerificationPass>;
  kb: EditingKnowledgeBase;
}> {
  const ai = getGeminiClient();
  const kb = loadKnowledgeBase();
  const fps = 30;
  const { items: timings, totalDuration } = computeTimelineTimings(opts.clips, fps);
  const captions = buildCaptionTracks(opts.texts, timings, fps);
  const preVerify = runVerificationPass({
    clips: opts.clips,
    timings,
    captions,
    bpm: opts.bpm,
    fps,
    drawnOverlaysCount: 0,
  });

  // Extract REAL visual frames from the timeline when media paths are available (replaces metadata-only critique!)
  let visualSheet: InspectionContactSheet | null = null;
  if (opts.mediaPathById && opts.mediaPathById.size > 0) {
    try {
      visualSheet = await extractInspectionContactSheetFromTimeline(opts.clips, opts.mediaPathById, fps);
    } catch {
      visualSheet = null;
    }
  }

  const timelineDigest = timings
    .map((t) => {
      const c = t.clip;
      const capText = opts.texts
        .filter((tx) => tx.clipIndex === t.index)
        .map((tx) => `"${tx.text}" (${tx.style})`)
        .join(', ');
      return `#${t.index} [${c.phase || 'volley'}|${c.shotType || 'action'}] "${c.label}" ${t.start.toFixed(2)}s-${t.end.toFixed(2)}s (dur=${t.duration.toFixed(2)}s, src=${c.sourceStart.toFixed(2)}-${c.sourceEnd.toFixed(2)}s, spd=${c.speed.toFixed(2)}x, curve=${c.velocityCurve || 'flat'}, trans=${c.transitionIn}(${c.transitionDuration.toFixed(2)}s), cutIn=${(c.cutInZoom || 1).toFixed(2)}x, shake=${(c.shake || 0).toFixed(2)}${c.blackCard ? ', BLACK_CARD' : ''}${capText ? `, text=[${capText}]` : ''})`;
    })
    .join('\n');

  const sheetManifest = visualSheet
    ? `VISUAL CONTACT SHEET (4 cols x 3 rows, REAL frames from timeline):\n${visualSheet.entries
        .map((e) => `  #${e.cellIndex}(r${e.row},c${e.col}) @ ${e.timestampSec.toFixed(2)}s [${e.role}, clipIdx=${e.clipIndex}]`)
        .join('\n')}`
    : '';

  const promptText = [
    'You are a ruthless senior film & high-craft edit supervisor reviewing an assembled timeline.',
    visualSheet
      ? 'You are viewing an ACTUAL extracted 4x3 contact sheet of frames from the timeline. Call out real visible defects (near-duplicate visuals, dark/black shots, awkward color shifts, weak opening/climax/ending) alongside pacing & transition craft.'
      : 'Critically evaluate the timeline across all 8 required craft dimensions (1..10) using both professional editing standards AND our accumulated Knowledge Base + User Feedback Guardrails.',
    'Be honest and specific: identify real pacing bottlenecks, repetitive transitions, overly static sections, mismatched color mood, or over-busy cuts.',
    'Then emit 2 to 4 concrete, surgical, executable `refinements` (targeting specific `clipIndex` values or global grade adjustments) that genuinely elevate flow, intentionality, and polish without breaking beat discipline. Keep every assessment, strength, weakness, and reason punchy (<=18 words each).',
    '',
    opts.creativeBrief ? `CREATIVE BRIEF: ${opts.creativeBrief}` : '',
    `TIMELINE METRICS: totalDuration=${totalDuration.toFixed(2)}s, clips=${opts.clips.length}, bpm=${opts.bpm || 'unknown'}, hardCutRatio=${Math.round(preVerify.hardCutRatio * 100)}%, audioAttached=${Boolean(opts.audio?.mediaId && !opts.audio?.muted)}`,
    `COLOR GRADE: brightness=${opts.grade.brightness}, contrast=${opts.grade.contrast}, saturation=${opts.grade.saturation}, gamma=${opts.grade.gamma}, warmth=${opts.grade.warmth ?? 0}, halation=${opts.grade.halation ?? 0}, vignette=${opts.grade.vignette}`,
    `VERIFICATION CHECKS: ${preVerify.checks.map((c) => `${c.id}:${c.passed ? 'PASS' : 'FAIL'}`).join(', ')}`,
    sheetManifest,
    '',
    'CLIP-BY-CLIP TIMELINE:',
    timelineDigest,
    '',
    `ALLOWED transitionIn values: ${Array.from(VALID_TRANSITIONS).join(', ')}`,
    'ALLOWED velocityCurve values: flat, impact_ramp, ramp_down, ramp_up',
    '',
    summarizeKnowledgeForPrompt(kb, 14),
  ]
    .filter(Boolean)
    .join('\n');

  const inputPayload: string | Array<{ type: 'text'; text: string } | { type: 'image'; mime_type: string; data: string }> = visualSheet
    ? [
        { type: 'text', text: promptText },
        { type: 'image', mime_type: 'image/jpeg', data: visualSheet.base64Jpeg },
      ]
    : promptText;

  const interaction = await withTimeout(
    ai.interactions.create({
      model: MODEL_ID,
      store: false,
      input: inputPayload as never,
      generation_config: { thinking_level: 'minimal' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: CRITIQUE_RESPONSE_SCHEMA,
      } as never,
    }),
    38000,
    'AI self-critique'
  );

  const raw = parseJsonStrict<GeminiCritiqueRaw>(extractInteractionJsonText(interaction));

  const refinements: TimelineRefinementPatch[] = (Array.isArray(raw.refinements) ? raw.refinements : [])
    .slice(0, 7)
    .map((r) => {
      const patch: TimelineRefinementPatch = {
        reason: String(r.reason || 'Refine flow').slice(0, 220),
      };
      if (typeof r.clipIndex === 'number' && Number.isInteger(r.clipIndex)) {
        patch.clipIndex = r.clipIndex;
        const cp: NonNullable<TimelineRefinementPatch['clipPatch']> = {};
        if (r.transitionIn && VALID_TRANSITIONS.has(r.transitionIn as TransitionKind)) {
          cp.transitionIn = r.transitionIn as TransitionKind;
        }
        if (typeof r.transitionDuration === 'number') cp.transitionDuration = r.transitionDuration;
        if (typeof r.speed === 'number') cp.speed = r.speed;
        if (r.velocityCurve && VALID_VELOCITY.has(r.velocityCurve as VelocityCurve)) {
          cp.velocityCurve = r.velocityCurve as VelocityCurve;
        }
        if (typeof r.shake === 'number') cp.shake = r.shake;
        if (typeof r.cutInZoom === 'number') cp.cutInZoom = r.cutInZoom;
        if (typeof r.brightnessLift === 'number') cp.brightnessLift = r.brightnessLift;
        if (typeof r.durationScale === 'number') cp.durationScale = r.durationScale;
        if (Object.keys(cp).length > 0) patch.clipPatch = cp;
      }
      const gp: Partial<ColorGrade> = {};
      if (typeof r.gradeContrast === 'number') gp.contrast = r.gradeContrast;
      if (typeof r.gradeSaturation === 'number') gp.saturation = r.gradeSaturation;
      if (typeof r.gradeWarmth === 'number') gp.warmth = r.gradeWarmth;
      if (typeof r.gradeHalation === 'number') gp.halation = r.gradeHalation;
      if (typeof r.gradeVignette === 'number') gp.vignette = r.gradeVignette;
      if (Object.keys(gp).length > 0) patch.gradePatch = gp;
      return patch;
    })
    .filter((r) => Boolean(r.clipPatch || r.gradePatch));

  const applied = opts.autoApply
    ? applyRefinementsToProject(opts.clips, opts.grade, refinements)
    : { clips: opts.clips, grade: opts.grade, appliedCount: 0 };

  const postTimings = computeTimelineTimings(applied.clips, fps);
  const postCaptions = buildCaptionTracks(opts.texts, postTimings.items, fps);
  const postVerify = runVerificationPass({
    clips: applied.clips,
    timings: postTimings.items,
    captions: postCaptions,
    bpm: opts.bpm,
    fps,
    drawnOverlaysCount: 0,
  });

  const dims: CritiqueDimension[] = (Array.isArray(raw.dimensions) ? raw.dimensions : []).map((d) => ({
    key: d.key,
    label: String(d.label || d.key).slice(0, 48),
    score: Number(clamp(Number(d.score) || 7, 1, 10).toFixed(1)),
    assessment: String(d.assessment || '').slice(0, 240),
  }));

  const critique: CritiqueReport = {
    id: `crit_${crypto.randomBytes(4).toString('hex')}`,
    createdAt: new Date().toISOString(),
    overallScore: Number(clamp(Number(raw.overallScore) || 7.5, 1, 10).toFixed(1)),
    summary: String(raw.summary || 'Critique complete.').slice(0, 500),
    strengths: (Array.isArray(raw.strengths) ? raw.strengths : []).map((s) => String(s).slice(0, 220)).slice(0, 6),
    weaknesses: (Array.isArray(raw.weaknesses) ? raw.weaknesses : []).map((w) => String(w).slice(0, 220)).slice(0, 6),
    dimensions: dims,
    refinements,
    appliedCount: applied.appliedCount,
  };

  const nextKb = saveDirectorAndCritiqueState(undefined, critique);
  return {
    critique,
    refinedClips: applied.clips,
    refinedGrade: applied.grade,
    verification: postVerify,
    kb: nextKb,
  };
}

// ============================================================
// 3. INDEPENDENT ORIGINAL CREATIVE DIRECTOR
// ============================================================

const DIRECT_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    projectName: { type: 'string' },
    creativeVision: { type: 'string' },
    emotionalArc: { type: 'string' },
    originalIdentityNote: { type: 'string' },
    pacingRationale: { type: 'string' },
    colorRationale: { type: 'string' },
    uncertainties: { type: 'array', items: { type: 'string' } },
    principlesApplied: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          category: { type: 'string' },
          sourceRefs: { type: 'array', items: { type: 'string' } },
          howApplied: { type: 'string' },
        },
        required: ['title', 'category', 'sourceRefs', 'howApplied'],
      },
    },
    grade: {
      type: 'object',
      properties: {
        brightness: { type: 'number' },
        contrast: { type: 'number' },
        saturation: { type: 'number' },
        gamma: { type: 'number' },
        sharpness: { type: 'number' },
        vignette: { type: 'number' },
        warmth: { type: 'number' },
        halation: { type: 'number' },
        chromatic: { type: 'number' },
      },
      required: ['brightness', 'contrast', 'saturation', 'gamma', 'sharpness', 'vignette'],
    },
    sequence: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          shotId: { type: 'string' },
          blackCard: { type: 'boolean' },
          label: { type: 'string' },
          phase: { type: 'string' },
          durationSec: { type: 'number' },
          speed: { type: 'number' },
          velocityCurve: { type: 'string' },
          transitionIn: { type: 'string' },
          transitionDuration: { type: 'number' },
          cutInZoom: { type: 'number' },
          shake: { type: 'number' },
          captionText: { type: 'string' },
          captionSubtext: { type: 'string' },
          captionStyle: { type: 'string' },
          captionTone: { type: 'string' },
          captionX: { type: 'number' },
          captionY: { type: 'number' },
          compositionTemplate: { type: 'string' },
          atmosphere: { type: 'string' },
          characterPalette: { type: 'string' },
          overlays: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                text: { type: 'string' },
                subtext: { type: 'string' },
                style: { type: 'string' },
                tone: { type: 'string' },
                blendMode: { type: 'string' },
                kineticLayout: { type: 'string' },
                behindSubject: { type: 'boolean' },
                echoBack: { type: 'boolean' },
                chromatic: { type: 'boolean' },
                fontSizeScale: { type: 'number' },
                letterSpacing: { type: 'number' },
                tiltDeg: { type: 'number' },
                opacity: { type: 'number' },
                customColor: { type: 'string' },
                scaleEnd: { type: 'number' },
                trackingEnd: { type: 'number' },
                positionX: { type: 'number' },
                positionY: { type: 'number' },
              },
              required: ['text'],
            },
          },
        },
        required: ['label', 'phase', 'durationSec', 'transitionIn'],
      },
    },
  },
  required: [
    'projectName',
    'creativeVision',
    'emotionalArc',
    'originalIdentityNote',
    'pacingRationale',
    'colorRationale',
    'principlesApplied',
    'grade',
    'sequence',
  ],
};

interface GeminiDirectRawOverlay {
  text: string;
  subtext?: string;
  style?: TextStyle;
  tone?: TextTone;
  blendMode?: import('../types').TextBlendMode;
  kineticLayout?: import('../types').KineticTextLayout;
  behindSubject?: boolean;
  echoBack?: boolean;
  chromatic?: boolean;
  fontSizeScale?: number;
  letterSpacing?: number;
  tiltDeg?: number;
  opacity?: number;
  customColor?: string;
  scaleEnd?: number;
  trackingEnd?: number;
  positionX?: number;
  positionY?: number;
}

interface GeminiDirectRaw {
  projectName: string;
  creativeVision: string;
  emotionalArc: string;
  originalIdentityNote: string;
  pacingRationale: string;
  colorRationale: string;
  uncertainties?: string[];
  principlesApplied: Array<{
    title: string;
    category: PrincipleCategory;
    sourceRefs: string[];
    howApplied: string;
  }>;
  grade: ColorGrade;
  sequence: Array<{
    shotId?: string;
    blackCard?: boolean;
    label: string;
    phase: EditPhase;
    durationSec: number;
    speed?: number;
    velocityCurve?: VelocityCurve;
    transitionIn: TransitionKind;
    transitionDuration?: number;
    cutInZoom?: number;
    shake?: number;
    captionText?: string;
    captionSubtext?: string;
    captionStyle?: TextStyle;
    captionTone?: TextTone;
    captionX?: number;
    captionY?: number;
    compositionTemplate?: ClipItem['compositionTemplate'];
    atmosphere?: ClipItem['atmosphere'];
    characterPalette?: ClipItem['characterPalette'];
    overlays?: GeminiDirectRawOverlay[];
  }>;
}

function buildNodesForClip(c: {
  transitionIn: TransitionKind;
  shake: number;
  cutInZoom: number;
  phase: EditPhase;
  idx: number;
}): EffectNode[] {
  const nodes: EffectNode[] = [];
  const mkId = (k: string) => `ai_n_${c.idx}_${k}`;
  const isPeak = c.phase === 'drop' || c.phase === 'climax';
  if (c.shake >= 0.36 && isPeak) {
    nodes.push({ id: mkId('shake'), kind: 'shake_rot', enabled: true, strength: Number(clamp(c.shake, 0.3, 0.75).toFixed(2)) });
  }
  if ((c.cutInZoom >= 1.12 || c.transitionIn === 'zoom_punch') && isPeak) {
    nodes.push({ id: mkId('zoom'), kind: 'zoom_kick', enabled: true, strength: 0.48 });
  }
  if ((c.transitionIn === 'flash' || c.transitionIn === 'exposure_flash') && isPeak) {
    nodes.push({ id: mkId('exp'), kind: 'exposure_bloom', enabled: true, strength: 0.46 });
  }
  if (c.transitionIn === 'impact_bw') {
    nodes.push({ id: mkId('bw'), kind: 'bw_impact', enabled: true, strength: 0.85 });
  }
  if (c.transitionIn === 'glitch' && isPeak) {
    nodes.push({ id: mkId('rgb'), kind: 'rgb_split', enabled: true, strength: 0.42 });
  }
  if ((c.phase === 'climax' || c.phase === 'hero') && nodes.length < 3) {
    nodes.push({ id: mkId('glow'), kind: 'glow_bloom', enabled: true, strength: 0.34 });
  }
  return nodes.slice(0, isPeak ? 3 : 2);
}

export async function directOriginalEdit(opts: {
  videos: MediaRecordLike[];
  audio: MediaRecordLike | null;
  creativeBrief: string;
  editingStyle?: import('../types').EditingStyleId;
  targetDuration?: number;
  fps?: number;
  creatorName?: string;
  socialHandles?: string;
  avatarUrl?: string;
  customLyrics?: string;
  runSelfCritique?: boolean;
  onProgress?: ProgressCallback;
}): Promise<{
  project: ProjectData;
  directorLog: DirectorDecisionLog;
  critique?: CritiqueReport;
  kb: EditingKnowledgeBase;
}> {
  const ai = getGeminiClient();
  const kb = loadKnowledgeBase();
  const fps = opts.fps === 60 ? 60 : 30;
  const targetDuration = clamp(Number(opts.targetDuration) || 26, 10, 60);

  // 1) Shared Media Intelligence: Creative Plan -> Stage A (dHash+motion) -> Stage B/C (4x3 contact sheets + Gemini vision) -> Music -> Vocals
  const intel = await prepareSharedMediaIntelligence({
    videos: opts.videos.map((v) => ({
      id: v.id,
      name: v.name,
      displayName: v.displayName,
      filePath: v.filePath,
      duration: v.duration,
      width: v.width,
      height: v.height,
      fps: v.fps,
    })),
    audio: opts.audio
      ? { id: opts.audio.id, filePath: opts.audio.filePath, duration: opts.audio.duration }
      : null,
    styleId: opts.editingStyle,
    brief: opts.creativeBrief,
    customLyrics: opts.customLyrics,
    targetDurationSec: targetDuration,
    fps,
    buildContactSheets: true,
    enrichWithGeminiVision: true,
    maxContactScenes: 24,
    onProgress: opts.onProgress,
  });

  const { plan, scenes: allScenes, sceneById, music, lyricWords, heroWord, subjects } = intel;
  const lyricLines: string[] = opts.customLyrics?.trim()
    ? opts.customLyrics
        .split(/\n+/)
        .map((l) => l.trim())
        .filter(Boolean)
        .slice(0, 12)
    : (() => {
        const grouped: string[] = [];
        for (let i = 0; i < lyricWords.length && grouped.length < 10; i += 3) {
          grouped.push(lyricWords.slice(i, i + 3).map((w) => w.word).join(' '));
        }
        return grouped;
      })();

  // 2) Build diverse candidate pool grounded in Stage A-C scene DB
  const usableScenes = allScenes.filter((s) => s.usable);
  const sceneSourcePool = usableScenes.length >= 6 ? usableScenes : allScenes;
  const byVideo = new Map<string, typeof sceneSourcePool>();
  for (const s of sceneSourcePool) {
    const list = byVideo.get(s.mediaId) || [];
    list.push(s);
    byVideo.set(s.mediaId, list);
  }
  const candidatePool: typeof sceneSourcePool = [];
  const perVideoCap = Math.max(8, Math.ceil(36 / Math.max(1, byVideo.size)));
  for (const [, list] of byVideo) {
    const sorted = [...list]
      .sort((a, b) => (b.editingSuitability ?? b.qualityScore) - (a.editingSuitability ?? a.qualityScore))
      .slice(0, perVideoCap);
    candidatePool.push(...sorted);
  }
  const topPool = candidatePool.slice(0, 38);
  const videoById = new Map<string, MediaRecordLike>(opts.videos.map((v) => [v.id, v]));
  const fallbackMedia = opts.videos[0];

  const bpm = Math.round(music.bpm) || 122;
  const beatSec = music.beatSec || 60 / bpm;
  const dropAtSec = music.dropRelSec;
  const targetClipCount = clamp(Math.round(targetDuration / Math.max(0.55, beatSec * 1.45)), 12, 28);

  const shotCatalogText = topPool
    .map((s) => {
      const desc = s.description ? ` | desc="${s.description.slice(0, 68)}"` : '';
      const sem = s.actionClass || s.emotionClass ? ` | act=${s.actionClass || '-'},emo=${s.emotionClass || '-'}` : '';
      return `${s.shotId} | vid="${s.mediaName}" | ${s.start.toFixed(2)}s-${s.end.toFixed(2)}s (avail=${s.duration.toFixed(2)}s) | ch=${s.chapter} | type=${s.shotType} | motion=${s.motionEnergy} (${s.cameraMotion}) | luma=${s.brightness} | sat=${s.saturation}${sem}${desc}`;
    })
    .join('\n');

  const sheetManifest = intel.contactSheets
    .map(
      (sh) =>
        `SHEET ${sh.sheetIndex} (4x3 grid): ${sh.entries
          .map((e) => `#${e.cellIndex}=${e.shotId}@${e.timestampSec.toFixed(1)}s`)
          .join(', ')}`
    )
    .join('\n');

  const promptParts: Array<{ type: 'text'; text: string } | { type: 'image'; mime_type: string; data: string }> = [
    {
      type: 'text',
      text: [
        'You are an original, world-class creative video editor & director (at the craft level of elite editors).',
        'Synthesize a COMPLETELY ORIGINAL, beat-locked executable timeline from the REAL analyzed footage and timestamped contact sheets below.',
        'NEVER invent scenes or characters not present in the catalog/contact sheets. Avoid reusing the same shotId or visually near-identical frames unless marked as an intentional motif.',
        '',
        `USER CREATIVE BRIEF: ${opts.creativeBrief.trim() || 'Create a high-craft cinematic edit with strong emotional pacing, intentional cut-ins, beat-locked rhythm, and cohesive optical color grading.'}`,
        `SUBJECTS / CHARACTERS IN FOOTAGE: ${subjects.length ? subjects.join(', ') : heroWord} (HERO TITLE: "${heroWord}")`,
        `TARGET LENGTH: ~${targetDuration}s (plan ~${targetClipCount} clips so total clip duration actually reaches ~${Math.round(targetDuration * 0.92)}s; include 1 short black intertitle breather if appropriate; an outro card will be appended automatically).`,
        `AUDIO TELEMETRY: ${opts.audio ? `${bpm} BPM (beat=${beatSec.toFixed(3)}s), drop hits around ${dropAtSec.toFixed(2)}s, song start offset=${music.dropOffset.toFixed(2)}s` : 'No audio attached — pace organically at ~122 BPM cinematic rhythm.'}`,
        music.beats.length ? `REAL BEAT TIMESTAMPS (first 24): ${music.beats.slice(0, 24).map((b) => `${b.timeSec.toFixed(2)}${b.isDownbeat ? 'D' : b.isStrongBeat ? 'S' : ''}`).join(', ')}` : '',
        lyricLines.length ? `DETECTED LYRICS / VOCAL PHRASES: ${lyricLines.join(' / ')}` : '',
        '',
        formatCreativeDirectionForPrompt(plan),
        plan.directorBlueprint
          ? `GROUNDED BLUEPRINT: Opening="${plan.directorBlueprint.openingConcept}" | Climax="${plan.directorBlueprint.climaxConcept}" | Ending="${plan.directorBlueprint.endingConcept}"`
          : '',
        '',
        summarizeKnowledgeForPrompt(kb, 18),
        '',
        `MUSIC STRUCTURE (${music.analysisSource}): ${music.sections.map((s) => `${s.kind}[${s.startSec.toFixed(1)}-${s.endSec.toFixed(1)}s,e=${s.avgEnergy.toFixed(2)}${s.vocalLikely ? ',vocal' : ''}]`).join(' | ')}`,
        music.pauses.length ? `MUSICAL PAUSES: ${music.pauses.map((p) => `${p.startSec.toFixed(1)}-${p.endSec.toFixed(1)}s`).join(', ')}` : '',
        '',
        'RAW FOOTAGE CANDIDATE SHOTS (ONLY pick valid shotId values! Keep every clip inside its avail duration!):',
        shotCatalogText,
        '',
        sheetManifest ? `ATTACHED TIMESTAMPED CONTACT SHEETS (${intel.contactSheets.reduce((a, s) => a + s.entries.length, 0)} real scenes visible!):\n${sheetManifest}` : '',
        '',
        'EXECUTABLE CRAFT RULES:',
        `1. 7-STAGE ARC STRUCTURE: Progress clearly: attention-grabbing opening -> character identity reveal -> rhythmic build-up -> first major impact -> increasing intensity -> climactic showcase sequence -> satisfying integrated resolution. Reserve the highest-intensity hero shots for CLIMAX (final ~25% before outro) — do NOT spend them early!`,
        `2. TRANSITION CHOREOGRAPHY: Mix hard cuts (~${Math.round(plan.rules.targetHardCutRatio * 100)}%) with choreographed directional whips, zoom-throughs, eye-matches, double-exposures, chromatic/glitch hits, and selective manga 3-strip panels strictly on matching energy junctions. Avoid repeating the exact same transition back-to-back.`,
        `3. FRAMING & COMPOSITION VARIETY: Vary framingClass intentionally (wide / environmental / medium / closeup / extreme_closeup / reveal). Avoid consecutive clips with the same framing and subject position.`,
        `4. Blocked transitions for ${plan.styleName}: ${plan.rules.blockedTransitions.join(', ') || 'none'}. Max ${plan.rules.maxEffectsPerClip} effects/clip. NEVER chain two slow transitions.`,
        `5. ORGANIC PACING: Contrast 1.0–2.0s cinematic hero/reveal holds against punchy 0.5–0.75s beat-locked action shots (for aggressive_character_showcase) or style-matched rhythm. Target ~${Math.round(targetDuration + 1.2)}s of source timeline before outro overlap so the final edit lands right at ~${targetDuration}s.`,
        `6. Do NOT repeat the same shotId or visually duplicate frames across the timeline. Every clip MUST stay inside its analyzed scene boundaries.`,
        `7. KINETIC TYPOGRAPHY & COMPOSITING: You may place MULTIPLE coordinated overlays per key shot using the \`overlays\` array (up to 3 coordinated layers — e.g., an oversized frame-bleeding \`bg_giant_name\` with \`behindSubject: true\`, \`fontSizeScale: 1.3–1.6\`, \`kineticLayout: 'frame_bleed'\` paired with a smaller crisp foreground kicker or \`split_letters\` / \`stacked_edge\` accent). Avoid generic centered-caption spam; vary placement, tracking, tilt, opacity, and blendMode thoughtfully.`,
        '8. Assign `compositionTemplate` (`cinematic_reveal`, `giant_typography`, `manga_panel`, `double_exposure`, `character_split_screen`), `atmosphere` (`none`, `embers`, `dust`, `anamorphic_streak`), and `characterPalette` (`itachi`, `sasuke`, `madara`, `neutral`) where fitting.',
        '9. Tailor `grade` to the ACTUAL footage frames and character palettes (Itachi: crimson/charcoal; Sasuke: electric blue/crimson; Madara: deep red/black).',
        '10. In `principlesApplied`, cite 3-5 learned principles (and their `sourceRefs`). In `uncertainties`, honestly note 1-3 unknowns.',
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ];

  // Attach full 4x3 timestamped contact sheets (12-24 real scenes instead of 4 isolated frames!)
  for (const sh of intel.contactSheets) {
    promptParts.push({ type: 'image', mime_type: 'image/jpeg', data: sh.base64Jpeg });
  }

  emitProgress(opts.onProgress, 'clip_selection', 'AI Director composing original sequence...', 58, 'running');
  const interaction = await withTimeout(
    ai.interactions.create({
      model: MODEL_ID,
      store: false,
      input: promptParts as never,
      generation_config: { thinking_level: 'minimal' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: DIRECT_RESPONSE_SCHEMA,
      } as never,
    }),
    45000,
    'AI Director'
  );

  const raw = parseJsonStrict<GeminiDirectRaw>(extractInteractionJsonText(interaction));

  // 3) Translate AI sequence decisions into executable, STRICTLY bounds-validated, globally deduplicated ClipItem[]
  emitProgress(opts.onProgress, 'timeline_built', 'Validating scene boundaries & beat alignment...', 66, 'running');
  const clips: ClipItem[] = [];
  const texts: TextOverlay[] = [];
  const usedShotIds = new Set<string>();
  const usedDHashes: string[] = [];

  const rawSeq = Array.isArray(raw.sequence) && raw.sequence.length >= 4 ? raw.sequence : [];
  if (rawSeq.length === 0) {
    throw new Error('AI Director returned an empty sequence plan.');
  }

  const realAnchors = Array.from(
    new Set([...music.downbeats, ...music.strongBeats, ...music.drops, ...music.beats.map((b) => b.timeSec)])
  ).sort((a, b) => a - b);

  let runningTime = 0;
  for (let i = 0; i < rawSeq.length && clips.length < 34; i++) {
    const step = rawSeq[i];
    const phase: EditPhase = VALID_PHASES.has(step.phase) ? step.phase : 'volley';
    const isCard = Boolean(step.blackCard) || phase === 'breather';

    let chosenScene = step.shotId ? sceneById.get(step.shotId) : undefined;
    const isGloballyDupOrSimilar = (cand: typeof chosenScene) => {
      if (!cand) return true;
      if (usedShotIds.has(cand.shotId)) return true;
      if (cand.dhash && usedDHashes.some((h) => computeHammingDistanceHex(cand.dhash, h) <= 8)) return true;
      return false;
    };

    if (!isCard && (!chosenScene || isGloballyDupOrSimilar(chosenScene))) {
      // Pick best unused, visually distinct scene from topPool (fallback to allScenes)
      const alt =
        topPool.find((s) => !isGloballyDupOrSimilar(s)) ||
        sceneSourcePool.find((s) => !usedShotIds.has(s.shotId)) ||
        chosenScene ||
        topPool[i % topPool.length];
      if (alt) chosenScene = alt;
    }

    const reqSpeed = isCard ? 1 : Number(clamp(Number(step.speed) || 1, 0.5, 2.0).toFixed(2));
    const rawDur = clamp(Number(step.durationSec) || beatSec * 1.5, isCard ? 0.45 : 0.28, isCard ? 1.4 : 2.6);

    // Snap endpoint to real detected music beat timestamps when available
    let snappedDur = rawDur;
    if (!isCard && realAnchors.length >= 4) {
      const targetEnd = runningTime + rawDur;
      let best = targetEnd;
      let bestD = Infinity;
      for (const a of realAnchors) {
        if (a < runningTime + 0.28 || a > runningTime + 2.6) continue;
        const d = Math.abs(a - targetEnd);
        if (d < bestD) {
          bestD = d;
          best = a;
        }
      }
      if (bestD <= 0.35) snappedDur = Number((best - runningTime).toFixed(3));
    } else if (!isCard) {
      const halfBeat = Math.max(0.2, beatSec / 2);
      snappedDur = Number(clamp(Math.round(rawDur / halfBeat) * halfBeat, 0.28, 2.6).toFixed(3));
    }

    const prevClip = clips[clips.length - 1];
    let trans: TransitionKind =
      i === 0
        ? 'cut'
        : VALID_TRANSITIONS.has(step.transitionIn)
          ? step.transitionIn
          : 'cut';
    const isFastPhase = phase === 'drop' || phase === 'volley' || phase === 'climax';
    if (isFastPhase && (trans === 'fade' || trans === 'ghost_dissolve')) {
      trans = 'whip_right';
    }
    if (prevClip && SLOW_TRANSITION_KINDS.has(prevClip.transitionIn) && SLOW_TRANSITION_KINDS.has(trans)) {
      trans = 'cut';
    }

    const transDur = Number(
      clamp(Number(step.transitionDuration) || (trans === 'cut' ? 0.1 : 0.18), 0.08, 0.44).toFixed(2)
    );
    const velCurve: VelocityCurve =
      !isCard && step.velocityCurve && VALID_VELOCITY.has(step.velocityCurve) ? step.velocityCurve : 'flat';
    const cutInZoom = isCard ? 1 : Number(clamp(Number(step.cutInZoom) || 1, 1.0, 1.42).toFixed(2));
    const shake = isCard ? 0 : Number(clamp(Number(step.shake) || 0, 0, 1.2).toFixed(2));

    const srcMedia = chosenScene ? videoById.get(chosenScene.mediaId) || fallbackMedia : fallbackMedia;
    const maxMediaDur = Math.max(1.2, srcMedia.duration || 15);

    // Phase 4 FIX: STRICT source-range validation clamped inside [chosenScene.start, chosenScene.end]!
    const validated = isCard
      ? {
          valid: true,
          sourceStart: 0,
          sourceEnd: Number(snappedDur.toFixed(3)),
          speed: 1,
          timelineDuration: Number(snappedDur.toFixed(3)),
        }
      : validateSourceRange({
          requestedTimelineDuration: snappedDur,
          requestedSpeed: reqSpeed,
          scene: chosenScene,
          mediaDuration: maxMediaDur,
          minSpeed: 0.52,
          maxSpeed: 2.0,
          centerOnPeak: true,
        });

    const clipIndex = clips.length;
    const clipItem: ClipItem = {
      id: `ai_clip_${clipIndex + 1}_${crypto.randomBytes(2).toString('hex')}`,
      mediaId: srcMedia.id,
      shotId: isCard ? `card_${clipIndex + 1}` : chosenScene?.shotId || `ai_shot_${clipIndex + 1}`,
      label: String(step.label || (isCard ? 'Intertitle' : `Shot ${clipIndex + 1}`)).slice(0, 42),
      phase,
      shotType: chosenScene?.shotType || (cutInZoom >= 1.18 ? 'closeup' : 'action'),
      beatTime: Number(runningTime.toFixed(3)),
      sourceStart: validated.sourceStart,
      sourceEnd: validated.sourceEnd,
      speed: validated.speed,
      velocityCurve: velCurve,
      transitionIn: trans,
      transitionDuration: transDur,
      shake,
      cutInZoom,
      cutoutMode: 'none',
      keyframes:
        !isCard && (cutInZoom >= 1.14 || trans === 'zoom_punch')
          ? { scaleStart: Math.max(1.16, cutInZoom), scaleEnd: 1.0, curve: 'ease_out_exp' }
          : undefined,
      nodes: isCard ? [] : buildNodesForClip({ transitionIn: trans, shake, cutInZoom, phase, idx: clipIndex }),
      brightnessLift: isCard ? 0 : chosenScene?.brightnessLift ?? 0,
      blackCard: isCard,
      muted: true,
      volume: 0,
      boundaryValidated: validated.valid,
      narrativeAct:
        phase === 'opening'
          ? 'OPENING'
          : phase === 'drop'
            ? 'FIRST_IMPACT'
            : phase === 'climax'
              ? 'CLIMAX'
              : runningTime / Math.max(1, targetDuration) < 0.34
                ? 'BUILD_UP'
                : runningTime / Math.max(1, targetDuration) >= 0.72
                  ? 'CLIMAX'
                  : 'MAIN',
      compositionTemplate: step.compositionTemplate,
      atmosphere: step.atmosphere,
      characterPalette: step.characterPalette,
    };
    clips.push(clipItem);
    if (!isCard && chosenScene) {
      usedShotIds.add(chosenScene.shotId);
      if (chosenScene.dhash) usedDHashes.push(chosenScene.dhash);
    }

    const rawOverlays: GeminiDirectRawOverlay[] = [];
    if (Array.isArray(step.overlays) && step.overlays.length > 0) {
      rawOverlays.push(...step.overlays.slice(0, 3));
    } else if (step.captionText?.trim()) {
      rawOverlays.push({
        text: step.captionText,
        subtext: step.captionSubtext,
        style: step.captionStyle,
        tone: step.captionTone,
        positionX: step.captionX,
        positionY: step.captionY,
      });
    }

    const settleFrames = isCard ? 1 : getTransitionSettleFrames(trans, transDur, fps);
    const safeDelayIn = Number(Math.max(0.05, settleFrames / fps + 0.02).toFixed(2));
    for (let oi = 0; oi < rawOverlays.length; oi++) {
      const ov = rawOverlays[oi];
      if (!ov?.text?.trim()) continue;
      const capStyle: TextStyle =
        ov.style && VALID_TEXT_STYLES.has(ov.style)
          ? ov.style
          : isCard
            ? 'character_title'
            : 'thin_glow';
      const capTone: TextTone =
        ov.tone && VALID_TONES.has(ov.tone) ? ov.tone : 'white';
      const isBackdrop = Boolean(ov.behindSubject || capStyle === 'bg_giant_name' || ov.kineticLayout === 'frame_bleed');
      const posX = isCard ? 0.5 : Number(clamp(Number(ov.positionX ?? 0.5), isBackdrop ? -0.2 : 0.08, isBackdrop ? 1.2 : 0.92).toFixed(2));
      const posY = isCard ? 0.5 : Number(clamp(Number(ov.positionY ?? (isBackdrop ? 0.5 : 0.56)), isBackdrop ? -0.1 : 0.1, isBackdrop ? 1.1 : 0.9).toFixed(2));

      texts.push({
        id: `ai_txt_${clipIndex + 1}_${oi}_${crypto.randomBytes(2).toString('hex')}`,
        clipIndex,
        text: ov.text.trim().slice(0, 48),
        subtext: ov.subtext?.trim().slice(0, 44) || undefined,
        style: capStyle,
        anim: isBackdrop ? 'fade' : 'pop',
        tone: capTone,
        blendMode: ov.blendMode ?? (isCard ? 'normal' : capStyle === 'scene_ink' ? 'multiply' : 'screen'),
        chromatic: ov.chromatic ?? !isCard,
        tiltDeg: typeof ov.tiltDeg === 'number' ? clamp(ov.tiltDeg, -18, 18) : capStyle === 'scene_ink' ? -3 : 0,
        fontSizeScale: typeof ov.fontSizeScale === 'number' ? clamp(ov.fontSizeScale, 0.5, 3.0) : undefined,
        letterSpacing: typeof ov.letterSpacing === 'number' ? clamp(ov.letterSpacing, -4, 48) : undefined,
        opacity: typeof ov.opacity === 'number' ? clamp(ov.opacity, 0.08, 1.0) : undefined,
        customColor: ov.customColor,
        kineticLayout: ov.kineticLayout,
        scaleEnd: typeof ov.scaleEnd === 'number' ? clamp(ov.scaleEnd, 0.8, 1.6) : undefined,
        trackingEnd: typeof ov.trackingEnd === 'number' ? clamp(ov.trackingEnd, -4, 48) : undefined,
        echoBack: ov.echoBack,
        behindSubject: ov.behindSubject ?? (capStyle === 'bg_giant_name' ? true : undefined),
        positionX: posX,
        positionY: posY,
        delayIn: Number((safeDelayIn + oi * 0.04).toFixed(2)),
        tailPad: 0.03,
      });
    }

    runningTime += validated.timelineDuration;
  }

  // Phase 5 FIX: Replace blind `padGuard` loop with intelligent short-timeline reconstruction
  // compensated for transition overlap shrinkage!
  const desiredBodySec = Math.max(8, targetDuration - 2.3 + 1.25);
  const reconstructed = reconstructShortTimeline({
    clips,
    scenes: allScenes,
    sceneById,
    mediaDurations: intel.mediaDurations,
    music,
    plan,
    targetBodyDurationSec: desiredBodySec,
    currentRunningTimeSec: runningTime,
    maxTotalClips: 38,
  });
  const bodyClips = reconstructed.clips;
  runningTime = reconstructed.newRunningTimeSec;

  // Ensure every body clip (including reconstructed tail shots) carries a coherent 6-act label
  const bodyLen = Math.max(1, bodyClips.length);
  for (let i = 0; i < bodyClips.length; i++) {
    const c = bodyClips[i];
    if (c.blackCard || c.phase === 'outro') continue;
    const p = i / bodyLen;
    if (i === 0 || (p < 0.14 && c.phase !== 'drop')) {
      c.narrativeAct = 'OPENING';
    } else if (c.phase === 'drop') {
      c.narrativeAct = 'FIRST_IMPACT';
    } else if (c.phase === 'climax' || (p >= 0.72 && p <= 0.94)) {
      c.narrativeAct = 'CLIMAX';
    } else if (p < 0.34) {
      c.narrativeAct = 'BUILD_UP';
    } else {
      c.narrativeAct = c.narrativeAct || 'MAIN';
    }
  }

  // Integrated Outro: slow-down ramp on final footage shot + palette-matched fade resolve!
  const lastBodyFootage = [...bodyClips].reverse().find((c) => !c.blackCard);
  const lastBodyScene = lastBodyFootage?.shotId ? sceneById.get(lastBodyFootage.shotId) : undefined;
  if (lastBodyFootage) {
    lastBodyFootage.velocityCurve = 'ramp_down';
    lastBodyFootage.speed = Number(clamp(lastBodyFootage.speed * 0.88, 0.58, 1.0).toFixed(2));
  }
  const outroIdx = bodyClips.length;
  bodyClips.push({
    id: `ai_outro_${crypto.randomBytes(2).toString('hex')}`,
    mediaId: fallbackMedia.id,
    shotId: 'outro_card',
    label: 'Outro Card',
    phase: 'outro',
    narrativeAct: 'ENDING',
    shotType: 'wide',
    beatTime: Number(runningTime.toFixed(3)),
    sourceStart: 0,
    sourceEnd: 2.3,
    speed: 1,
    velocityCurve: 'flat',
    transitionIn: 'fade',
    transitionDuration: 0.62,
    transitionTier: 'dissolve',
    transitionReason: 'integrated fade resolve synced to final musical phrase',
    outroAccentHex: lastBodyScene?.dominantColorHex || intel.accentHex,
    outroRevealMode: 'fade_resolve',
    shake: 0,
    cutInZoom: 1,
    brightnessLift: 0,
    blackCard: true,
    muted: true,
    volume: 0,
    boundaryValidated: true,
  });
  texts.push({
    id: `ai_txt_outro_${crypto.randomBytes(2).toString('hex')}`,
    clipIndex: outroIdx,
    text: opts.creatorName || 'XADER',
    subtext: opts.socialHandles || '@tiktok · @instagram · @youtube',
    style: 'outro_card',
    anim: 'fade',
    tone: 'white',
    avatarUrl: opts.avatarUrl,
    positionX: 0.5,
    positionY: 0.5,
    delayIn: 0.16,
    tailPad: 0.05,
  });

  // Sanitize custom color grade
  let grade: ColorGrade = {
    brightness: Number(clamp(Number(raw.grade?.brightness) || 0.02, -0.14, 0.16).toFixed(2)),
    contrast: Number(clamp(Number(raw.grade?.contrast) || 1.12, 0.9, 1.32).toFixed(2)),
    saturation: Number(clamp(Number(raw.grade?.saturation) || 1.15, 0.55, 1.55).toFixed(2)),
    gamma: Number(clamp(Number(raw.grade?.gamma) || 1.0, 0.88, 1.22).toFixed(2)),
    sharpness: Number(clamp(Number(raw.grade?.sharpness) || 0.42, 0, 0.95).toFixed(2)),
    vignette: Number(clamp(Number(raw.grade?.vignette) || 0.22, 0, 0.45).toFixed(2)),
    warmth: Number(clamp(Number(raw.grade?.warmth) || 0, -0.32, 0.32).toFixed(2)),
    halation: Number(clamp(Number(raw.grade?.halation) || 0.35, 0, 0.85).toFixed(2)),
    chromatic: Number(clamp(Number(raw.grade?.chromatic) || 0.45, 0, 0.9).toFixed(2)),
  };

  const audioTrack: AudioTrack = {
    mediaId: opts.audio?.id || null,
    startOffset: music.dropOffset,
    volume: 1.0,
    fadeIn: 0.08,
    fadeOut: 1.1,
    muted: false,
  };

  const directorLog: DirectorDecisionLog = {
    creativeVision: String(raw.creativeVision || '').slice(0, 500),
    emotionalArc: String(raw.emotionalArc || '').slice(0, 420),
    originalIdentityNote: String(raw.originalIdentityNote || '').slice(0, 420),
    pacingRationale: String(raw.pacingRationale || '').slice(0, 420),
    colorRationale: String(raw.colorRationale || '').slice(0, 420),
    principlesApplied: (Array.isArray(raw.principlesApplied) ? raw.principlesApplied : [])
      .slice(0, 10)
      .map((p) => ({
        title: String(p.title || 'Principle').slice(0, 90),
        category: VALID_CATEGORIES.has(p.category) ? p.category : 'storytelling',
        sourceRefs: Array.isArray(p.sourceRefs) ? p.sourceRefs.map((r) => String(r).slice(0, 60)).slice(0, 4) : [],
        howApplied: String(p.howApplied || '').slice(0, 220),
      })),
    uncertainties: (Array.isArray(raw.uncertainties) ? raw.uncertainties : [])
      .map((u) => String(u).slice(0, 220))
      .slice(0, 6),
  };

  // 4) Optional real-frame visual Self-Critique & Refinement pass BEFORE finalization!
  let workingClips = bodyClips;
  let critiqueReport: CritiqueReport | undefined;
  let updatedKb = saveDirectorAndCritiqueState(directorLog, undefined);

  if (opts.runSelfCritique !== false) {
    emitProgress(opts.onProgress, 'self_critique', 'Inspecting real frames & self-critiquing...', 72, 'running');
    const crit = await critiqueAndRefineTimeline({
      clips: workingClips,
      texts,
      grade,
      audio: audioTrack,
      bpm,
      creativeBrief: opts.creativeBrief,
      autoApply: true,
      mediaPathById: intel.mediaPathById,
    });
    workingClips = crit.refinedClips;
    grade = crit.refinedGrade;
    critiqueReport = crit.critique;
    updatedKb = crit.kb;
    emitProgress(
      opts.onProgress,
      'self_critique',
      `Self-critique ${crit.critique.overallScore}/10 (${crit.critique.appliedCount} refinements)`,
      75,
      'done'
    );
  }

  // 5) Shared Finalization Pipeline (Transitions -> Effects -> Global QC & Targeted Repair -> Texts -> EDL -> Verify)
  const fin = finalizeSharedTimeline({
    clips: workingClips,
    seedTexts: texts,
    audio: audioTrack,
    intel,
    videos: opts.videos.map((v) => ({
      id: v.id,
      name: v.name,
      displayName: v.displayName,
      filePath: v.filePath,
      duration: v.duration,
      width: v.width,
      height: v.height,
      fps: v.fps,
    })),
    brief: opts.creativeBrief,
    customLyrics: opts.customLyrics,
    creatorName: opts.creatorName || 'XADER',
    socialHandles: opts.socialHandles || '@tiktok · @instagram · @youtube',
    avatarUrl: opts.avatarUrl || '/assets/aistudio/BingAIGC_87f6cdb9.jpg',
    fps,
    onProgress: opts.onProgress,
  });

  emitProgress(opts.onProgress, 'done', 'AI Director edit complete', 100, 'done');

  const project: ProjectData = {
    name: String(raw.projectName || `${plan.styleName} Original Cut`).slice(0, 48),
    theme: opts.creativeBrief.trim().slice(0, 180),
    desiredLength: targetDuration,
    editingStyle: plan.styleId,
    creativeDirection: plan,
    musicTimeline: music,
    sceneCount: allScenes.length,
    clips: fin.finalClips,
    texts: fin.texts,
    audio: fin.audio,
    grade,
    creatorName: opts.creatorName || 'XADER',
    socialHandles: opts.socialHandles || '@tiktok · @instagram · @youtube',
    avatarUrl: opts.avatarUrl || '/assets/aistudio/BingAIGC_87f6cdb9.jpg',
    analysis: {
      videosAnalyzed: opts.videos.length,
      shotsDetected: allScenes.length,
      clipsPicked: fin.finalClips.filter((c) => !c.blackCard).length,
      bpm,
      dropOffset: music.dropOffset,
      dropAtSec: music.dropRelSec,
      beatCount: music.beats.length,
      avgBrightness: intel.avgBrightness,
      hardCutRatio: fin.verification.hardCutRatio,
      editingStyle: plan.styleId,
      musicSections: music.sections.length,
      dropsDetected: music.drops.length,
      sceneDbCount: allScenes.length,
      qcRepairsApplied: fin.qc.repairsApplied,
    },
    shotList: intel.shotList,
    edl: fin.edl,
    captions: fin.captions,
    verification: fin.verification,
    creativeQuality: fin.creativeQuality,
  };

  return {
    project,
    directorLog,
    critique: critiqueReport,
    kb: updatedKb,
  };
}
