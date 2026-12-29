import {
  computeTimelineTimings,
  type AudioTrack,
  type ClipItem,
  type CreativeDirectionPlan,
  type EditingStyleId,
  type MusicTimeline,
  type SceneRecord,
  type ShotListEntry,
  type StylePresetId,
  type TextOverlay,
  type WordTimestamp,
} from '../types';
import {
  ensureReadableRelevantTexts,
  extractSubjectNamesFromMedia,
  pickThemeAccent,
} from './aiEditEnhancer';
import { buildCaptionTracks } from './captionEngine';
import { buildCreativeDirectionPlan, resolveCharacterColorProfile } from './creativeDirection';
import { applyTargetedCreativeRefinements, computeCreativeQualityScore } from './creativeQuality';
import { emitProgress, type ProgressCallback } from './editingUtils';
import {
  analyzeContactSheetsWithGemini,
  analyzeVideoScenes,
  buildTimestampedContactSheets,
  type ContactSheetResult,
  type MediaVideoInput,
} from './footageIntelligence';
import { applyContextAwareEffects, applyIntelligentTransitions } from './intelligentEditor';
import { getApprovedEditsForStyle } from './knowledgeStore';
import { analyzeMusicTimeline, buildFallbackMusicTimeline } from './musicIntelligence';
import { transcribeAudioWindowWords } from './transcriber';
import { buildEdlFromClips, runVerificationPass } from './verifier';
import { runVisualQcAndTargetedRepair } from './visualQualityControl';

export interface SharedAudioInput {
  id: string;
  filePath: string;
  duration: number;
}

export interface SharedMediaIntelligence {
  plan: CreativeDirectionPlan;
  scenes: SceneRecord[];
  sceneById: Map<string, SceneRecord>;
  mediaDurations: Map<string, number>;
  mediaPathById: Map<string, string>;
  contactSheets: ContactSheetResult[];
  visionEnrichedCount: number;
  music: MusicTimeline;
  lyricWords: WordTimestamp[];
  transcriptionSource: 'gemini' | 'instrumental' | 'custom';
  heroWord: string;
  subjects: string[];
  accentHex: string;
  shotList: ShotListEntry[];
  avgBrightness: number;
}

/**
 * Unified Phase 2/3 Media Intelligence Pipeline shared by BOTH
 * `generateIntelligentAutoEdit()` and `directOriginalEdit()`:
 * 1) Creative Direction Plan (8 styles + style-keyed approved references)
 * 2) Stage A Footage Analysis (scene boundaries, pixel motion, color, sharpness, 64-bit dHash)
 * 3) Stage B Timestamped Contact Sheets (12-24 real scenes instead of 4 frames)
 * 4) Stage C Optional Gemini Multimodal Scene Enrichment (persisted to Stage D scene DB)
 * 5) Tri-band Music Intelligence (real beats, downbeats, strong beats, drops, pauses, sections)
 * 6) Audio Lyric Transcription aligned to drop window
 */
export async function prepareSharedMediaIntelligence(opts: {
  videos: MediaVideoInput[];
  audio: SharedAudioInput | null;
  styleId?: EditingStyleId;
  legacyPreset?: StylePresetId;
  brief?: string;
  customLyrics?: string;
  targetDurationSec: number;
  fps?: number;
  buildContactSheets?: boolean;
  enrichWithGeminiVision?: boolean;
  maxContactScenes?: number;
  onProgress?: ProgressCallback;
}): Promise<SharedMediaIntelligence> {
  const fps = opts.fps === 60 ? 60 : 30;
  const targetDur = Math.max(10, Math.min(60, Number(opts.targetDurationSec) || 28));
  const brief = (opts.brief || '').trim();

  emitProgress(opts.onProgress, 'creative_plan', 'Establishing creative direction...', 5, 'running');
  const prelim = buildCreativeDirectionPlan({
    styleId: opts.styleId,
    legacyPreset: opts.legacyPreset,
    brief,
  });
  const approvedForStyle = getApprovedEditsForStyle(prelim.styleId);
  const plan = buildCreativeDirectionPlan({
    styleId: prelim.styleId,
    legacyPreset: opts.legacyPreset,
    brief,
    approvedForStyle,
  });
  emitProgress(opts.onProgress, 'creative_plan', `Creative direction: ${plan.styleName}`, 10, 'done', plan.styleName);

  // Stage A footage + initial tri-band music in parallel
  emitProgress(
    opts.onProgress,
    'footage_analysis',
    `Scanning ${opts.videos.length} video(s) & audio beats...`,
    14,
    'running'
  );
  const [rawSceneArrays, initialMusic] = await Promise.all([
    Promise.all(
      opts.videos.map((v) =>
        analyzeVideoScenes({
          id: v.id,
          name: v.name,
          displayName: v.displayName,
          filePath: v.filePath,
          duration: v.duration,
          width: v.width,
          height: v.height,
          fps: v.fps,
        })
      )
    ),
    opts.audio
      ? analyzeMusicTimeline(
          { id: opts.audio.id, filePath: opts.audio.filePath, duration: opts.audio.duration },
          { targetDurationSec: targetDur }
        )
      : Promise.resolve(buildFallbackMusicTimeline(targetDur)),
  ]);

  let allScenes = rawSceneArrays.flat();
  if (allScenes.length === 0) {
    throw new Error('Could not detect usable scenes in the selected footage.');
  }
  emitProgress(
    opts.onProgress,
    'footage_analysis',
    `Indexed ${allScenes.length} scenes with perceptual hashes`,
    28,
    'done',
    `${allScenes.length} scenes`
  );
  emitProgress(
    opts.onProgress,
    'music_analysis',
    `Audio mapped: ${Math.round(initialMusic.bpm)} BPM · ${initialMusic.beats.length} beats · ${initialMusic.drops.length} drop(s)`,
    34,
    'done',
    `${Math.round(initialMusic.bpm)} BPM`
  );

  // Stage B/C contact sheets + optional Gemini vision scene enrichment
  let contactSheets: ContactSheetResult[] = [];
  let visionEnrichedCount = 0;
  if (opts.buildContactSheets || opts.enrichWithGeminiVision) {
    emitProgress(
      opts.onProgress,
      'contact_sheets',
      'Building timestamped visual contact sheets...',
      38,
      'running'
    );
    contactSheets = await buildTimestampedContactSheets(opts.videos, allScenes, {
      maxScenes: opts.maxContactScenes,
    });
    if (opts.enrichWithGeminiVision && contactSheets.length > 0) {
      const enriched = await analyzeContactSheetsWithGemini(opts.videos, allScenes, {
        sheets: contactSheets,
      });
      allScenes = enriched.scenes;
      visionEnrichedCount = enriched.visionEnrichedCount;
    }
    emitProgress(
      opts.onProgress,
      'contact_sheets',
      visionEnrichedCount > 0
        ? `Analyzed ${visionEnrichedCount} scenes across ${contactSheets.length} contact sheet(s)`
        : `Prepared ${contactSheets.length} visual contact sheet(s)`,
      48,
      'done',
      `${contactSheets.length} sheet(s)`
    );
  }

  // Real audio lyric transcription (skipped gracefully if customLyrics given or no audio)
  let lyricWords: WordTimestamp[] = [];
  let transcriptionSource: SharedMediaIntelligence['transcriptionSource'] = 'instrumental';
  if (opts.customLyrics?.trim()) {
    transcriptionSource = 'custom';
  } else if (opts.audio?.filePath) {
    emitProgress(opts.onProgress, 'transcription', 'Checking vocals & lyric timestamps...', 50, 'running');
    try {
      const tr = await Promise.race([
        transcribeAudioWindowWords({
          filePath: opts.audio.filePath,
          startOffsetSec: initialMusic.dropOffset,
          durationSec: Math.min(35, targetDur),
          fps,
        }),
        new Promise<{ words: WordTimestamp[]; source: 'instrumental' }>((resolve) =>
          setTimeout(() => resolve({ words: [], source: 'instrumental' }), 12000)
        ),
      ]);
      lyricWords = tr.words || [];
      transcriptionSource = tr.source === 'gemini' ? 'gemini' : 'instrumental';
    } catch {
      /* non-fatal */
    }
    emitProgress(
      opts.onProgress,
      'transcription',
      lyricWords.length > 0 ? `Detected ${lyricWords.length} vocal timestamps` : 'Instrumental rhythm detected',
      55,
      'done'
    );
  }

  // Refine music vocal sections with transcript timestamps when available
  const music =
    opts.audio && lyricWords.length > 0
      ? await analyzeMusicTimeline(
          { id: opts.audio.id, filePath: opts.audio.filePath, duration: opts.audio.duration },
          {
            targetDurationSec: targetDur,
            startOffset: initialMusic.dropOffset,
            transcriptWords: lyricWords,
          }
        )
      : initialMusic;

  const { heroWord, subjects } = extractSubjectNamesFromMedia(opts.videos, brief);
  const accent = pickThemeAccent(`${brief} ${heroWord}`, subjects);
  const sceneById = new Map(allScenes.map((s) => [s.shotId, s]));
  const mediaDurations = new Map(opts.videos.map((v) => [v.id, Math.max(1.0, v.duration || 15)]));
  const mediaPathById = new Map(opts.videos.map((v) => [v.id, v.filePath]));

  const shotList: ShotListEntry[] = allScenes.map((s) => ({
    shot_id: s.shotId,
    source_clip: s.mediaName,
    media_id: s.mediaId,
    start_time: s.start,
    end_time: s.end,
    duration: s.duration,
    motion_score: s.motionEnergy,
    face_present: s.faceVisible,
    brightness: s.brightness,
    saturation: s.saturation,
    shot_type: s.shotType,
  }));
  const avgBrightness = Math.round(
    allScenes.reduce((acc, s) => acc + s.brightness, 0) / Math.max(1, allScenes.length)
  );

  // Ground directorBlueprint strictly in actual analyzed scenes
  const topOpening = allScenes.find((s) => s.usable && s.chapter === 'early') || allScenes[0];
  const topClimax = [...allScenes]
    .filter((s) => s.usable)
    .sort((a, b) => b.actionIntensity - a.actionIntensity)[0] || allScenes[0];
  const topEnding =
    [...allScenes].filter((s) => s.usable && s.chapter === 'late').sort((a, b) => b.qualityScore - a.qualityScore)[0] ||
    allScenes[allScenes.length - 1];

  plan.directorBlueprint = {
    openingConcept: `Open on ${topOpening.shotType} (${topOpening.cameraMotion}) from "${topOpening.mediaName}" @ ${topOpening.start.toFixed(1)}s`,
    narrativeProgression: plan.narrativeArc.join(' -> '),
    climaxConcept: `Peak intensity on ${topClimax.shotType} (${topClimax.actionClass || 'action'}, intensity=${topClimax.actionIntensity}) from "${topClimax.mediaName}" @ ${topClimax.start.toFixed(1)}s`,
    endingConcept: `Resolve on ${topEnding.shotType} from "${topEnding.mediaName}" @ ${topEnding.start.toFixed(1)}s into branded outro`,
    sceneSequencingIntent: [
      `Prioritize ${allScenes.filter((s) => s.usable).length}/${allScenes.length} usable scenes with distinct dHash fingerprints`,
      `Anchor key transitions to ${music.drops.length} drop(s) and ${music.downbeats.length} downbeat(s)`,
    ],
    groundedInRealScenes: true,
  };

  return {
    plan,
    scenes: allScenes,
    sceneById,
    mediaDurations,
    mediaPathById,
    contactSheets,
    visionEnrichedCount,
    music,
    lyricWords,
    transcriptionSource,
    heroWord,
    subjects,
    accentHex: accent.hex,
    shotList,
    avgBrightness,
  };
}

/**
 * Shared finalization pipeline used by BOTH `generateIntelligentAutoEdit()` and `directOriginalEdit()`:
 * Transitions -> Effects -> Global Duplicate & Boundary QC + Targeted Repair ->
 * Readable Texts -> Structured EDL -> Verification Pass
 */
export function finalizeSharedTimeline(opts: {
  clips: ClipItem[];
  seedTexts: TextOverlay[];
  audio: AudioTrack;
  intel: SharedMediaIntelligence;
  videos: MediaVideoInput[];
  brief: string;
  customLyrics?: string;
  creatorName: string;
  socialHandles: string;
  avatarUrl: string;
  fps: number;
  onProgress?: ProgressCallback;
}) {
  const { intel, fps } = opts;

  emitProgress(opts.onProgress, 'transitions', 'Applying adjacent-pair Transition Intelligence...', 76, 'running');
  const trApplied = applyIntelligentTransitions({
    clips: opts.clips,
    sceneById: intel.sceneById,
    plan: intel.plan,
    music: intel.music,
    fps,
    accentHex: intel.accentHex,
  });
  emitProgress(
    opts.onProgress,
    'transitions',
    `Configured ${trApplied.aiTransitionCount} AI transition(s) & clean cuts`,
    82,
    'done'
  );

  emitProgress(opts.onProgress, 'effects', 'Applying context-aware effects within style limits...', 85, 'running');
  const fxClips = applyContextAwareEffects({
    clips: trApplied.clips,
    plan: intel.plan,
    sceneById: intel.sceneById,
  });
  emitProgress(opts.onProgress, 'effects', 'Effects balanced per clip', 88, 'done');

  emitProgress(
    opts.onProgress,
    'quality_inspection',
    'Running global duplicate, boundary & quality checks...',
    90,
    'running'
  );
  const qc = runVisualQcAndTargetedRepair({
    clips: fxClips,
    audio: opts.audio,
    sceneById: intel.sceneById,
    scenePool: intel.scenes,
    plan: intel.plan,
    music: intel.music,
    fps,
    applyRepairs: true,
  });
  emitProgress(
    opts.onProgress,
    'quality_inspection',
    `QC score ${qc.qualityScore}/100 (${qc.repairsApplied} targeted repair(s))`,
    94,
    'done',
    `score ${qc.qualityScore}`
  );

  // Tag clips with character-aware deliberate palettes, varied compositing templates (never back-to-back repeats), and selective atmospheres
  const mediaNameLookup = new Map(opts.videos.map((v) => [v.id, `${v.displayName || ''} ${v.name || ''}`]));
  const globalProfile = resolveCharacterColorProfile(`${opts.brief || ''} ${intel.subjects.join(' ')}`);
  let prevTemplate: ClipItem['compositionTemplate'] | undefined;
  let prevAtmosphere: ClipItem['atmosphere'] = 'none';
  let splitScreenCount = 0;
  let finalClips = qc.clips.map((c, idx) => {
    if (c.blackCard || c.phase === 'outro') return c;
    const srcText = mediaNameLookup.get(c.mediaId) || '';
    const charProf = resolveCharacterColorProfile(srcText);
    const palette = charProf.palette !== 'neutral' ? charProf.palette : globalProfile.palette;
    let compositionTemplate = c.compositionTemplate;
    let atmosphere = c.atmosphere;
    if (!compositionTemplate) {
      if (c.transitionIn === 'manga_split' && prevTemplate !== 'manga_panel') {
        compositionTemplate = 'manga_panel';
      } else if (c.transitionIn === 'ghost_dissolve' && prevTemplate !== 'double_exposure') {
        compositionTemplate = 'double_exposure';
      } else if (c.phase === 'hero' || (intel.plan.styleId === 'aggressive_character_showcase' && idx === 1)) {
        compositionTemplate = 'giant_typography';
      } else if (
        c.phase === 'climax' &&
        splitScreenCount < 2 &&
        prevTemplate !== 'character_split_screen' &&
        idx % 3 === 1
      ) {
        compositionTemplate = 'character_split_screen';
        splitScreenCount++;
      } else if (c.phase === 'drop' && prevTemplate !== 'double_exposure') {
        compositionTemplate = 'double_exposure';
      } else if ((c.phase === 'character' || c.phase === 'opening') && prevTemplate !== 'cinematic_reveal') {
        compositionTemplate = 'cinematic_reveal';
      }
    }
    if (!atmosphere) {
      const isHeroBeat = c.phase === 'climax' || c.phase === 'drop' || c.phase === 'hero';
      if (isHeroBeat && prevAtmosphere === 'none') {
        if (palette === 'itachi' || palette === 'madara') {
          atmosphere = idx % 2 === 0 ? 'embers' : 'anamorphic_streak';
        } else if (palette === 'sasuke') {
          atmosphere = idx % 2 === 0 ? 'anamorphic_streak' : 'dust';
        } else {
          atmosphere = 'dust';
        }
      } else {
        atmosphere = 'none';
      }
    }
    prevTemplate = compositionTemplate;
    prevAtmosphere = atmosphere || 'none';
    return {
      ...c,
      characterPalette: c.characterPalette || palette,
      compositionTemplate,
      atmosphere,
    };
  });
  let { items: timings, totalDuration } = computeTimelineTimings(finalClips, fps);

  let texts: TextOverlay[];
  const hasRealWordTimings = intel.lyricWords.length > 0;
  const maxBodyOverlays =
    intel.plan.rules.textDensity === 'minimal'
      ? 2
      : intel.plan.rules.textDensity === 'moderate'
        ? 6
        : 12;
  if (intel.plan.rules.textDensity === 'minimal' && !hasRealWordTimings) {
    texts = opts.seedTexts.slice(0, 3);
  } else {
    texts = ensureReadableRelevantTexts(opts.seedTexts, finalClips, timings, {
      fps,
      brief: opts.brief || intel.heroWord,
      videos: opts.videos,
      lyricWords: intel.lyricWords,
      customLyrics: opts.customLyrics,
      creatorName: opts.creatorName,
      socialHandles: opts.socialHandles,
      avatarUrl: opts.avatarUrl,
      sceneById: intel.sceneById,
      maxBodyOverlays,
      styleId: intel.plan.styleId,
    });
    if (intel.plan.rules.textDensity === 'minimal') {
      const outro = texts.filter((t) => t.style === 'outro_card');
      const lyrics = texts.filter((t) => t.style === 'echo_serif');
      const body = texts.filter((t) => t.style !== 'outro_card' && t.style !== 'echo_serif').slice(0, 2);
      texts = [...body, ...lyrics, ...outro];
    }
  }
  texts.sort((a, b) => (a.startFrame ?? 0) - (b.startFrame ?? 0));

  // Ensure any shot carrying a behindSubject / bg_giant_name overlay advertises giant_typography compositing
  const behindClipSet = new Set(
    texts
      .filter((t) => t.behindSubject === true || t.style === 'bg_giant_name')
      .map((t) => t.clipIndex)
  );
  finalClips = finalClips.map((c, idx) =>
    behindClipSet.has(idx) && !c.blackCard && !c.compositionTemplate
      ? { ...c, compositionTemplate: 'giant_typography' }
      : c
  );

  // Creative Precision Refinement Loop:
  // 1) Score preliminary timeline across 10 measurable dimensions
  // 2) Surgically patch ONLY offending transitions, effect stacks, framing streaks, face-overlapping texts, and outro
  // 3) Re-compute timings, captions, EDL, verification, and final post-refinement Creative Quality Score
  const prelimSnapshot = {
    name: `${intel.plan.styleName} Edit`,
    theme: opts.brief || intel.heroWord,
    desiredLength: totalDuration,
    editingStyle: intel.plan.styleId,
    creativeDirection: intel.plan,
    musicTimeline: intel.music,
    clips: finalClips,
    texts,
    audio: qc.audio,
    grade: { brightness: 0, contrast: 1, saturation: 1, gamma: 1, sharpness: 0, vignette: 0 },
    creatorName: opts.creatorName,
    socialHandles: opts.socialHandles,
    avatarUrl: opts.avatarUrl,
  };
  const preCreativeQuality = computeCreativeQualityScore(prelimSnapshot, intel.sceneById, intel.music);
  const refined = applyTargetedCreativeRefinements({
    clips: finalClips,
    texts,
    sceneById: intel.sceneById,
    scenePool: intel.scenes,
    plan: intel.plan,
    accentHex: intel.accentHex,
  });
  finalClips = refined.clips;
  texts = refined.texts.sort((a, b) => (a.startFrame ?? 0) - (b.startFrame ?? 0));
  ({ items: timings, totalDuration } = computeTimelineTimings(finalClips, fps));

  const creativeQuality = computeCreativeQualityScore(
    { ...prelimSnapshot, desiredLength: totalDuration, clips: finalClips, texts },
    intel.sceneById,
    intel.music
  );

  emitProgress(opts.onProgress, 'final_verify', 'Building structured EDL & verifying edit...', 97, 'running');
  const mediaNameMap = new Map(opts.videos.map((v) => [v.id, v.displayName || v.name]));
  const captions = buildCaptionTracks(texts, timings, totalDuration, fps);
  const edl = buildEdlFromClips(finalClips, timings, mediaNameMap, fps, {
    styleId: intel.plan.styleId,
    sceneById: intel.sceneById,
  });
  const verification = runVerificationPass({
    clips: finalClips,
    timings,
    captions,
    bpm: intel.music.bpm,
    fps,
    drawnOverlaysCount: 0,
    styleId: intel.plan.styleId,
    qualityScore: qc.qualityScore,
    qcIssues: qc.issues,
    repairsApplied: qc.repairsApplied + refined.refinementsApplied,
  });
  verification.creativeQualityScore = creativeQuality.overallScore;

  return {
    finalClips,
    audio: qc.audio,
    texts,
    captions,
    edl,
    verification,
    timings,
    totalDuration,
    qc,
    creativeQuality,
    preRefineCreativeScore: preCreativeQuality.overallScore,
    creativeRefinementsApplied: refined.refinementsApplied,
    aiTransitionCount: trApplied.aiTransitionCount,
  };
}
